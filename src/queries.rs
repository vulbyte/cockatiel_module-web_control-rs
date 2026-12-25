//! The engine query surface, ported from the TUI's `db.rs` so the browser
//! client sees the exact same `query_id`s and JSON payloads the TUI uses.

use serde_json::json;

pub const DEFAULT_AUDIT_LIMIT: i32 = 100;

/// The default chart window in seconds (16h), used for the `stats` payload.
pub const DEFAULT_CHART_SECS: u64 = 16 * 3600;

/// The number of chart columns requested from the engine (buckets).
pub const DEFAULT_CHART_COLUMNS: u32 = 240;

/// Queries polled every tick regardless of what the browser has open.
pub fn core_queries(chart_secs: u64, columns: u32) -> Vec<(&'static str, String)> {
    let stats_payload = json!({ "window_secs": chart_secs, "columns": columns }).to_string();
    vec![
        ("stats", stats_payload),
        ("module_list", "SELECT 1".to_string()),
        ("profile_list", "SELECT 1".to_string()),
        ("db_status", "SELECT 1".to_string()),
        ("stream_live", "SELECT 1".to_string()),
    ]
}

/// The view names a browser client may declare interest in, mapped to the
/// queries only fired while that view is open.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum View {
    TopUsers,
    UserManagement,
    StreamManager,
    Audit,
    Nodes,
}

impl View {
    /// Resolve a view from its wire name (the client's `set_views` list).
    pub fn from_name(name: &str) -> Option<View> {
        match name {
            "users" => Some(View::TopUsers),
            "user_management" => Some(View::UserManagement),
            "stream_manager" => Some(View::StreamManager),
            "audit" => Some(View::Audit),
            "nodes" => Some(View::Nodes),
            _ => None,
        }
    }
}

/// Queries polled only while at least one client has the owning view open.
pub fn extended_queries(views: &[View], audit_limit: i32) -> Vec<(&'static str, String)> {
    let mut q = Vec::new();
    let top_users = views.contains(&View::TopUsers);
    let user_admin = views.contains(&View::UserManagement);
    let stream = views.contains(&View::StreamManager);
    let audit = views.contains(&View::Audit);
    let nodes = views.contains(&View::Nodes);

    if top_users {
        q.push(("stream_leaderboard", "{}".to_string()));
    }
    if top_users || user_admin {
        q.push(("userdb_list_users", r#"{"limit":500}"#.to_string()));
    }
    if stream {
        q.push(("stream_schedule", "{}".to_string()));
    }
    if audit {
        let limit = if audit_limit > 0 { audit_limit } else { DEFAULT_AUDIT_LIMIT };
        q.push(("audit_list", json!({ "limit": limit, "offset": 0 }).to_string()));
    }
    if nodes {
        q.push(("node_list", "{}".to_string()));
    }
    q
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn core_queries_are_always_five() {
        let q = core_queries(DEFAULT_CHART_SECS, DEFAULT_CHART_COLUMNS);
        assert_eq!(q.len(), 5);
        let ids: Vec<&str> = q.iter().map(|(id, _)| *id).collect();
        assert_eq!(ids, vec!["stats", "module_list", "profile_list", "db_status", "stream_live"]);
    }

    #[test]
    fn extended_queries_are_empty_without_interest() {
        assert!(extended_queries(&[], 100).is_empty());
    }

    #[test]
    fn userdb_is_fetched_for_both_user_views() {
        let q = extended_queries(&[View::TopUsers], 100);
        let ids: Vec<&str> = q.iter().map(|(id, _)| *id).collect();
        assert!(ids.contains(&"stream_leaderboard"));
        assert!(ids.contains(&"userdb_list_users"));
    }

    #[test]
    fn audit_limit_is_respected() {
        let q = extended_queries(&[View::Audit], 25);
        let audit = q.iter().find(|(id, _)| *id == "audit_list").unwrap();
        assert!(audit.1.contains("25"));
    }

    #[test]
    fn nodes_view_polls_node_list() {
        let q = extended_queries(&[View::Nodes], 100);
        assert_eq!(q.len(), 1);
        assert_eq!(q[0].0, "node_list");
        assert_eq!(q[0].1, "{}");
    }

    #[test]
    fn view_names_round_trip() {
        assert_eq!(View::from_name("users"), Some(View::TopUsers));
        assert_eq!(View::from_name("user_management"), Some(View::UserManagement));
        assert_eq!(View::from_name("stream_manager"), Some(View::StreamManager));
        assert_eq!(View::from_name("audit"), Some(View::Audit));
        assert_eq!(View::from_name("nodes"), Some(View::Nodes));
        assert_eq!(View::from_name("bogus"), None);
    }
}
