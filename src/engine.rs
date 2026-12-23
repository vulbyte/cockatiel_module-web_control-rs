//! The engine write handle: owns the write half of the split engine stream and
//! the session credentials, so any task can send a query / answer a prompt
//! without holding the read half.

use std::sync::Arc;

use futures_util::SinkExt;
use prost::Message as _;
use tokio::sync::{Mutex, RwLock};
use tokio_tungstenite::tungstenite::protocol::Message as WsMessage;

use cockatiel_client::proto::container_for_engine::Payload as EnginePayload;
use cockatiel_client::proto::*;
use cockatiel_client::PROTOCOL_VERSION;

pub type WsStream =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;
pub type WsWriteHalf = futures_util::stream::SplitSink<WsStream, WsMessage>;
pub type WsReadHalf = futures_util::stream::SplitStream<WsStream>;

/// The engine-session identity. Held behind an `RwLock` so a reconnect can swap
/// it in place while the poll / server tasks keep using the current session.
#[derive(Clone, Default)]
pub struct Session {
    pub auth_token: String,
    pub module_name: String,
    pub instance_uuid7: String,
}

/// The bridge's handle to the engine. Send-only: queries are fire-and-forget
/// and their results come back through the read loop, which owns the read half.
#[derive(Clone)]
pub struct EngineHandle {
    pub session: Arc<RwLock<Session>>,
    write: Arc<Mutex<WsWriteHalf>>,
}

impl EngineHandle {
    pub fn new(session: Session, write: WsWriteHalf) -> Self {
        Self {
            session: Arc::new(RwLock::new(session)),
            write: Arc::new(Mutex::new(write)),
        }
    }

    /// Encode + send a payload using the current session credentials.
    pub async fn send_payload(&self, payload: EnginePayload) -> Result<(), String> {
        let session = self.session.read().await.clone();
        let container = ContainerForEngine {
            version: PROTOCOL_VERSION,
            auth_token: session.auth_token,
            module_name: session.module_name,
            module_instance_uuid7: session.instance_uuid7,
            payload: Some(payload),
        };
        let mut buf = Vec::new();
        container
            .encode(&mut buf)
            .map_err(|e| format!("encode error: {e}"))?;
        let mut write = self.write.lock().await;
        write
            .send(WsMessage::Binary(buf))
            .await
            .map_err(|e| format!("send error: {e}"))
    }

    /// Send a legacy `DatabaseQuery` (the query surface the engine still
    /// answers for control surfaces). `sql` is a JSON payload string.
    pub async fn send_query(&self, query_id: &str, sql: &str) -> Result<(), String> {
        self.send_payload(EnginePayload::DatabaseQuery(DatabaseQuery {
            query_id: query_id.to_string(),
            sql: sql.to_string(),
            params: Vec::new(),
        }))
        .await
    }

    /// Send a module-control action over the engine's typed `ModuleControl`
    /// path (start=1 / stop=2 / delete=3 / set_autostart=4). Used for delete
    /// and autostart, which the bridge can't do itself (no filesystem access).
    pub async fn send_module_control(
        &self,
        action: i32,
        module_name: &str,
        autostart: bool,
    ) -> Result<(), String> {
        self.send_payload(EnginePayload::ModuleControl(ModuleControl {
            action,
            module_name: module_name.to_string(),
            autostart,
        }))
        .await
    }

    /// Answer an engine prompt (e.g. the operator's credential/confirm answer).
    pub async fn send_prompt_response(
        &self,
        prompt_id_uuid7: &str,
        accepted: bool,
        reason: &str,
        values: std::collections::HashMap<String, String>,
    ) -> Result<(), String> {
        self.send_payload(EnginePayload::PromptResponse(PromptResponse {
            prompt_id_uuid7: prompt_id_uuid7.to_string(),
            accepted,
            reason: reason.to_string(),
            values,
        }))
        .await
    }

    /// Answer the engine's liveness probe.
    pub async fn answer_probe(&self) -> Result<(), String> {
        let token = self.session.read().await.auth_token.clone();
        self.send_payload(EnginePayload::AuthVerify(AuthVerify { cur_auth: token }))
            .await
    }
}

/// Decode a binary WS frame into a `ContainerForModule`.
pub fn decode_module_frame(data: &[u8]) -> Option<ContainerForModule> {
    ContainerForModule::decode(data).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_defaults_are_empty() {
        let s = Session::default();
        assert!(s.auth_token.is_empty());
        assert!(s.module_name.is_empty());
        assert!(s.instance_uuid7.is_empty());
    }
}
