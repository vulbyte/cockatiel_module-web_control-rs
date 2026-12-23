// WebSocket connection to the bridge. Authenticates with the shared token,
// replays/merges frames into the store, and reconnects with backoff.

window.CK = window.CK || {};

CK.TOKEN_KEY = "cockatiel.bridge.token";
CK.WS_PORT = (window.CK_INJECTED && window.CK_INJECTED.ws_port) || 9737;

CK.ws = null;
CK._wsBackoff = 1;
CK._wsReconnectTimer = null;
CK._intendedClose = false;

// Focus / visibility tracking for the "last contact" column. We never stop
// receiving tick frames; the modules view only decides whether to paint the
// live elapsed value or `…` (when refresh_while_unfocused is off and the
// document is not focused).
CK._focused = function () {
  if (typeof document === "undefined") return true;
  if (document.visibilityState === "hidden") return false;
  return typeof document.hasFocus === "function" ? document.hasFocus() : true;
};
CK.updateFocus = function () {
  var f = CK._focused();
  if (f === CK.state.documentFocused) return;
  CK.state.documentFocused = f;
  CK.emit("modules");
};
if (typeof window !== "undefined" && window.addEventListener) {
  window.addEventListener("focus", CK.updateFocus);
  window.addEventListener("blur", CK.updateFocus);
}
if (typeof document !== "undefined" && document.addEventListener) {
  document.addEventListener("visibilitychange", CK.updateFocus);
}

// Strip surrounding quotes (single or double) and whitespace. Users often paste
// the token straight out of the JSON config, quotes and all.
CK.normalizeToken = function (t) {
  if (t == null) return "";
  var s = String(t).trim();
  if (s.length >= 2 && ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'"))) {
    s = s.slice(1, -1);
  }
  return s.trim();
};

CK.getToken = function () {
  return localStorage.getItem(CK.TOKEN_KEY) || "";
};

CK.setToken = function (t) {
  localStorage.setItem(CK.TOKEN_KEY, CK.normalizeToken(t));
};

CK.send = function (obj) {
  if (CK.ws && CK.ws.readyState === WebSocket.OPEN) {
    CK.ws.send(JSON.stringify(obj));
    return true;
  }
  return false;
};

// Set the set of open views so the bridge polls their heavy queries.
CK.declareViews = function (views) {
  CK.send({ type: "set_views", views: views });
};

// Send a one-shot query (module start/stop, audit approve, etc.).
CK.query = function (queryId, payload) {
  return CK.send({ type: "query", query_id: queryId, sql: payload ? JSON.stringify(payload) : "SELECT 1" });
};

CK.answerPrompt = function (id, accepted, reason, values) {
  var frame = { type: "prompt_response", prompt_id_uuid7: id, accepted: accepted, reason: reason || "" };
  if (values) frame.values = values;
  CK.send(frame);
};

CK.connect = function (token) {
  token = CK.normalizeToken(token);
  CK.setToken(token);

  // Single-flight: cancel any queued reconnect and retire the current socket
  // so a superseded socket can never schedule its own reconnect.
  if (CK._wsReconnectTimer) {
    clearTimeout(CK._wsReconnectTimer);
    CK._wsReconnectTimer = null;
  }
  if (CK.ws) {
    var old = CK.ws;
    old.onopen = old.onmessage = old.onclose = old.onerror = null;
    try { old.close(); } catch (e) {}
    CK.ws = null;
  }
  CK._intendedClose = false;

  var host = location.hostname || "127.0.0.1";
  var url = "ws://" + host + ":" + CK.WS_PORT;
  var ws;
  try {
    ws = new WebSocket(url);
  } catch (e) {
    CK.onWsError("could not open " + url);
    return;
  }
  CK.ws = ws;

  ws.onopen = function () {
    ws.send(JSON.stringify({ type: "auth", token: token }));
  };

  ws.onmessage = function (ev) {
    var frame;
    try { frame = JSON.parse(ev.data); } catch (e) { return; }
    // A frame proves the link is healthy; reset backoff here rather than on
    // open so a server that accepts then immediately drops still backs off.
    CK._wsBackoff = 1;
    CK.handleFrame(frame);
  };

  ws.onclose = function () {
    if (CK.ws !== ws) return; // superseded by a newer connect
    CK.ws = null;
    CK.setConnected(false, "disconnected");
    if (CK._intendedClose) return;
    var delay = CK._wsBackoff * 1000 + Math.floor(Math.random() * 250);
    CK._wsBackoff = Math.min(CK._wsBackoff * 2, 30);
    CK._wsReconnectTimer = setTimeout(function () {
      CK._wsReconnectTimer = null;
      CK.reconnect();
    }, delay);
  };

  ws.onerror = function () {
    // onclose will follow and drive the reconnect.
  };
};

CK.reconnect = function () {
  if (CK._intendedClose) return;
  var injected = window.CK_INJECTED && CK.normalizeToken(window.CK_INJECTED.token);
  CK.connect(CK.getToken() || injected || "");
};

CK.handleFrame = function (frame) {
  switch (frame.type) {
    case "hello":
      // New connection: drop any prior buffers; the bridge replays the log
      // backlog + active prompts right after this frame.
      CK.logs = [];
      CK.prompts = [];
      CK.emit("logs");
      CK.emit("prompts");
      // Bridge UI preference: keep updating the contact column while unfocused.
      if (typeof frame.refresh_while_unfocused === "boolean") {
        CK.state.refreshWhileUnfocused = frame.refresh_while_unfocused;
        CK.emit("modules");
      }
      // Re-declare view interest so a reconnect resumes heavy polling.
      if (CK.syncViews) CK.syncViews();
      break;
    case "tick":
      // 1s engine heartbeat: advance the clock and refresh each module's last
      // contact. Rendering may suppress the elapsed value while unfocused, but
      // the underlying state is always kept current.
      if (typeof frame.now_ms === "number") CK.state.lastTickMs = frame.now_ms;
      if (Array.isArray(frame.modules)) {
        var byName = {};
        CK.state.moduleEntries.forEach(function (m) { byName[m.name] = m; });
        frame.modules.forEach(function (x) {
          if (!x) return;
          var name = x.module || x.module_name;
          var entry = byName[name];
          if (entry && typeof x.last_seen_ms === "number") entry.lastSeen = x.last_seen_ms;
        });
      }
      CK.emit("modules");
      break;
    case "status":
      CK.setConnected(frame.connected, frame.engine_status || "disconnected");
      break;
    case "query_result":
      var key = CK.merge(frame.query_id, frame.success, frame.error, frame.blob);
      if (Array.isArray(key)) key.forEach(function (k) { CK.emit(k); });
      else if (key) CK.emit(key);
      break;
    case "log":
      CK.pushLog(frame.source || "engine", frame.message || "", frame.event_type || 1);
      break;
    case "prompt":
      CK.pushPrompt(frame);
      break;
    case "prompt_remove":
      CK.removePrompt(frame.prompt_id_uuid7);
      break;
    case "auth_error":
      CK._intendedClose = true;
      CK.onWsError("bad token");
      if (CK.showTokenModal) CK.showTokenModal();
      break;
    default:
      break;
  }
};

CK.setConnected = function (connected, engineStatus) {
  CK.state.connected = connected;
  if (!connected) CK.state.pendingProfileMutations = 0;
  CK.state.engineStatus = engineStatus || (connected ? "connected" : "disconnected");
  CK.emit("status");
};

CK.onWsError = function (msg) {
  CK._wsError = msg;
  CK.emit("status");
};

// Called by main.js after the layout/hotkeys load.
CK.init = function () {
  CK.state.documentFocused = CK._focused();
  // The bridge injects the token into the served page, so the normal path
  // connects with zero operator input. On loopback the server accepts an empty
  // token too, so a raw file:// open still connects without a prompt. Only a
  // remote (token-gated) bridge answers `auth_error`, which opens the modal.
  var injected = window.CK_INJECTED && CK.normalizeToken(window.CK_INJECTED.token);
  CK.connect(injected || CK.getToken() || "");
};
