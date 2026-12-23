//! JSON wire frames between the bridge and browser clients. Every frame is a
//! `serde_json::Value` with a `"type"` discriminator.

use serde_json::{json, Value};

use cockatiel_client::proto::{EngineTick, Prompt};

/// The `hello` frame sent right after a client authenticates. Carries the
/// bridge-side UI preferences (not engine config) so the page can apply them
/// without a second round-trip.
pub fn hello_frame(refresh_while_unfocused: bool) -> Value {
    json!({
        "type": "hello",
        "protocol": 1,
        "module": "web-control",
        "refresh_while_unfocused": refresh_while_unfocused,
    })
}

/// The engine's 1s heartbeat relayed to browser clients. `modules` is flattened
/// to `{module, last_seen_ms}` so the UI can recompute elapsed contact time on
/// each tick.
pub fn tick_frame(tick: &EngineTick) -> Value {
    let modules: Vec<Value> = tick
        .modules
        .iter()
        .map(|m| {
            json!({
                "module": m.module_name,
                "last_seen_ms": m.last_seen_ms,
            })
        })
        .collect();
    json!({
        "type": "tick",
        "now_ms": tick.now_ms,
        "modules": modules,
    })
}

/// The connection-lifecycle `status` frame.
pub fn status_frame(connected: bool, engine_status: &str, message: &str) -> Value {
    json!({
        "type": "status",
        "connected": connected,
        "engine_status": engine_status,
        "message": message,
    })
}

/// A forwarded engine `DatabaseQueryResult`. `blob` is the raw JSON result
/// payload as a string; the client parses it.
pub fn query_result_frame(query_id: &str, success: bool, error: &str, blob: &str) -> Value {
    json!({
        "type": "query_result",
        "query_id": query_id,
        "success": success,
        "error": error,
        "blob": blob,
    })
}

/// A relayed log line (engine / module / bridge).
pub fn log_frame(source: &str, message: &str, event_type: i32) -> Value {
    json!({
        "type": "log",
        "source": source,
        "message": message,
        "event_type": event_type,
    })
}

/// A relayed engine prompt. The client picks its input widget from `prompt_type`
/// and answers with a `prompt_response` frame. `deadline_ms` (epoch-ms) lets the
/// client show a correct countdown even for a replayed prompt.
pub fn prompt_frame(p: &Prompt, deadline_ms: i64) -> Value {
    let fields: Vec<Value> = p
        .fields
        .iter()
        .map(|f| {
            json!({
                "key": f.key,
                "label": f.label,
                "help": f.help,
                "kind": f.kind,
                "required": f.required,
                "initial": f.initial,
                "options": f.options,
            })
        })
        .collect();
    json!({
        "type": "prompt",
        "prompt_id_uuid7": p.prompt_id_uuid7,
        "prompt": p.prompt,
        "details": p.details,
        "yes_dialog": p.yes_dialog,
        "no_dialog": p.no_dialog,
        "timeout": p.timeout,
        "deadline_ms": deadline_ms,
        "origin": p.origin,
        "origin_uuid7": p.origin_uuid7,
        "instructions": p.instructions,
        "link": p.link,
        "input_label": p.input_label,
        "prompt_type": p.prompt_type,
        "fields": fields,
    })
}

/// A frame telling clients to drop a prompt (answered or expired).
pub fn prompt_remove_frame(id: &str, expired: bool) -> Value {
    json!({
        "type": "prompt_remove",
        "prompt_id_uuid7": id,
        "expired": expired,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_frame_carries_a_type() {
        assert_eq!(hello_frame(true)["type"], "hello");
        assert_eq!(status_frame(true, "connected", "")["type"], "status");
        assert_eq!(query_result_frame("x", true, "", "")["type"], "query_result");
        assert_eq!(log_frame("engine", "hi", 1)["type"], "log");
        assert_eq!(prompt_frame(&Prompt::default(), 123)["type"], "prompt");
        assert_eq!(prompt_frame(&Prompt::default(), 123)["deadline_ms"], 123);
        assert_eq!(prompt_remove_frame("id", true)["type"], "prompt_remove");
    }

    #[test]
    fn hello_exposes_refresh_while_unfocused() {
        assert_eq!(hello_frame(true)["refresh_while_unfocused"], true);
        assert_eq!(hello_frame(false)["refresh_while_unfocused"], false);
    }

    #[test]
    fn tick_frame_flattens_module_last_seen() {
        use cockatiel_client::proto::ModuleLastSeen;
        let tick = EngineTick {
            now_ms: 1_700_000_000_000,
            modules: vec![
                ModuleLastSeen {
                    module_name: "alpha".to_string(),
                    last_seen_ms: 1_699_999_999_000,
                },
                ModuleLastSeen {
                    module_name: "beta".to_string(),
                    last_seen_ms: 0,
                },
            ],
        };
        let f = tick_frame(&tick);
        assert_eq!(f["type"], "tick");
        assert_eq!(f["now_ms"], 1_700_000_000_000i64);
        assert_eq!(f["modules"].as_array().unwrap().len(), 2);
        assert_eq!(f["modules"][0]["module"], "alpha");
        assert_eq!(f["modules"][0]["last_seen_ms"], 1_699_999_999_000i64);
        assert_eq!(f["modules"][1]["module"], "beta");
    }

    #[test]
    fn tick_frame_with_no_modules_is_an_empty_list() {
        let f = tick_frame(&EngineTick::default());
        assert_eq!(f["type"], "tick");
        assert_eq!(f["modules"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn query_result_blob_round_trips_as_string() {
        let f = query_result_frame("stats", true, "", r#"{"total":1}"#);
        assert_eq!(f["query_id"], "stats");
        assert_eq!(f["blob"], r#"{"total":1}"#);
    }

    #[test]
    fn prompt_frame_serializes_form_fields() {
        use cockatiel_client::proto::PromptField;
        let p = Prompt {
            fields: vec![PromptField {
                key: "api_key".to_string(),
                label: "API key".to_string(),
                help: "keep it secret".to_string(),
                kind: 1,
                required: true,
                initial: "".to_string(),
                options: vec![],
            }],
            ..Default::default()
        };
        let f = prompt_frame(&p, 0);
        let fields = f["fields"].as_array().unwrap();
        assert_eq!(fields.len(), 1);
        assert_eq!(fields[0]["key"], "api_key");
        assert_eq!(fields[0]["kind"], 1);
        assert_eq!(fields[0]["required"], true);
        assert_eq!(fields[0]["options"].as_array().unwrap().len(), 0);
    }
}
