//! The browser-facing WebSocket listener. Each client authenticates with the
//! shared token, receives a snapshot of cached results, then streams live
//! deltas and can issue queries / answers back to the engine.

use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use tokio::net::TcpListener;
use tokio::sync::RwLock;
use tokio_tungstenite::tungstenite::protocol::Message as WsMessage;
use tracing::{info, warn};

use crate::engine::EngineHandle;
use crate::model;
use crate::queries::View;
use crate::state::{Bus, SharedState};

type BrowserSink = futures_util::stream::SplitSink<
    tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>,
    WsMessage,
>;

/// Accept browser WS clients forever on the already-bound listener.
pub async fn run(
    listener: TcpListener,
    token: String,
    require_auth: bool,
    refresh_while_unfocused: bool,
    state: Arc<SharedState>,
    engine: Arc<RwLock<Option<EngineHandle>>>,
    bus: Arc<Bus>,
) -> std::io::Result<()> {
    let addr = listener
        .local_addr()
        .map(|a| a.to_string())
        .unwrap_or_else(|_| "<unknown>".to_string());
    info!("[web-control] browser WS listener on {addr} (auth required: {require_auth})");

    loop {
        let (stream, peer) = match listener.accept().await {
            Ok(pair) => pair,
            Err(e) => {
                warn!("[web-control] WS accept error: {e}");
                continue;
            }
        };
        let token = token.clone();
        let state = Arc::clone(&state);
        let engine = Arc::clone(&engine);
        let bus = Arc::clone(&bus);
        tokio::spawn(async move {
            if let Err(e) = serve_client(
                stream,
                peer,
                token,
                require_auth,
                refresh_while_unfocused,
                state,
                engine,
                bus,
            )
            .await
            {
                warn!("[web-control] client {peer} disconnected: {e}");
            }
        });
    }
}

#[allow(clippy::too_many_arguments)]
async fn serve_client(
    stream: tokio::net::TcpStream,
    peer: std::net::SocketAddr,
    token: String,
    require_auth: bool,
    refresh_while_unfocused: bool,
    state: Arc<SharedState>,
    engine: Arc<RwLock<Option<EngineHandle>>>,
    bus: Arc<Bus>,
) -> Result<(), String> {
    let ws = tokio_tungstenite::accept_async(stream)
        .await
        .map_err(|e| format!("ws handshake failed: {e}"))?;
    let (mut sink, mut read) = ws.split();

    // Phase 1: await the auth frame.
    let authed = tokio::time::timeout(Duration::from_secs(15), read.next())
        .await
        .map_err(|_| "auth timeout".to_string())?
        .ok_or_else(|| "connection closed before auth".to_string())?
        .map_err(|e| format!("read error: {e}"))?;

    if !auth_frame_ok(&authed, &token, require_auth) {
        let _ = sink.send(WsMessage::Text("{\"type\":\"auth_error\"}".into())).await;
        return Err("bad token".to_string());
    }
    info!("[web-control] browser client {peer} authenticated");

    let client_id = state.add_client();
    let (bus_id, mut rx, history) = bus.subscribe_with_history();

    // Phase 2 + 3 live in a block so every `?` skips straight to cleanup.
    let result: Result<(), String> = async {
        // Phase 2: hello + current status + cached snapshot + active prompts.
        send_frame(&mut sink, &model::hello_frame(refresh_while_unfocused)).await?;
        send_frame(&mut sink, &state.get_status().await).await?;
        for frame in state.snapshot().await {
            send_frame(&mut sink, &frame).await?;
        }
        for frame in state.prompt_frames().await {
            send_frame(&mut sink, &frame).await?;
        }
        // Replay the buffered log backlog so a newly-connected surface is not blank.
        for frame in history {
            send_frame(&mut sink, &frame).await?;
        }

        // Phase 3: stream.
        loop {
            tokio::select! {
                msg = read.next() => {
                    let Some(msg) = msg else { break };
                    let msg = msg.map_err(|e| format!("read error: {e}"))?;
                    if let WsMessage::Text(text) = msg {
                        handle_client_frame(&text, client_id, &state, &engine, &bus).await;
                    }
                }
                frame = rx.recv() => {
                    let Some(frame) = frame else { break };
                    if send_frame(&mut sink, &frame).await.is_err() {
                        break;
                    }
                }
            }
        }
        Ok(())
    }
    .await;

    state.remove_client(client_id).await;
    bus.unsubscribe(bus_id);
    result
}

/// Whether the first WS frame is a valid `{"type":"auth",...}`. When
/// `require_auth` is false (loopback), any well-formed auth frame is accepted
/// regardless of token — the same friction-free model as every other module UI.
fn auth_frame_ok(msg: &WsMessage, token: &str, require_auth: bool) -> bool {
    let WsMessage::Text(text) = msg else {
        return false;
    };
    let Ok(v) = serde_json::from_str::<Value>(text) else {
        return false;
    };
    let is_auth = v.get("type").and_then(|t| t.as_str()) == Some("auth");
    if !is_auth {
        return false;
    }
    if !require_auth {
        return true;
    }
    v.get("token").and_then(|t| t.as_str()) == Some(token)
}

/// Dispatch one authenticated client frame.
async fn handle_client_frame(
    text: &str,
    client_id: u64,
    state: &SharedState,
    engine: &Arc<RwLock<Option<EngineHandle>>>,
    bus: &Bus,
) {
    let Ok(v) = serde_json::from_str::<Value>(text) else {
        return;
    };
    match v.get("type").and_then(|t| t.as_str()) {
        Some("set_views") => {
            let views = v
                .get("views")
                .and_then(|a| a.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str())
                        .filter_map(View::from_name)
                        .collect()
                })
                .unwrap_or_default();
            state.set_views(client_id, views).await;
        }
        Some("query") => {
            let query_id = v.get("query_id").and_then(|x| x.as_str()).unwrap_or("");
            let sql = v.get("sql").and_then(|x| x.as_str()).unwrap_or("");
            if !query_id.is_empty() {
                if let Some(engine) = engine.read().await.clone() {
                    if let Err(e) = engine.send_query(query_id, sql).await {
                        warn!("[web-control] query {query_id} failed: {e}");
                    }
                }
            }
        }
        Some("prompt_response") => {
            let id = v.get("prompt_id_uuid7").and_then(|x| x.as_str()).unwrap_or("");
            let accepted = v.get("accepted").and_then(|x| x.as_bool()).unwrap_or(false);
            let reason = v.get("reason").and_then(|x| x.as_str()).unwrap_or("");
            let values: std::collections::HashMap<String, String> = v
                .get("values")
                .and_then(|x| x.as_object())
                .map(|m| {
                    m.iter()
                        .filter_map(|(k, val)| val.as_str().map(|s| (k.clone(), s.to_string())))
                        .collect()
                })
                .unwrap_or_default();
            if !id.is_empty() {
                // Drop it from the shared cache and tell other tabs, then answer.
                state.remove_prompt(id).await;
                bus.publish(model::prompt_remove_frame(id, false));
                if let Some(engine) = engine.read().await.clone() {
                    if let Err(e) = engine.send_prompt_response(id, accepted, reason, values).await
                    {
                        warn!("[web-control] prompt response failed: {e}");
                    }
                }
            }
        }
        Some("module_control") => {
            let action = match v.get("action").and_then(|x| x.as_str()) {
                Some("start") => 1,
                Some("stop") => 2,
                Some("delete") => 3,
                Some("set_autostart") => 4,
                _ => 0,
            };
            let module_name = v.get("module_name").and_then(|x| x.as_str()).unwrap_or("");
            let autostart = v.get("autostart").and_then(|x| x.as_bool()).unwrap_or(false);
            if action != 0 && !module_name.is_empty() {
                if let Some(engine) = engine.read().await.clone() {
                    if let Err(e) = engine.send_module_control(action, module_name, autostart).await
                    {
                        warn!("[web-control] module_control {module_name} failed: {e}");
                    }
                }
            }
        }
        _ => {}
    }
}

async fn send_frame(sink: &mut BrowserSink, frame: &Value) -> Result<(), String> {
    sink.send(WsMessage::Text(frame.to_string()))
        .await
        .map_err(|e| format!("send error: {e}"))
}
