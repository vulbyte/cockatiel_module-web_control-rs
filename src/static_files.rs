//! A minimal static + tiny-API server for the browser UI. Serves `web/` files
//! (injecting the token + WS port into `index.html`), and exposes the TUI's
//! shared `layout.json` / `hotkey_config.json` so both UIs use the same files.
//! No framework: a handful of routes, `Connection: close`, GET/PUT only.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tracing::{info, warn};

/// Shared server context (injected values + the data-dir file paths).
pub struct WebContext {
    pub token: String,
    pub ws_port: u16,
    pub layout_path: PathBuf,
    pub hotkey_path: PathBuf,
    pub styles_root: PathBuf,
    /// The currently configured theme file name ("" = modern default). Shared so
    /// a `PUT /theme` can update the injected value for the next page load.
    pub theme: Arc<Mutex<String>>,
    /// The module config file to persist the chosen theme into.
    pub config_path: PathBuf,
    /// The `rank_chart.json` served at `/rank_chart.json` (tiers + UI colors).
    pub chart_path: PathBuf,
    /// Whether the whole stack is in dev mode (injected into the page so it can
    /// reset its own theme selection).
    pub dev: bool,
}

/// Serve the web UI forever on the already-bound listener.
pub async fn run(listener: TcpListener, web_root: PathBuf, ctx: Arc<WebContext>) -> std::io::Result<()> {
    let addr = listener
        .local_addr()
        .map(|a| a.to_string())
        .unwrap_or_else(|_| "<unknown>".to_string());
    info!("[web-control] serving web UI on http://{addr}");

    loop {
        let (stream, peer) = match listener.accept().await {
            Ok(pair) => pair,
            Err(e) => {
                warn!("[web-control] HTTP accept error: {e}");
                continue;
            }
        };
        let web_root = web_root.clone();
        let ctx = Arc::clone(&ctx);
        tokio::spawn(async move {
            if let Err(e) = handle_http(stream, &web_root, &ctx).await {
                warn!("[web-control] HTTP {peer}: {e}");
            }
        });
    }
}

/// A parsed request: method, path, body.
struct Request {
    method: String,
    path: String,
    body: Vec<u8>,
}

async fn read_request(stream: &mut tokio::net::TcpStream) -> std::io::Result<Request> {
    let mut buf: Vec<u8> = Vec::new();
    let mut tmp = [0u8; 8192];
    // Read until the header terminator appears.
    let headers_end = loop {
        let n = stream.read(&mut tmp).await?;
        if n == 0 {
            break None;
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(pos) = find_subslice(&buf, b"\r\n\r\n") {
            break Some(pos);
        }
        if buf.len() > 1 << 20 {
            break None;
        }
    };
    let Some(headers_end) = headers_end else {
        return Ok(Request { method: "GET".into(), path: "/".into(), body: Vec::new() });
    };
    let header_text = String::from_utf8_lossy(&buf[..headers_end]).to_string();
    let mut lines = header_text.lines();
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("GET").to_string();
    let path = parts.next().unwrap_or("/").to_string();

    let content_length: usize = lines
        .find_map(|l| {
            let (k, v) = l.split_once(':')?;
            if k.eq_ignore_ascii_case("content-length") {
                v.trim().parse::<usize>().ok()
            } else {
                None
            }
        })
        .unwrap_or(0);

    let body_start = headers_end + 4;
    while buf.len() < body_start + content_length {
        let n = stream.read(&mut tmp).await?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&tmp[..n]);
    }
    let body_end = (body_start + content_length).min(buf.len());
    Ok(Request { method, path, body: buf[body_start..body_end].to_vec() })
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

async fn handle_http(mut stream: tokio::net::TcpStream, web_root: &Path, ctx: &WebContext) -> std::io::Result<()> {
    let req = read_request(&mut stream).await?;
    let path_only = req.path.split('?').next().unwrap_or("/");

    let (status, content_type, body): (u16, &str, Vec<u8>) = match (req.method.as_str(), path_only) {
        ("GET", "/layout.json") => read_json(&ctx.layout_path),
        ("PUT", "/layout.json") | ("POST", "/layout.json") => write_json(&ctx.layout_path, &req.body),
        ("GET", "/hotkey_config.json") => read_json(&ctx.hotkey_path),
        ("GET", "/rank_chart.json") => read_json(&ctx.chart_path),
        ("GET", "/themes") => (200, "application/json; charset=utf-8", list_themes(&ctx.styles_root)),
        ("PUT", "/theme") | ("POST", "/theme") => {
            let theme = parse_theme_body(&req.body);
            *ctx.theme.lock().unwrap() = theme.clone();
            persist_theme(&ctx.config_path, &theme);
            (200, "application/json; charset=utf-8", b"{\"ok\":true}".to_vec())
        }
        ("GET", p) if p.starts_with("/styles/") => match serve_styles(&ctx.styles_root, p) {
            Some((ct, body)) => (200, ct, body),
            None => (404, "text/plain", b"not found\n".to_vec()),
        },
        ("GET", _) => match serve_path(web_root, path_only, ctx) {
            Some((ct, body)) => (200, ct, body),
            None => (404, "text/plain", b"not found\n".to_vec()),
        },
        _ => (405, "text/plain", b"method not allowed\n".to_vec()),
    };

    let status_text = match status {
        200 => "OK",
        404 => "Not Found",
        405 => "Method Not Allowed",
        _ => "OK",
    };
    let response = format!(
        "HTTP/1.1 {status} {status_text}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-cache\r\n\r\n",
        body.len()
    );
    stream.write_all(response.as_bytes()).await?;
    stream.write_all(&body).await?;
    stream.shutdown().await?;
    Ok(())
}

/// Resolve the shared `rank_chart.json`: the `COCKATIEL_RANK_CHART` env var
/// (set by the TUI supervisor) wins; otherwise the copy in the data dir; else
/// walk up from the CWD to find the repo-root chart. Mirrors the engine/TUI
/// lookup so the browser gets the same chart the rest of the stack uses.
pub fn resolve_rank_chart(data_dir: &Path) -> PathBuf {
    if let Some(p) = std::env::var_os("COCKATIEL_RANK_CHART") {
        if !p.is_empty() {
            return PathBuf::from(p);
        }
    }
    let in_data_dir = data_dir.join("rank_chart.json");
    if in_data_dir.is_file() {
        return in_data_dir;
    }
    if let Ok(cwd) = std::env::current_dir() {
        if let Some(found) = find_chart_upwards(&cwd) {
            return found;
        }
    }
    in_data_dir
}

/// Walk `start` and its ancestors for a `rank_chart.json`, returning the first
/// one found. Split out so it is testable without touching the process CWD.
fn find_chart_upwards(start: &Path) -> Option<PathBuf> {
    start.ancestors().map(|dir| dir.join("rank_chart.json")).find(|p| p.is_file())
}

fn read_json(path: &Path) -> (u16, &'static str, Vec<u8>) {
    match std::fs::read(path) {
        Ok(body) => (200, "application/json; charset=utf-8", body),
        Err(_) => (404, "application/json; charset=utf-8", b"null".to_vec()),
    }
}

fn write_json(path: &Path, body: &[u8]) -> (u16, &'static str, Vec<u8>) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let tmp = path.with_extension("json.tmp");
    let ok = std::fs::write(&tmp, body).is_ok() && std::fs::rename(&tmp, path).is_ok();
    if ok {
        (200, "application/json; charset=utf-8", b"{\"ok\":true}".to_vec())
    } else {
        (500, "application/json; charset=utf-8", b"{\"ok\":false}".to_vec())
    }
}

/// Resolve a web-root request path to `(content_type, body)`. `None` = 404.
fn serve_path(web_root: &Path, path: &str, ctx: &WebContext) -> Option<(&'static str, Vec<u8>)> {    let clean = path.trim_start_matches('/');
    let clean = if clean.is_empty() { "index.html" } else { clean };
    let rel = Path::new(clean);
    if rel.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return None;
    }
    let full = web_root.join(rel);
    if !full.starts_with(web_root) {
        return None;
    }
    let ct = content_type(&full);
    let body = std::fs::read(&full).ok()?;
    // Inject the token / WS port into HTML so the page authenticates itself.
    let body = if ct.starts_with("text/html") {
        let text = String::from_utf8_lossy(&body);
        inject_html(&text, ctx).into_bytes()
    } else {
        body
    };
    Some((ct, body))
}

/// Serve a theme file from the styles root (`/styles/<file>`).
fn serve_styles(styles_root: &Path, path: &str) -> Option<(&'static str, Vec<u8>)> {
    let name = path.trim_start_matches("/styles/");
    let rel = Path::new(name);
    if name.is_empty() || rel.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return None;
    }
    let full = styles_root.join(rel);
    if !full.starts_with(styles_root) {
        return None;
    }
    let body = std::fs::read(&full).ok()?;
    Some((content_type(&full), body))
}

/// List the `.css` theme files in the styles root as a JSON array of names.
fn list_themes(styles_root: &Path) -> Vec<u8> {
    let mut names: Vec<String> = std::fs::read_dir(styles_root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            if name.ends_with(".css") {
                Some(name)
            } else {
                None
            }
        })
        .collect();
    names.sort();
    serde_json::to_vec(&names).unwrap_or_else(|_| b"[]".to_vec())
}

/// Replace the `__CK_TOKEN__` / `__CK_WS_PORT__` / `__CK_THEME__` markers in the
/// served HTML.
fn inject_html(text: &str, ctx: &WebContext) -> String {
    let theme = ctx.theme.lock().map(|t| t.clone()).unwrap_or_default();
    text.replace("__CK_TOKEN__", &ctx.token)
        .replace("__CK_WS_PORT__", &ctx.ws_port.to_string())
        .replace("__CK_THEME__", &theme)
        .replace("__CK_DEV__", if ctx.dev { "1" } else { "0" })
}

/// Parse a `PUT /theme` body: `{"theme":"x.css"}` (preferred) or a raw string.
fn parse_theme_body(body: &[u8]) -> String {
    if let Ok(v) = serde_json::from_slice::<serde_json::Value>(body) {
        if let Some(t) = v.get("theme").and_then(|x| x.as_str()) {
            return t.trim().to_string();
        }
    }
    String::from_utf8_lossy(body).trim().to_string()
}

/// Merge the chosen theme into `config_path` (preserving every other key).
fn persist_theme(config_path: &Path, theme: &str) {
    let mut root: serde_json::Value = std::fs::read_to_string(config_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    if let Some(obj) = root.as_object_mut() {
        obj.insert("theme".to_string(), serde_json::json!(theme));
        if let Ok(pretty) = serde_json::to_string_pretty(&root) {
            let _ = std::fs::write(config_path, pretty);
        }
    }
}

fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" => "application/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "png" => "image/png",
        "gif" => "image/gif",
        "ico" => "image/x-icon",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx() -> WebContext {
        WebContext {
            token: "tok-123".to_string(),
            ws_port: 9737,
            layout_path: PathBuf::from("/tmp/nonexistent-layout.json"),
            hotkey_path: PathBuf::from("/tmp/nonexistent-hotkey.json"),
            styles_root: PathBuf::from("/tmp/nonexistent-styles"),
            theme: Arc::new(Mutex::new(String::new())),
            config_path: PathBuf::from("/tmp/nonexistent-config.json"),
            chart_path: PathBuf::from("/tmp/nonexistent-rank-chart.json"),
            dev: false,
        }
    }

    #[test]
    fn path_traversal_is_rejected() {
        assert!(serve_path(Path::new("/tmp/web"), "/../etc/passwd", &ctx()).is_none());
        assert!(serve_path(Path::new("/tmp/web"), "/../../etc/passwd", &ctx()).is_none());
    }

    #[test]
    fn content_types_are_mapped() {
        assert_eq!(content_type(Path::new("a.html")), "text/html; charset=utf-8");
        assert_eq!(content_type(Path::new("a.js")), "application/javascript; charset=utf-8");
        assert_eq!(content_type(Path::new("a.unknown")), "application/octet-stream");
    }

    #[test]
    fn html_injection_replaces_markers() {
        let html = "<script>window.CK_INJECTED={token:'__CK_TOKEN__',ws_port:__CK_WS_PORT__}</script>";
        let out = inject_html(html, &ctx());
        assert!(out.contains("'tok-123'"));
        assert!(out.contains("ws_port:9737"));
    }

    #[test]
    fn html_injection_replaces_theme_marker() {
        let c = ctx();
        *c.theme.lock().unwrap() = "midnight.css".to_string();
        let out = inject_html("theme:\"__CK_THEME__\"", &c);
        assert!(out.contains("theme:\"midnight.css\""));
        assert!(!out.contains("__CK_THEME__"));
    }

    #[test]
    fn parse_theme_body_accepts_json_and_raw() {
        assert_eq!(parse_theme_body(br#"{"theme":"light.css"}"#), "light.css");
        assert_eq!(parse_theme_body(b"  midnight.css  "), "midnight.css");
        assert_eq!(parse_theme_body(br#"{"theme":""}"#), "");
    }

    #[test]
    fn persist_theme_merges_into_config() {
        let dir = std::env::temp_dir().join(format!("wcfg-persist-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("web_control_config.json");
        std::fs::write(&path, r#"{ "ws_port": 9737, "token": "keep" }"#).unwrap();
        persist_theme(&path, "kawaii-pink.css");
        let v: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v["theme"], "kawaii-pink.css");
        assert_eq!(v["token"], "keep", "other keys preserved");
        assert_eq!(v["ws_port"], 9737);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn find_subslice_locates_terminator() {
        assert_eq!(find_subslice(b"a\r\n\r\nb", b"\r\n\r\n"), Some(1));
        assert_eq!(find_subslice(b"nope", b"\r\n\r\n"), None);
    }

    #[test]
    fn list_themes_returns_sorted_css_files() {
        let dir = std::env::temp_dir().join(format!("wcfg-themes-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("b.css"), "x").unwrap();
        std::fs::write(dir.join("a.css"), "x").unwrap();
        std::fs::write(dir.join("note.txt"), "x").unwrap();
        let body = list_themes(&dir);
        let names: Vec<String> = serde_json::from_slice(&body).unwrap();
        assert_eq!(names, vec!["a.css".to_string(), "b.css".to_string()]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn serve_styles_blocks_traversal_and_serves_css() {
        let dir = std::env::temp_dir().join(format!("wcfg-styles-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("lycan.css"), ":root{}").unwrap();
        assert!(serve_styles(&dir, "/styles/lycan.css").is_some());
        assert!(serve_styles(&dir, "/styles/../../etc/passwd").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn serves_real_style_file_over_http() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let base = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let ctx = WebContext {
            token: String::new(),
            ws_port: 9737,
            layout_path: base.join("nope-layout.json"),
            hotkey_path: base.join("nope-hotkey.json"),
            styles_root: base.join("styles"),
            theme: Arc::new(Mutex::new(String::new())),
            config_path: base.join("nope-config.json"),
            chart_path: base.join("nope-rank-chart.json"),
            dev: false,
        };
        let web_root = base.join("web");
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let _ = handle_http(stream, &web_root, &ctx).await;
        });
        let mut client = tokio::net::TcpStream::connect(addr).await.unwrap();
        client
            .write_all(b"GET /styles/lycan.css HTTP/1.1\r\nHost: x\r\n\r\n")
            .await
            .unwrap();
        let mut buf = Vec::new();
        let _ = client.read_to_end(&mut buf).await;
        let text = String::from_utf8_lossy(&buf).to_string();
        assert!(
            text.contains("HTTP/1.1 200"),
            "expected 200, got: {}",
            &text[..text.len().min(200)]
        );
        assert!(text.contains("--color-bg"), "expected css body");
        let _ = srv.await;
    }
    #[test]
    fn chart_resolver_prefers_existing_data_dir_copy() {
        let dir = std::env::temp_dir().join(format!("wcfg-chart-{}", uuid::Uuid::now_v7()));
        let data = dir.join("data");
        std::fs::create_dir_all(&data).unwrap();
        let chart = data.join("rank_chart.json");
        std::fs::write(&chart, "{}").unwrap();
        // Without the env override an existing data-dir copy wins over the walk.
        if std::env::var_os("COCKATIEL_RANK_CHART").is_none() {
            assert_eq!(resolve_rank_chart(&data), chart);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn chart_resolver_walks_up_from_cwd() {
        let dir = std::env::temp_dir().join(format!("wcfg-chart-walk-{}", uuid::Uuid::now_v7()));
        let nested = dir.join("a").join("b");
        std::fs::create_dir_all(&nested).unwrap();
        let chart = dir.join("rank_chart.json");
        std::fs::write(&chart, "{}").unwrap();
        assert_eq!(find_chart_upwards(&nested), Some(chart.clone()));
        std::fs::remove_file(&chart).unwrap();
        assert_eq!(find_chart_upwards(&nested), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn serves_rank_chart_json_over_http() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let dir = std::env::temp_dir().join(format!("wcfg-chart-http-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let chart = dir.join("rank_chart.json");
        std::fs::write(&chart, r##"{"tiers":[{"name":"gold","min":0.5,"color":"#ffd700"}]}"##)
            .unwrap();
        let base = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let ctx = WebContext {
            token: String::new(),
            ws_port: 9737,
            layout_path: base.join("nope-layout.json"),
            hotkey_path: base.join("nope-hotkey.json"),
            styles_root: base.join("styles"),
            theme: Arc::new(Mutex::new(String::new())),
            config_path: base.join("nope-config.json"),
            chart_path: chart,
            dev: false,
        };
        let web_root = base.join("web");
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let _ = handle_http(stream, &web_root, &ctx).await;
        });
        let mut client = tokio::net::TcpStream::connect(addr).await.unwrap();
        client
            .write_all(b"GET /rank_chart.json HTTP/1.1\r\nHost: x\r\n\r\n")
            .await
            .unwrap();
        let mut buf = Vec::new();
        let _ = client.read_to_end(&mut buf).await;
        let text = String::from_utf8_lossy(&buf).to_string();
        assert!(text.contains("HTTP/1.1 200"), "expected 200, got: {}", &text[..text.len().min(200)]);
        assert!(text.contains("application/json"));
        assert!(text.contains("#ffd700"));
        let _ = srv.await;
        let _ = std::fs::remove_dir_all(&dir);
    }

}
