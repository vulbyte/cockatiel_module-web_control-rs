// Bootstrap: connection, shared layout, status bar (with a "layouts" button),
// view-interest sync, and the TUI's default global hotkeys.

window.CK = window.CK || {};

// Wire view name (heavy-query interest) for a mounted web view.
CK.VIEW_INTEREST = {
  users: "users",
  userManagement: "user_management",
  streamManager: "stream_manager",
  audit: "audit",
  nodes: "nodes"
};

CK.showTokenModal = function () {
  var modal = document.getElementById("token-modal");
  modal.classList.remove("hidden");
  var input = document.getElementById("token-input");
  input.value = CK.getToken();
  input.focus();
};

CK.hideTokenModal = function () {
  document.getElementById("token-modal").classList.add("hidden");
};

// ── Keymap: defaults matching the TUI's hotkeys.rs, overlaid by the shared
//    hotkey_config.json when the bridge serves it. ─────────────────────

CK.KEYMAP = {};

function normKey(s) {
  if (!s) return "";
  var parts = String(s).split("+");
  var ctrl = false, alt = false, shift = false, key = "";
  parts.forEach(function (p) {
    var l = p.toLowerCase();
    if (l === "ctrl" || l === "control") ctrl = true;
    else if (l === "alt") alt = true;
    else if (l === "shift") shift = true;
    else if (p === "BackTab") { key = "tab"; shift = true; }
    else if (l === "esc" || l === "escape") key = "escape";
    else if (l === "space") key = "space";
    else if (l === "enter" || l === "return") key = "enter";
    else if (l === "left" || l === "right" || l === "up" || l === "down") key = l;
    else {
      key = l;
      // A bare uppercase letter in the shared TUI keymap means Shift+<letter>.
      if (p.length === 1 && p === p.toUpperCase() && p !== p.toLowerCase()) shift = true;
    }
  });
  return (ctrl ? "c" : "") + (alt ? "a" : "") + (shift ? "s" : "") + ":" + key;
}

function eventKey(e) {
  var key = (e.key || "").toLowerCase();
  if (key === " ") key = "space";
  if (e.shiftKey && (key === "tab")) key = "tab";
  // Only Ctrl (never Meta/Cmd) maps to the TUI's ctrl+* bindings: on macOS
  // Cmd+C/V/W are OS copy/paste/close-tab shortcuts and must stay native.
  return (e.ctrlKey ? "c" : "") + (e.altKey ? "a" : "") + (e.shiftKey ? "s" : "") + ":" + key;
}

CK.buildKeymap = function (fileCfg) {
  // Defaults: the TUI's global + pane-management bindings.
  var map = {
    "Tab": "FocusNext",
    "BackTab": "FocusPrev",
    "q": "Quit",
    "Ctrl+v": "SplitVertical",
    "Ctrl+h": "SplitHorizontal",
    "Ctrl+w": "JoinPanes",
    "Shift+T": "WindowToggle",
    "p": "TogglePipelinePause",
    "o": "ToggleStreamLive",
    "U": "EditUserDbConfig",
    "Ctrl+Shift+T": "EditTuiConfig",
    "Shift+N": "PopOut",
    "Shift+A": "OpenModuleBrowser"
  };
  function merge(section) {
    if (!section || typeof section !== "object") return;
    Object.keys(section).forEach(function (k) { map[k] = section[k]; });
  }
  if (fileCfg) {
    merge(fileCfg.global_context);
    merge(fileCfg.nav);
    merge(fileCfg.window_management);
  }
  var out = {};
  Object.keys(map).forEach(function (k) {
    var n = normKey(k);
    // Ctrl+C is copy in a browser. The shared TUI keymap binds it to Quit;
    // ignore that one binding here so the operator can still copy text.
    if (n === "c:c" && map[k] === "Quit") return;
    if (n) out[n] = map[k];
  });
  CK.KEYMAP = out;
};

CK.loadHotkeys = function (cb) {
  fetch("/hotkey_config.json", { cache: "no-store" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (cfg) { CK.buildKeymap(cfg); if (cb) cb(); })
    .catch(function () { CK.buildKeymap(null); if (cb) cb(); });
};

CK.dispatchAction = function (action) {
  switch (action) {
    case "FocusNext": focusStep(1); return true;
    case "FocusPrev": focusStep(-1); return true;
    case "SplitVertical": CK.splitFocused("v"); return true;
    case "SplitHorizontal": CK.splitFocused("h"); return true;
    case "JoinPanes": CK.joinFocused(); return true;
    case "WindowToggle": {
      var leafNode = CK.findLeaf(CK.tree, CK.focusedId);
      var pane = document.querySelector('.pane[data-id="' + CK.focusedId + '"] .pane-label');
      if (leafNode && pane) CK.openDropdown(leafNode, pane);
      return true;
    }
    case "TogglePipelinePause": CK.query("pipeline_set_paused", { paused: !CK.state.pipelinePaused }); return true;
    case "ToggleStreamLive": CK.query("stream_set_live", { live: !CK.state.streamLive }); return true;
    case "Quit": CK.showQuitModal(); return true;
    case "EditUserDbConfig": CK.showConfigEditor("user-db", "json"); return true;
    case "EditTuiConfig": CK.showConfigEditor("tui", "json"); return true;
    default: return false;
  }
};

function focusStep(dir) {
  var leaves = CK.findAllLeaves(CK.tree);
  if (!leaves.length) return;
  var idx = 0;
  leaves.forEach(function (l, i) { if (l.id === CK.focusedId) idx = i; });
  var next = (idx + dir + leaves.length) % leaves.length;
  CK.focusedId = leaves[next].id;
  document.querySelectorAll(".pane").forEach(function (p) {
    p.classList.toggle("active", p.dataset.id === CK.focusedId);
  });
  CK.emit("status");
}

// Global key dispatcher (runs before per-view handlers).
CK.keys.bind(function (e) {
  // Modal key handlers own the keyboard while a dialog is open.
  if (document.querySelector(".modal-overlay:not(.hidden)")) return false;
  if (e.key === "Escape") {
    CK.closeDropdown();
    return true;
  }
  var action = CK.KEYMAP[eventKey(e)];
  if (action && CK.dispatchAction(action)) { e.preventDefault(); return true; }
  return false;
});

// ── Status bar ───────────────────────────────────────────────────────

// Per-view hotkey/action hints shown in the bottom hotkey bar (mirrors the
// TUI's per-window hint bar).
CK.VIEW_HOTKEYS = {
  info: "",
  logs: "1-5: filter · click tabs",
  graph: "messages/metrics toggle · [ ]: window · click a platform to toggle it",
  metrics: "click a metric · [ ]: window · source filter · refresh",
  modules: "j/k/w/s/↑↓: row · h/l/a/d/←→: column · Enter/Space: toggle profile · Shift+Space: start · Shift+X/D/S/L/C/R/G/Y/I/E/B/V/P/M/F: actions · Shift+A: new module · Shift+N: pop out",
  prompts: "y/n: answer · < >: cycle prompts · Enter: submit · Esc: deny",
  users: "/: filter · click a row",
  audit: "a: approve · x: reject · r: refresh",
  timeline: "j/k: select · r: refresh · c: cleanup · d: delete-audit trail · l: events",
  streamManager: "type fields · Enter: submit · clear: reset · drag/type thumbnail path",
  userManagement: "j/k: row · /: filter · buttons: demerit/merit/score/rename/roles/channels/link/delete",
  nodes: "host/port + connect · pick modules · Confirm · per node: approve/deny · unplace/remove · listen · refreshes every 2s"
};

CK.GLOBAL_HOTKEY_HINT = "tab: focus · ctrl+h/v: split · ctrl+w: join · shift+t: change view · shift+a: new module · shift+n: pop out · p: pause · o: stream-live · q: quit · U: user-db config · ctrl+shift+t: tui config";

function renderHotkeyBar() {
  var bar = document.getElementById("hotkey-bar");
  if (!bar) return;
  var leafNode = CK.findLeaf(CK.tree, CK.focusedId);
  var view = leafNode ? leafNode.view : "";
  var title = (leafNode && CK.VIEWS[view]) ? CK.VIEWS[view].title : "cockatiel";
  var viewHints = CK.VIEW_HOTKEYS[view] || "";
  bar.innerHTML =
    '<span class="hk-view">' + CK.escapeHtml(title) + "</span>" +
    '<span class="hk-global">' + CK.escapeHtml(CK.GLOBAL_HOTKEY_HINT) + (viewHints ? " &middot; " + CK.escapeHtml(viewHints) : "") + "</span>";
}

function renderStatusBar() {
  var s = CK.state;
  var bar = document.getElementById("status-bar");
  var leafNode = CK.findLeaf(CK.tree, CK.focusedId);
  var title = (leafNode && CK.VIEWS[leafNode.view]) ? CK.VIEWS[leafNode.view].title : "cockatiel";

  var html = '<button id="layouts-btn" class="status-btn" title="change layout">layouts</button>';
  html += '<button id="theme-btn" class="status-btn" title="change theme">change theme</button>';
  html += '<button id="dbs-btn" class="status-btn" title="databases">dbs</button>';
  html += '<button id="quit-btn" class="status-btn" title="quit">quit</button>';
  html += '<span class="status-window" style="background:var(--cyan)"> ' + CK.escapeHtml(title) + " </span>";
  html += '<span class="status-conn ' + (s.connected ? "on" : "off") + '">' + (s.connected ? "connected" : "disconnected") + "</span>";
  if (s.connected && !s.modulesEverReady) {
    html += '<span class="muted"> loading modules ' + s.modulesLive + "/" + s.modulesConfigured + "</span>";
  }
  if (CK._wsError) html += '<span class="error">' + CK.escapeHtml(CK._wsError) + "</span>";
  bar.innerHTML = html;

  var btn = document.getElementById("layouts-btn");
  if (btn) btn.addEventListener("click", function (e) { e.stopPropagation(); CK.openLayoutMenu(btn); });
  var qbtn = document.getElementById("quit-btn");
  if (qbtn) qbtn.addEventListener("click", function (e) { e.stopPropagation(); CK.showQuitModal(); });
  var tbtn = document.getElementById("theme-btn");
  if (tbtn) tbtn.addEventListener("click", function (e) { e.stopPropagation(); CK.showThemePicker({ firstRun: false }); });
  var dbtn = document.getElementById("dbs-btn");
  if (dbtn) dbtn.addEventListener("click", function (e) { e.stopPropagation(); CK.showDbManager(); });

  renderHotkeyBar();
}

CK.syncViews = function () {
  var views = [];
  var any = {};
  CK.findAllLeaves(CK.tree).forEach(function (l) {
    var w = CK.VIEW_INTEREST[l.view];
    if (w && !any[w]) { any[w] = true; views.push(w); }
  });
  CK.declareViews(views);
};

CK.on("status", renderStatusBar);

// ── Quit: ask whether to shut down the engine as well ────────────────
CK.showQuitModal = function () {
  CK.closeDropdown();
  var existing = document.getElementById("quit-modal");
  if (existing) existing.remove();
  var ov = document.createElement("div");
  ov.className = "modal-overlay";
  ov.id = "quit-modal";
  ov.innerHTML =
    '<div class="modal-box">' +
    "<h2>quit</h2>" +
    "<p>Shut down the engine as well?</p>" +
    '<div class="modal-row">' +
    '<button class="btn" data-q="y">yes — stop the engine</button>' +
    '<button class="btn" data-q="n">no — leave it running</button>' +
    "</div>" +
    '<span class="hint">y / n / Esc</span>' +
    "</div>";
  document.getElementById("overlay-root").appendChild(ov);
  ov.querySelector('[data-q="y"]').addEventListener("click", function () { CK.doQuit(true); });
  ov.querySelector('[data-q="n"]').addEventListener("click", function () { CK.doQuit(false); });
};

CK.doQuit = function (shutdown) {
  if (shutdown) CK.query("engine_shutdown", {});
  CK._intendedClose = true;
  try { if (CK.ws) CK.ws.close(); } catch (e) {}
  var ov = document.getElementById("quit-modal");
  if (ov) {
    ov.innerHTML =
      '<div class="modal-box">' +
      "<h2>" + (shutdown ? "engine shutdown requested" : "disconnected") + "</h2>" +
      "<p>You can close this tab now.</p>" +
      '<div class="modal-row"><button class="btn" id="quit-dismiss">close</button></div>' +
      "</div>";
    var d = document.getElementById("quit-dismiss");
    if (d) d.addEventListener("click", function () { ov.remove(); });
  }
  try { window.close(); } catch (e) {}
};

// Block tab-close and let the browser ask, unless we're quitting via the modal.
window.addEventListener("beforeunload", function (e) {
  if (CK._intendedClose) return;
  e.preventDefault();
  e.returnValue = "";
  return "";
});

// Handle y/n/Esc while the quit modal is open (the global dispatcher runs
// before per-view keys, but the modal buttons may hold focus).
CK.keys.bind(function (e) {
  var ov = document.getElementById("quit-modal");
  if (!ov) return false;
  // Only intercept while the decision buttons are still present.
  if (!ov.querySelector('[data-q="y"]')) return false;
  if (e.key === "y" || e.key === "Y") { CK.doQuit(true); return true; }
  if (e.key === "n" || e.key === "N") { CK.doQuit(false); return true; }
  if (e.key === "Escape") { ov.remove(); return true; }
  return false;
});


// ── Token modal wiring ───────────────────────────────────────────────
document.getElementById("token-connect").addEventListener("click", function () {
  var token = document.getElementById("token-input").value.trim();
  if (!token) return;
  CK.hideTokenModal();
  CK._intendedClose = false;
  CK.connect(token);
});
document.getElementById("token-input").addEventListener("keydown", function (e) {
  if (e.key === "Enter") document.getElementById("token-connect").click();
});

// ── Boot ─────────────────────────────────────────────────────────────
function finishBoot() {
  CK.renderLayout();
  CK.syncViews();
  var orig = CK.renderLayout;
  CK.renderLayout = function () { orig(); CK.syncViews(); };
  CK.init();
}

function boot() {
  // Theme first (may show the one-time picker), then everything else. Guarded
  // so a theme problem can never stop the UI from rendering.
  try {
    if (CK.initTheme) CK.initTheme();
  } catch (e) {
    if (window.console && console.warn) console.warn("[theme] init failed:", e);
  }
  // Chart-driven colors (tiers/roles/status/platforms/etc). Load once at boot,
  // then poll so edits to rank_chart.json reach an open UI without a reload.
  CK.on("chart", function () { CK.refreshAll(); });
  CK.loadRankChart();
  setInterval(function () { CK.loadRankChart(); }, 5000);

  var params = new URLSearchParams(location.search);
  var popout = params.get("view");
  CK.loadHotkeys(function () {
    if (popout && CK.VIEWS[popout]) {
      CK.tree = { type: "leaf", id: "pane-popout", view: popout };
      finishBoot();
    } else {
      CK.fetchLayout(function (t) { CK.tree = t; finishBoot(); });
    }
  });
}

boot();
