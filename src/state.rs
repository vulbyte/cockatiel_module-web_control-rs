//! Shared bridge state: the latest result per query (for snapshot-on-connect)
//! and the per-client view-interest set (for on-demand heavy polling).

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};

use tokio::sync::Mutex;

use crate::queries::View;

/// An active prompt cached for snapshot-on-connect and expiry.
struct PromptEntry {
    frame: serde_json::Value,
    deadline_ms: i64,
}

/// The latest `query_result` frame per `query_id`, plus the per-client view
/// interest. `clients` maps a client id to the views it currently has open; the
/// poll loop ORs these together to decide which heavy queries to fire.
pub struct SharedState {
    cache: Mutex<HashMap<String, serde_json::Value>>,
    status: Mutex<serde_json::Value>,
    clients: Mutex<HashMap<u64, HashSet<View>>>,
    prompts: Mutex<HashMap<String, PromptEntry>>,
    next_client_id: AtomicU64,
}

impl SharedState {
    pub fn new() -> Self {
        Self {
            cache: Mutex::new(HashMap::new()),
            status: Mutex::new(serde_json::json!({
                "type": "status", "connected": false, "engine_status": "disconnected", "message": ""
            })),
            clients: Mutex::new(HashMap::new()),
            prompts: Mutex::new(HashMap::new()),
            next_client_id: AtomicU64::new(1),
        }
    }

    /// Cache an active prompt so a late-connecting client still sees it.
    pub async fn add_prompt(&self, id: &str, frame: serde_json::Value, deadline_ms: i64) {
        self.prompts.lock().await.insert(id.to_string(), PromptEntry { frame, deadline_ms });
    }

    /// Drop a prompt (answered or expired).
    pub async fn remove_prompt(&self, id: &str) {
        self.prompts.lock().await.remove(id);
    }

    /// The active prompt frames, for snapshot-on-connect.
    pub async fn prompt_frames(&self) -> Vec<serde_json::Value> {
        self.prompts.lock().await.values().map(|e| e.frame.clone()).collect()
    }

    /// Remove and return the ids of every prompt whose deadline has passed.
    pub async fn drain_expired(&self, now_ms: i64) -> Vec<String> {
        let mut prompts = self.prompts.lock().await;
        let expired: Vec<String> = prompts
            .iter()
            .filter(|(_, e)| e.deadline_ms <= now_ms)
            .map(|(id, _)| id.clone())
            .collect();
        for id in &expired {
            prompts.remove(id);
        }
        expired
    }

    /// Store (or replace) the cached result frame for `query_id`.
    pub async fn put(&self, query_id: &str, frame: serde_json::Value) {
        let mut cache = self.cache.lock().await;
        cache.insert(query_id.to_string(), frame);
    }

    /// The full snapshot of cached results, oldest-first is not meaningful here
    /// so callers iterate in insertion order.
    pub async fn snapshot(&self) -> Vec<serde_json::Value> {
        let cache = self.cache.lock().await;
        cache.values().cloned().collect()
    }

    /// Update the last known engine-connection status frame.
    pub async fn set_status(&self, frame: serde_json::Value) {
        let mut status = self.status.lock().await;
        *status = frame;
    }

    /// The last known engine-connection status frame.
    pub async fn get_status(&self) -> serde_json::Value {
        self.status.lock().await.clone()
    }

    /// Allocate a client id.
    pub fn add_client(&self) -> u64 {
        self.next_client_id.fetch_add(1, Ordering::SeqCst)
    }

    /// Register/update a client's declared views.
    pub async fn set_views(&self, client_id: u64, views: Vec<View>) {
        let mut clients = self.clients.lock().await;
        clients.insert(client_id, views.into_iter().collect());
    }

    /// Drop a client (on disconnect), so its views stop forcing heavy polls.
    pub async fn remove_client(&self, client_id: u64) {
        let mut clients = self.clients.lock().await;
        clients.remove(&client_id);
    }

    /// The union of every client's declared views.
    pub async fn interest(&self) -> Vec<View> {
        let clients = self.clients.lock().await;
        let mut set = HashSet::new();
        for views in clients.values() {
            set.extend(views.iter().copied());
        }
        set.into_iter().collect()
    }
}

impl Default for SharedState {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn interest_is_the_union_across_clients() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let st = SharedState::new();
            let a = st.add_client();
            let b = st.add_client();
            st.set_views(a, vec![View::TopUsers, View::Audit]).await;
            st.set_views(b, vec![View::StreamManager]).await;
            let mut interest = st.interest().await;
            interest.sort_by_key(|v| format!("{v:?}"));
            assert_eq!(interest.len(), 3);
            st.remove_client(a).await;
            let interest = st.interest().await;
            assert_eq!(interest, vec![View::StreamManager]);
        });
    }

    #[test]
    fn cache_replaces_by_query_id() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let st = SharedState::new();
            st.put("stats", json!({"query_id":"stats","blob":"1"})).await;
            st.put("stats", json!({"query_id":"stats","blob":"2"})).await;
            let snap = st.snapshot().await;
            assert_eq!(snap.len(), 1);
            assert_eq!(snap[0]["blob"], "2");
        });
    }

    #[test]
    fn prompts_are_cached_replayed_and_expire() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let st = SharedState::new();
            st.add_prompt("a", json!({"type":"prompt","prompt_id_uuid7":"a"}), 1000).await;
            st.add_prompt("b", json!({"type":"prompt","prompt_id_uuid7":"b"}), 5000).await;
            // Both are replayable to a new client.
            assert_eq!(st.prompt_frames().await.len(), 2);
            // Only "a" is past its deadline at t=2000.
            let expired = st.drain_expired(2000).await;
            assert_eq!(expired, vec!["a".to_string()]);
            assert_eq!(st.prompt_frames().await.len(), 1);
            // Answering removes the rest.
            st.remove_prompt("b").await;
            assert!(st.prompt_frames().await.is_empty());
        });
    }

    #[test]
    fn bus_fans_out_to_every_listener_and_replays_log_history() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let bus = Bus::new(4);
            let (id1, mut r1, h1) = bus.subscribe_with_history();
            assert!(h1.is_empty());
            bus.publish(json!({"type":"log","message":"a"}));
            bus.publish(json!({"type":"status","connected":true}));
            bus.publish(json!({"type":"log","message":"b"}));

            // A late listener gets the two LOG frames as history (not the status).
            let (_id2, mut r2, h2) = bus.subscribe_with_history();
            assert_eq!(h2.len(), 2);
            assert_eq!(h2[0]["message"], "a");
            assert_eq!(h2[1]["message"], "b");

            // A subsequent publish reaches BOTH listeners live.
            bus.publish(json!({"type":"log","message":"c"}));
            let mut n1 = 0;
            while r1.try_recv().is_ok() { n1 += 1; }
            let mut n2 = 0;
            while r2.try_recv().is_ok() { n2 += 1; }
            assert_eq!(n1, 4, "first listener sees everything published after it subscribed");
            assert_eq!(n2, 1, "late listener only sees live frames after subscribing");
            bus.unsubscribe(id1);
        });
    }
}

/// A per-listener signal bus for the control surface.
///
/// Every connected surface (browser tab) gets its OWN unbounded channel, so any
/// number of surfaces can connect and no listener can drop frames because
/// another is slow (a shared `broadcast` channel can lag-drop). Recent log
/// frames are also kept in a bounded ring so a newly-connected surface is
/// replayed the log backlog (history), not just live lines.
pub struct Bus {
    listeners: std::sync::Mutex<Vec<(u64, tokio::sync::mpsc::UnboundedSender<serde_json::Value>)>>,
    next_id: AtomicU64,
    logs: std::sync::Mutex<std::collections::VecDeque<serde_json::Value>>,
    log_cap: usize,
}

impl Bus {
    pub fn new(log_cap: usize) -> Self {
        Self {
            listeners: std::sync::Mutex::new(Vec::new()),
            next_id: AtomicU64::new(1),
            logs: std::sync::Mutex::new(std::collections::VecDeque::new()),
            log_cap: log_cap.max(1),
        }
    }

    /// Register a listener and atomically return its id, receiver, and the
    /// current log history. Holding the log lock while registering guarantees a
    /// log published after this call is delivered on the channel (not also
    /// replayed from history), and every log before it is in the history.
    pub fn subscribe_with_history(
        &self,
    ) -> (
        u64,
        tokio::sync::mpsc::UnboundedReceiver<serde_json::Value>,
        Vec<serde_json::Value>,
    ) {
        let logs = self.logs.lock().unwrap();
        let hist: Vec<serde_json::Value> = logs.iter().cloned().collect();
        let mut listeners = self.listeners.lock().unwrap();
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        listeners.push((id, tx));
        (id, rx, hist)
    }

    pub fn unsubscribe(&self, id: u64) {
        self.listeners.lock().unwrap().retain(|(i, _)| *i != id);
    }

    /// Deliver a frame to every live listener (dropping any whose channel closed).
    /// Log frames are also recorded in the bounded ring for history replay.
    pub fn publish(&self, frame: serde_json::Value) {
        if frame.get("type").and_then(|t| t.as_str()) == Some("log") {
            let mut logs = self.logs.lock().unwrap();
            logs.push_back(frame.clone());
            while logs.len() > self.log_cap {
                logs.pop_front();
            }
        }
        let mut listeners = self.listeners.lock().unwrap();
        listeners.retain(|(_, tx)| tx.send(frame.clone()).is_ok());
    }

}
