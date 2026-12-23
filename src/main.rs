mod config;
mod engine;
mod model;
mod queries;
mod server;
mod state;
mod static_files;

use std::sync::Arc;
use std::time::Duration;

use futures_util::StreamExt;
use tokio::sync::RwLock;
use tokio_tungstenite::tungstenite::protocol::Message as WsMessage;
use tracing::{info, warn, Level};

use cockatiel_client::proto::container_for_module::Payload as ModulePayload;
use cockatiel_client::CockatielClient;

use config::BridgeConfig;
use engine::{decode_module_frame, EngineHandle, Session, WsReadHalf};
use queries::{core_queries, extended_queries, DEFAULT_CHART_COLUMNS, DEFAULT_CHART_SECS};
use state::{Bus, SharedState};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let subscriber = tracing_subscriber::FmtSubscriber::builder()
        .with_max_level(Level::INFO)
        .with_ansi(false)
        .with_writer(std::io::stderr)
        .finish();
    tracing::subscriber::set_global_default(subscriber).unwrap();

    let config = BridgeConfig::load_or_default();
    info!("[web-control] starting");
    eprintln!(
        "[web-control] web UI ready at http://localhost:{}/  (token is injected into the page automatically; manual token: {})",
        config.http_port, config.token
    );

    // Bind both listeners up front so a duplicate instance fails fast (singleton)
    // and the UI is servable before the engine is up. The engine then connects in
    // the background via read_loop, retrying with backoff (never exiting).
    let ws_addr = format!("{}:{}", config.ws_addr(), config.ws_port);
    let ws_listener = tokio::net::TcpListener::bind(&ws_addr)
        .await
        .map_err(|e| format!("cannot bind browser WS on {ws_addr}: {e}"))?;
    let http_addr = format!("{}:{}", config.http_addr(), config.http_port);
    let http_listener = tokio::net::TcpListener::bind(&http_addr)
        .await
        .map_err(|e| format!("cannot bind HTTP on {http_addr}: {e}"))?;

    let engine_state: Arc<RwLock<Option<EngineHandle>>> = Arc::new(RwLock::new(None));
    let state = Arc::new(SharedState::new());
    // Per-listener signal bus (unlimited surfaces, no lag-drops) + log history.
    let bus = Arc::new(Bus::new(1024));

    // Read loop: owns ALL engine connection attempts + reconnects, feeding the
    // state cache + browser broadcast. Starts disconnected.
    tokio::spawn(read_loop(
        engine_state.clone(),
        state.clone(),
        bus.clone(),
        config.reconnect_base_secs,
        config.reconnect_max_secs,
        None,
    ));

    // Poll loop: core + interest-gated queries.
    tokio::spawn(poll_loop(
        engine_state.clone(),
        state.clone(),
        config.poll_ms,
        config.audit_limit,
    ));

    // Prompt expiry: deny + drop prompts past their deadline (the TUI does the
    // same), so an unanswered prompt never lingers in the queue.
    tokio::spawn(prompt_expiry_loop(
        engine_state.clone(),
        state.clone(),
        bus.clone(),
    ));

    // Browser WebSocket server.
    let ws_port = config.ws_port;
    let token = config.token.clone();
    let require_auth = config.require_auth();
    let refresh_while_unfocused = config.refresh_while_unfocused;
    let mut ws_task = tokio::spawn(server::run(
        ws_listener,
        token.clone(),
        require_auth,
        refresh_while_unfocused,
        state.clone(),
        engine_state.clone(),
        bus,
    ));

    // Static web server (serves the browser UI from ./web) + the shared
    // layout/hotkey files. The token is injected only on loopback; when remote
    // access is on the page prompts for it, so remote is a real gate.
    let web_root = resolve_asset_dir("web");
    let styles_root = resolve_asset_dir("styles");
    let theme_count = std::fs::read_dir(&styles_root)
        .map(|r| {
            r.flatten()
                .filter(|e| e.path().extension().and_then(|x| x.to_str()) == Some("css"))
                .count()
        })
        .unwrap_or(0);
    info!(
        "[web-control] web root: {} ; themes root: {} ({} .css themes)",
        web_root.display(),
        styles_root.display(),
        theme_count
    );
    if theme_count == 0 {
        warn!(
            "[web-control] no theme .css files found in {} — /themes and /styles will be empty",
            styles_root.display()
        );
    }
    let inject_token = if require_auth { String::new() } else { token.clone() };
    let theme = Arc::new(std::sync::Mutex::new(config.theme.clone()));
    let chart_path = static_files::resolve_rank_chart(&config.data_dir());
    info!("[web-control] rank chart: {}", chart_path.display());
    let ctx = Arc::new(static_files::WebContext {
        token: inject_token,
        ws_port,
        layout_path: config.layout_path(),
        hotkey_path: config.hotkey_path(),
        styles_root,
        theme,
        config_path: cockatiel_client::devcfg::resolve("web_control_config.json"),
        chart_path,
        dev: cockatiel_client::devcfg::is_dev(),
    });
    let mut http_task = tokio::spawn(static_files::run(http_listener, web_root, ctx));

    tokio::select! {
        _ = tokio::signal::ctrl_c() => {
            info!("[web-control] shutting down");
            Ok(())
        }
        res = &mut ws_task => {
            warn!("[web-control] WS server exited: {res:?}");
            Err(format!("WS server exited: {res:?}").into())
        }
        res = &mut http_task => {
            warn!("[web-control] HTTP server exited: {res:?}");
            Err(format!("HTTP server exited: {res:?}").into())
        }
    }
}

/// Engine read loop: decode frames, answer probes, forward results/prompts/logs
/// to the browser broadcast, and reconnect (with backoff) when the link drops.
#[allow(clippy::too_many_arguments)]
async fn read_loop(
    engine_state: Arc<RwLock<Option<EngineHandle>>>,
    state: Arc<SharedState>,
    bus: Arc<Bus>,
    reconnect_base_secs: u32,
    reconnect_max_secs: u32,
    mut read: Option<WsReadHalf>,
) {
    let mut backoff = reconnect_base_secs.max(1);

    loop {
        let Some(stream) = read.as_mut() else {
            set_status(
                &state,
                &bus,
                false,
                "reconnecting",
                &format!("reconnecting in {backoff}s..."),
            )
            .await;
            tokio::time::sleep(Duration::from_secs(backoff as u64)).await;
            match CockatielClient::connect_once("web-control.json").await {
                Ok(client) => {
                    let (write, new_read) = client.stream.split();
                    let session = Session {
                        auth_token: client.auth_token,
                        module_name: client.config.module_name.clone(),
                        instance_uuid7: client.instance_uuid7,
                    };
                    info!(
                        "[web-control] authenticated as {} [{}]",
                        session.module_name, session.instance_uuid7
                    );
                    *engine_state.write().await = Some(EngineHandle::new(session, write));
                    read = Some(new_read);
                    set_status(&state, &bus, true, "connected", "").await;
                    // One-shot engine metadata so authority tiers / version are
                    // cached for newly connected clients.
                    if let Some(engine) = engine_state.read().await.clone() {
                        let _ = engine.send_query("engine_info", "SELECT 1").await;
                    }
                }
                Err(e) => {
                    warn!("[web-control] engine reconnect failed: {e}");
                    backoff = (backoff * 2).min(reconnect_max_secs.max(1));
                }
            }
            continue;
        };

        let msg = stream.next().await;
        match msg {
            None => {
                set_status(&state, &bus, false, "disconnected", "").await;
                read = None;
                *engine_state.write().await = None;
            }
            Some(Err(e)) => {
                warn!("[web-control] engine read error: {e}");
                set_status(&state, &bus, false, "disconnected", "").await;
                read = None;
                *engine_state.write().await = None;
            }
            Some(Ok(WsMessage::Binary(data))) => {
                // A real frame confirms the link is healthy; only then reset backoff
                // so an accept-then-drop loop keeps backing off exponentially.
                backoff = reconnect_base_secs.max(1);
                handle_engine_frame(data.as_ref(), &engine_state, &state, &bus).await;
            }
            Some(Ok(_)) => {}
        }
    }
}

/// Handle one engine frame: probe answers, token rotation, and result/log/prompt
/// forwarding into the state cache + browser broadcast.
async fn handle_engine_frame(
    data: &[u8],
    engine_state: &Arc<RwLock<Option<EngineHandle>>>,
    state: &SharedState,
    bus: &Bus,
) {
    let Some(container) = decode_module_frame(data) else {
        return;
    };
    let Some(payload) = container.payload else {
        return;
    };
    match payload {
        ModulePayload::AuthVerify(_) => {
            if let Some(engine) = engine_state.read().await.clone() {
                let _ = engine.answer_probe().await;
            }
        }
        ModulePayload::AuthNew(a) => {
            if let Some(engine) = engine_state.read().await.clone() {
                engine.session.write().await.auth_token = a.new_auth;
            }
        }
        ModulePayload::DatabaseQueryResult(r) => {
            let blob = String::from_utf8_lossy(&r.result_blob).into_owned();
            let frame = model::query_result_frame(&r.query_id, r.success, &r.error, &blob);
            state.put(&r.query_id, frame.clone()).await;
            bus.publish(frame);
        }
        ModulePayload::Prompt(p) => {
            let timeout = if p.timeout > 0 { p.timeout as i64 } else { 30 };
            let deadline_ms = now_ms() + timeout * 1000;
            let frame = model::prompt_frame(&p, deadline_ms);
            state
                .add_prompt(&p.prompt_id_uuid7, frame.clone(), deadline_ms)
                .await;
            bus.publish(frame);
        }
        ModulePayload::Log(l) => {
            let frame = model::log_frame("engine", &l.log, 1);
            bus.publish(frame);
        }
        ModulePayload::Err(e) => {
            let frame = model::log_frame("engine", &e.log, 3);
            bus.publish(frame);
        }
        ModulePayload::ModuleControlResult(r) => {
            let event_type = if r.success { 1 } else { 3 };
            let frame = model::log_frame("engine", &r.message, event_type);
            bus.publish(frame);
        }
        ModulePayload::EngineTick(t) => {
            bus.publish(model::tick_frame(&t));
        }
        ModulePayload::Shutdown(_) => {
            info!("Engine requested shutdown — exiting");
            std::process::exit(0);
        }
        _ => {}
    }
}

/// Poll core + interest-gated queries every `poll_ms`.
async fn poll_loop(
    engine_state: Arc<RwLock<Option<EngineHandle>>>,
    state: Arc<SharedState>,
    poll_ms: u64,
    audit_limit: i32,
) {
    let mut interval = tokio::time::interval(Duration::from_millis(poll_ms.max(100)));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        interval.tick().await;
        let Some(engine) = engine_state.read().await.clone() else {
            continue;
        };
        for (id, sql) in core_queries(DEFAULT_CHART_SECS, DEFAULT_CHART_COLUMNS) {
            let _ = engine.send_query(id, &sql).await;
        }
        let views = state.interest().await;
        for (id, sql) in extended_queries(&views, audit_limit) {
            let _ = engine.send_query(id, &sql).await;
        }
    }
}

/// Update + broadcast the connection status frame.
async fn set_status(
    state: &SharedState,
    bus: &Bus,
    connected: bool,
    engine_status: &str,
    message: &str,
) {
    let frame = model::status_frame(connected, engine_status, message);
    state.set_status(frame.clone()).await;
    bus.publish(frame);
}

/// Resolve an asset directory (web/, styles/) relative to the process CWD when
/// it exists there (the normal `cargo run` case), else fall back to the crate
/// source dir baked in at compile time — so the UI and themes are found no
/// matter where the binary is launched from.
fn resolve_asset_dir(rel: &str) -> std::path::PathBuf {
    let rel_path = std::path::PathBuf::from(rel);
    if rel_path.is_dir() {
        return rel_path;
    }
    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(rel)
}

/// Epoch milliseconds now.
fn now_ms() -> i64 {    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Every second, deny + drop prompts whose deadline has passed.
async fn prompt_expiry_loop(
    engine_state: Arc<RwLock<Option<EngineHandle>>>,
    state: Arc<SharedState>,
    bus: Arc<Bus>,
) {
    loop {
        tokio::time::sleep(Duration::from_millis(1000)).await;
        let expired = state.drain_expired(now_ms()).await;
        for id in expired {
            if let Some(engine) = engine_state.read().await.clone() {
                let _ = engine
                    .send_prompt_response(&id, false, "", Default::default())
                    .await;
            }
            bus.publish(model::prompt_remove_frame(&id, true));
        }
    }
}
