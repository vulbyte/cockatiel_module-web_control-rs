use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

/// Strip surrounding quotes (single or double) and whitespace from a token.
pub fn normalize_token(t: &str) -> String {
    let s = t.trim();
    let s = if s.len() >= 2
        && ((s.starts_with('"') && s.ends_with('"')) || (s.starts_with('\'') && s.ends_with('\'')))
    {
        &s[1..s.len() - 1]
    } else {
        s
    };
    s.trim().to_string()
}

/// Runtime config for the web-control. `ws_*`/`http_*` are the LOCAL listeners the
/// browser connects to; `remote_access` switches them from loopback to a
/// wildcard bind so the page is reachable from another machine. Everything else
/// tunes the engine link and the poll cadence.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BridgeConfig {
    #[serde(default = "default_ws_bind")]
    pub ws_bind: String,
    #[serde(default = "default_ws_port")]
    pub ws_port: u16,
    #[serde(default = "default_http_bind")]
    pub http_bind: String,
    #[serde(default = "default_http_port")]
    pub http_port: u16,
    /// When true, both listeners bind `0.0.0.0` so the page is reachable from
    /// another machine. OFF by default — the token is then the only gate.
    #[serde(default)]
    pub remote_access: bool,
    /// Shared secret the browser must present on the WS handshake. Generated on
    /// first run when empty, then persisted.
    #[serde(default)]
    pub token: String,
    /// The selected UI theme file name (e.g. `midnight.css`). Empty = the
    /// modern-terminal default. The bridge injects this into the served HTML so
    /// the page loads the chosen theme on startup; the client writes it back
    /// here when the operator picks a theme.
    #[serde(default)]
    pub theme: String,
    /// Override the Cockatiel data dir (where the TUI keeps `layout.json` /
    /// `hotkey_config.json`). Empty = resolve like the TUI (`COCKATIEL_DATA_DIR`
    /// or `~/.cockatiel`).
    #[serde(default)]
    pub data_dir: String,
    /// Engine poll cadence (milliseconds).
    #[serde(default = "default_poll_ms")]
    pub poll_ms: u64,
    /// Row cap baked into the `audit_list` poll.
    #[serde(default = "default_audit_limit")]
    pub audit_limit: i32,
    /// Engine reconnect backoff base/cap (seconds).
    #[serde(default = "default_reconnect_base_secs")]
    pub reconnect_base_secs: u32,
    #[serde(default = "default_reconnect_max_secs")]
    pub reconnect_max_secs: u32,
    /// Whether the UI keeps recomputing the "last contact" elapsed times while
    /// the browser tab/window is unfocused. When false the cells show `…` until
    /// focus returns (ticks are still received; only rendering pauses).
    #[serde(default = "default_refresh_while_unfocused")]
    pub refresh_while_unfocused: bool,
}

fn default_ws_bind() -> String {
    "127.0.0.1".to_string()
}
fn default_ws_port() -> u16 {
    9737
}
fn default_http_bind() -> String {
    "127.0.0.1".to_string()
}
fn default_http_port() -> u16 {
    9738
}
fn default_poll_ms() -> u64 {
    2000
}
fn default_audit_limit() -> i32 {
    100
}
fn default_reconnect_base_secs() -> u32 {
    1
}
fn default_reconnect_max_secs() -> u32 {
    30
}
fn default_refresh_while_unfocused() -> bool {
    true
}

impl Default for BridgeConfig {
    fn default() -> Self {
        Self {
            ws_bind: default_ws_bind(),
            ws_port: default_ws_port(),
            http_bind: default_http_bind(),
            http_port: default_http_port(),
            remote_access: false,
            token: String::new(),
            theme: String::new(),
            data_dir: String::new(),
            poll_ms: default_poll_ms(),
            audit_limit: default_audit_limit(),
            reconnect_base_secs: default_reconnect_base_secs(),
            reconnect_max_secs: default_reconnect_max_secs(),
            refresh_while_unfocused: default_refresh_while_unfocused(),
        }
    }
}

impl BridgeConfig {
    pub fn load_or_default() -> Self {
        let base = "web_control_config.json";
        cockatiel_client::devcfg::reset_if_dev(base);
        let path = cockatiel_client::devcfg::resolve(base);
        let cfg = Self::load_or_default_from(&path);
        if let Ok(pretty) = serde_json::to_string_pretty(&cfg) {
            cockatiel_client::devcfg::ensure_factory_default(base, &pretty);
        }
        cfg
    }

    /// Load config, backfilling missing keys and generating a token on first
    /// run so the bridge is authenticated out of the box.
    pub fn load_or_default_from<P: AsRef<Path>>(path: P) -> Self {
        let path = path.as_ref();
        let mut cfg = if let Ok(data) = fs::read_to_string(path) {
            serde_json::from_str::<Self>(&data).unwrap_or_default()
        } else {
            Self::default()
        };

        // Normalize the token: strip surrounding quotes and whitespace so a
        // token pasted straight out of the JSON file (quotes and all) still
        // matches what the browser sends.
        cfg.token = normalize_token(&cfg.token);
        if cfg.token.is_empty() {
            cfg.token = uuid::Uuid::now_v7().to_string();
        }

        // Write the (possibly backfilled) config back so every key exists on
        // disk and the generated token is persisted for the browser to read.
        if let Ok(pretty) = serde_json::to_string_pretty(&cfg) {
            let _ = fs::write(path, pretty);
        }
        cfg
    }

    /// The effective WS bind address (loopback, or wildcard when remote).
    pub fn ws_addr(&self) -> String {
        if self.remote_access {
            "0.0.0.0".to_string()
        } else {
            self.ws_bind.clone()
        }
    }

    /// The effective HTTP bind address.
    pub fn http_addr(&self) -> String {
        if self.remote_access {
            "0.0.0.0".to_string()
        } else {
            self.http_bind.clone()
        }
    }

    /// Whether the WS must verify the token. Loopback is token-free (like every
    /// other module UI); only remote access enforces it.
    pub fn require_auth(&self) -> bool {
        self.remote_access
    }

    /// The Cockatiel data dir, resolved the same way the TUI's `user_data_dir`
    /// does (`COCKATIEL_DATA_DIR`, else `~/.cockatiel`), so the web UI and TUI
    /// share `layout.json` / `hotkey_config.json`.
    pub fn data_dir(&self) -> PathBuf {
        if !self.data_dir.trim().is_empty() {
            return PathBuf::from(self.data_dir.trim());
        }
        if let Some(dir) = std::env::var_os("COCKATIEL_DATA_DIR") {
            return PathBuf::from(dir);
        }
        std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".cockatiel")
    }

    pub fn layout_path(&self) -> PathBuf {
        self.data_dir().join("layout.json")
    }

    pub fn hotkey_path(&self) -> PathBuf {
        self.data_dir().join("hotkey_config.json")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tempdir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "web_control_test_{}_{}",
            std::process::id(),
            uuid::Uuid::now_v7()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn defaults_are_as_documented() {
        let cfg = BridgeConfig::default();
        assert_eq!(cfg.ws_bind, "127.0.0.1");
        assert_eq!(cfg.ws_port, 9737);
        assert_eq!(cfg.http_port, 9738);
        assert!(!cfg.remote_access);
        assert_eq!(cfg.poll_ms, 2000);
        assert_eq!(cfg.audit_limit, 100);
    }

    #[test]
    fn refresh_while_unfocused_defaults_to_true() {
        assert!(BridgeConfig::default().refresh_while_unfocused);
    }

    #[test]
    fn refresh_while_unfocused_is_backfilled_when_missing() {
        let dir = tempdir();
        let path = dir.join("cfg.json");
        fs::write(&path, r#"{ "ws_port": 9000 }"#).unwrap();
        let cfg = BridgeConfig::load_or_default_from(&path);
        assert!(cfg.refresh_while_unfocused, "missing key defaults to true");
        let written = fs::read_to_string(&path).unwrap();
        assert!(
            written.contains("refresh_while_unfocused"),
            "backfilled key persisted"
        );
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn refresh_while_unfocused_explicit_false_is_preserved() {
        let dir = tempdir();
        let path = dir.join("cfg.json");
        fs::write(&path, r#"{ "refresh_while_unfocused": false }"#).unwrap();
        let cfg = BridgeConfig::load_or_default_from(&path);
        assert!(!cfg.refresh_while_unfocused);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn an_empty_token_is_generated_and_persisted() {
        let dir = tempdir();
        let path = dir.join("cfg.json");
        fs::write(&path, r#"{ "ws_port": 9000 }"#).unwrap();
        let cfg = BridgeConfig::load_or_default_from(&path);
        assert!(!cfg.token.is_empty(), "token must be generated");
        assert_eq!(cfg.ws_port, 9000, "present key preserved");
        let written = fs::read_to_string(&path).unwrap();
        assert!(written.contains("token"), "generated token persisted");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn remote_access_flips_both_binds() {
        let mut cfg = BridgeConfig::default();
        assert_eq!(cfg.ws_addr(), "127.0.0.1");
        assert_eq!(cfg.http_addr(), "127.0.0.1");
        cfg.remote_access = true;
        assert_eq!(cfg.ws_addr(), "0.0.0.0");
        assert_eq!(cfg.http_addr(), "0.0.0.0");
    }

    #[test]
    fn token_quotes_and_whitespace_are_stripped() {
        assert_eq!(normalize_token("\"abc\""), "abc");
        assert_eq!(normalize_token("'abc'"), "abc");
        assert_eq!(normalize_token("  abc  "), "abc");
        assert_eq!(normalize_token("\" abc \""), "abc");
        assert_eq!(normalize_token(""), "");
    }

    #[test]
    fn a_quoted_token_in_config_is_normalized() {
        let dir = tempdir();
        let path = dir.join("cfg.json");
        // The value is the literal string `"quoted-token"` (with quotes).
        fs::write(&path, r#"{ "token": "\"quoted-token\"" }"#).unwrap();
        let cfg = BridgeConfig::load_or_default_from(&path);
        assert_eq!(cfg.token, "quoted-token");
        fs::remove_dir_all(&dir).ok();
    }
}
