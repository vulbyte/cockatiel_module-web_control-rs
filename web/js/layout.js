// BSP layout engine: a mutable tree of splits/leaves rendered as nested flex
// containers. Sizing uses flex-grow (never px), so splits are correct on first
// render and a drag only ever touches its own cell. Dividers are clamped to a
// 3rem minimum per side. The layout is persisted to the TUI's shared
// `layout.json` (via the bridge) so both UIs use the same file, with a
// localStorage fallback.

window.CK = window.CK || {};

CK.VIEWS = {};
CK.VIEW_ORDER = [];

CK.registerView = function (name, title, render) {
  CK.VIEWS[name] = { title: title, render: render };
  if (CK.VIEW_ORDER.indexOf(name) < 0) CK.VIEW_ORDER.push(name);
};

CK.viewNames = function () { return CK.VIEW_ORDER; };

// Web view name -> TUI ViewType name (for the shared layout.json) and back.
CK.WEB_TO_TUI_VIEW = {
  info: "cockatiel_info", logs: "logs", modules: "module_manager",
  graph: "engine_graph", metrics: "engine_graph", prompts: "prompts",
  users: "top_users", userManagement: "user_management",
  streamManager: "stream_manager", audit: "audit", timeline: "timeline"
};
CK.TUI_TO_WEB_VIEW = {};
Object.keys(CK.WEB_TO_TUI_VIEW).forEach(function (k) {
  // First mapping wins: several web views may share one TUI view (e.g. metrics
  // and graph both persist as engine_graph), so reverse-map to the primary one.
  if (!(CK.WEB_TO_TUI_VIEW[k] in CK.TUI_TO_WEB_VIEW)) CK.TUI_TO_WEB_VIEW[CK.WEB_TO_TUI_VIEW[k]] = k;
});

var idSeq = 0;
function leafId() { return "p-" + Date.now().toString(36) + "-" + (idSeq++); }
function leaf(view) { return { type: "leaf", id: leafId(), view: view }; }
function split(axis, ratio, a, b) { return { type: "split", axis: axis, ratio: ratio, a: a, b: b }; }

// Default 5-pane arrangement mirroring the TUI's first launch.
function defaultTree() {
  var leftCol = split("v", 0.5, leaf("info"), leaf("logs"));
  var bottom = split("h", 0.6, leaf("graph"), leaf("prompts"));
  var rightCol = split("v", 0.6, leaf("modules"), bottom);
  return split("h", 0.35, leftCol, rightCol);
}

// Preset whole-window layouts (the "layouts" button, shared with the TUI).
CK.LAYOUT_PRESETS = [
  { name: "default (5-pane)", build: defaultTree },
  { name: "focus (1-pane)", build: function () { return leaf("logs"); } },
  { name: "two columns", build: function () {
      return split("h", 0.5, split("v", 0.5, leaf("logs"), leaf("prompts")), leaf("modules"));
    } },
  { name: "triptych", build: function () {
      return split("h", 0.25, leaf("modules"), split("h", 0.5, leaf("graph"), leaf("logs")));
    } },
  { name: "chat + control", build: function () {
      return split("h", 0.65, leaf("graph"), split("v", 0.5, leaf("modules"), leaf("prompts")));
    } }
];

CK.tree = null;
CK.focusedId = null;
CK.LAYOUT_KEY = "cockatiel.bridge.layout";

CK.findAllLeaves = function (node, out) {
  out = out || [];
  if (!node) return out;
  if (node.type === "leaf") out.push(node);
  else { CK.findAllLeaves(node.a, out); CK.findAllLeaves(node.b, out); }
  return out;
};

CK.findLeaf = function (node, id) {
  if (!node) return null;
  if (node.type === "leaf") return node.id === id ? node : null;
  return CK.findLeaf(node.a, id) || CK.findLeaf(node.b, id);
};

CK.findLeafParent = function (node, id) {
  if (!node || node.type === "leaf") return null;
  if ((node.a.type === "leaf" && node.a.id === id) || (node.b.type === "leaf" && node.b.id === id)) return node;
  return CK.findLeafParent(node.a, id) || CK.findLeafParent(node.b, id);
};

CK.replaceNode = function (node, target, replacement) {
  if (node === target) return replacement;
  if (node.type === "split") {
    node.a = CK.replaceNode(node.a, target, replacement);
    node.b = CK.replaceNode(node.b, target, replacement);
  }
  return node;
};

// ── Shared-file persistence (TUI layout.json format) ──────────────────

CK.webToTui = function (node) {
  if (node.type === "leaf") {
    return { Leaf: { id: node.id, view: CK.WEB_TO_TUI_VIEW[node.view] || node.view } };
  }
  return {
    Split: {
      axis: node.axis,
      ratio: node.ratio,
      a: CK.webToTui(node.a),
      b: CK.webToTui(node.b)
    }
  };
};

CK.tuiToWeb = function (snap) {
  if (!snap) return null;
  if (snap.Leaf) {
    return { type: "leaf", id: snap.Leaf.id || leafId(), view: CK.TUI_TO_WEB_VIEW[snap.Leaf.view] || "logs" };
  }
  if (snap.Split) {
    var a = CK.tuiToWeb(snap.Split.a);
    var b = CK.tuiToWeb(snap.Split.b);
    if (!a || !b) return null;
    var ratio = (typeof snap.Split.ratio === "number") ? snap.Split.ratio : 0.5;
    if (!isFinite(ratio)) ratio = 0.5;
    ratio = Math.max(0.05, Math.min(0.95, ratio));
    return { type: "split", axis: snap.Split.axis === "v" ? "v" : "h", ratio: ratio, a: a, b: b };
  }
  return null;
};

CK.localLayout = function () {
  try {
    var raw = localStorage.getItem(CK.LAYOUT_KEY);
    if (raw) {
      var t = JSON.parse(raw);
      if (t && (t.type === "leaf" || t.type === "split")) return t;
    }
  } catch (e) {}
  return defaultTree();
};

// Load the shared layout: prefer the TUI's layout.json (via the bridge), then
// localStorage, then the default. Async; calls `cb(tree)`.
CK.fetchLayout = function (cb) {
  var done = false;
  function finish(t) { if (!done) { done = true; cb(t); } }
  var timer = setTimeout(function () { finish(CK.localLayout()); }, 1500);
  fetch("/layout.json", { cache: "no-store" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (snap) {
      clearTimeout(timer);
      var t = CK.tuiToWeb(snap);
      finish(t || CK.localLayout());
    })
    .catch(function () { clearTimeout(timer); finish(CK.localLayout()); });
};

CK._saveTimer = null;
CK.scheduleSave = function () {
  if (CK._saveTimer) clearTimeout(CK._saveTimer);
  CK._saveTimer = setTimeout(CK.saveLayoutNow, 300);
};

CK.saveLayoutNow = function () {
  if (!CK.tree) return;
  try { localStorage.setItem(CK.LAYOUT_KEY, JSON.stringify(CK.tree)); } catch (e) {}
  try {
    fetch("/layout.json", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(CK.webToTui(CK.tree))
    }).catch(function () {});
  } catch (e) {}
};

// ── Rendering ────────────────────────────────────────────────────────

CK.renderLayout = function () {
  var root = document.getElementById("panes");
  root.innerHTML = "";
  if (!CK.tree) CK.tree = CK.localLayout();
  root.appendChild(CK.renderNode(CK.tree));
  if (!CK.focusedId || !CK.findLeaf(CK.tree, CK.focusedId)) {
    var leaves = CK.findAllLeaves(CK.tree);
    if (leaves.length) CK.focusedId = leaves[0].id;
  }
  CK.scheduleSave();
  CK.emit("status");
  // Re-clamp against the freshly laid-out sizes (enforces the 3rem minimum).
  requestAnimationFrame(CK.reclampAll);
};

// Walk the tree + DOM in lockstep and clamp every split ratio to the current
// size, so a resize (or a too-small pane) can never collapse a side below 3rem.
CK.reclampAll = function () {
  var rootEl = document.getElementById("panes").firstChild;
  if (!rootEl) return;
  (function walk(node, el) {
    if (!node || node.type !== "split" || !el || el.children.length < 3) return;
    node.ratio = CK.clampRatio(node, el, node.ratio);
    CK.applyRatio(el, node);
    walk(node.a, el.children[0]);
    walk(node.b, el.children[2]);
  })(CK.tree, rootEl);
};

var _resizeTimer = null;
window.addEventListener("resize", function () {
  if (_resizeTimer) clearTimeout(_resizeTimer);
  _resizeTimer = setTimeout(CK.reclampAll, 120);
});

CK.renderNode = function (node) {
  if (node.type === "leaf") return CK.renderLeaf(node);
  var wrap = document.createElement("div");
  wrap.className = "split-" + node.axis;
  var a = CK.renderNode(node.a);
  var b = CK.renderNode(node.b);
  var div = document.createElement("div");
  div.className = "divider " + node.axis;
  // Size via flex-grow so the split is correct on the very first paint.
  a.style.flex = node.ratio + " 1 0px";
  b.style.flex = (1 - node.ratio) + " 1 0px";
  CK.attachDivider(div, node, wrap);
  wrap.appendChild(a);
  wrap.appendChild(div);
  wrap.appendChild(b);
  return wrap;
};

CK.renderLeaf = function (node) {
  var view = CK.VIEWS[node.view];
  var pane = document.createElement("div");
  pane.className = "pane" + (node.id === CK.focusedId ? " active" : "");
  pane.dataset.id = node.id;

  var header = document.createElement("div");
  header.className = "pane-header";

  var label = document.createElement("span");
  label.className = "pane-label";
  label.textContent = (view ? view.title : node.view);
  label.title = "change view";
  label.addEventListener("click", function (e) { e.stopPropagation(); CK.openDropdown(node, label); });
  header.appendChild(label);

  var buttons = document.createElement("span");
  buttons.className = "pane-buttons";
  var mk = function (t, title, fn) {
    var s = document.createElement("span");
    s.textContent = t;
    s.title = title;
    s.addEventListener("mousedown", function (e) { e.stopPropagation(); });
    s.addEventListener("click", function (e) { e.stopPropagation(); e.preventDefault(); fn(); });
    buttons.appendChild(s);
  };
  mk("[W]", "pop out", function () { CK.popOut(node.view); });
  mk("[h]", "split horizontally", function () { CK.focusedId = node.id; CK.splitFocused("h"); });
  mk("[v]", "split vertically", function () { CK.focusedId = node.id; CK.splitFocused("v"); });
  mk("[x]", "close into sibling", function () { CK.focusedId = node.id; CK.joinFocused(); });
  header.appendChild(buttons);

  pane.appendChild(header);

  var body = document.createElement("div");
  body.className = "pane-body";
  pane.appendChild(body);

  pane.addEventListener("mousedown", function () {
    CK.focusedId = node.id;
    document.querySelectorAll(".pane").forEach(function (p) {
      p.classList.toggle("active", p.dataset.id === node.id);
    });
    CK.emit("status");
  });

  if (view) view.render(body);
  else body.textContent = node.view + " (unregistered)";

  return pane;
};

CK.refreshView = function (name) {
  document.querySelectorAll(".pane").forEach(function (pane) {
    var id = pane.dataset.id;
    var leafNode = CK.findLeaf(CK.tree, id);
    if (leafNode && leafNode.view === name && CK.VIEWS[name]) {
      var body = pane.querySelector(".pane-body");
      if (body) CK.VIEWS[name].render(body);
    }
  });
};

CK.refreshAll = function () { CK.viewNames().forEach(function (n) { CK.refreshView(n); }); };

CK.isViewFocused = function (name) {
  var leafNode = CK.findLeaf(CK.tree, CK.focusedId);
  return !!(leafNode && leafNode.view === name);
};

// ── Dragging (single set of document listeners; confined to one split) ──

CK.remPx = function () {
  var v = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return isFinite(v) && v > 0 ? v : 16;
};

CK._drag = null;

CK.attachDivider = function (div, node, wrap) {
  div.addEventListener("mousedown", function (e) {
    e.preventDefault();
    e.stopPropagation();
    CK._drag = { node: node, wrap: wrap, axis: node.axis };
    div.classList.add("dragging");
  });
};

CK.clampRatio = function (node, wrap, raw) {
  if (!isFinite(raw)) raw = 0.5;
  var total = node.axis === "h" ? wrap.clientWidth : wrap.clientHeight;
  var minPx = 3 * CK.remPx();
  if (total <= 0) return Math.max(0.05, Math.min(0.95, raw));
  var minRatio = (minPx + 1) / total;
  if (minRatio * 2 >= 1) return 0.5; // too small to honour both minimums
  return Math.max(minRatio, Math.min(1 - minRatio, raw));
};

CK.applyRatio = function (wrap, node) {
  var kids = wrap.children;
  if (kids.length < 3) return;
  var a = kids[0], b = kids[2];
  a.style.flex = node.ratio + " 1 0px";
  b.style.flex = (1 - node.ratio) + " 1 0px";
};

// One document-level handler each, installed once.
document.addEventListener("mousemove", function (e) {
  var d = CK._drag;
  if (!d) return;
  var rect = d.wrap.getBoundingClientRect();
  var raw;
  if (d.axis === "h") {
    raw = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
  } else {
    raw = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
  }
  d.node.ratio = CK.clampRatio(d.node, d.wrap, raw);
  CK.applyRatio(d.wrap, d.node);
  e.preventDefault();
});

document.addEventListener("mouseup", function () {
  if (!CK._drag) return;
  CK._drag = null;
  document.querySelectorAll(".divider.dragging").forEach(function (el) { el.classList.remove("dragging"); });
  CK.scheduleSave();
});

// ── Structural ops ───────────────────────────────────────────────────

CK.splitFocused = function (axis) {
  var old = CK.findLeaf(CK.tree, CK.focusedId);
  if (!old) return;
  // A single-pane root becomes a split of the same view + a fresh pane.
  var keep = leaf(old.view);
  var fresh = leaf("logs");
  var sp = split(axis, 0.5, keep, fresh);
  if (CK.tree === old) {
    CK.tree = sp;
  } else {
    CK.tree = CK.replaceNode(CK.tree, old, sp);
  }
  CK.focusedId = keep.id;
  CK.renderLayout();
};

CK.joinFocused = function () {
  var parent = CK.findLeafParent(CK.tree, CK.focusedId);
  if (!parent) return; // only pane; nothing to join
  var sibling = (parent.a.type === "leaf" && parent.a.id === CK.focusedId) ? parent.b : parent.a;
  CK.tree = (CK.tree === parent) ? sibling : CK.replaceNode(CK.tree, parent, sibling);
  var leaves = CK.findAllLeaves(sibling);
  CK.focusedId = leaves.length ? leaves[0].id : null;
  CK.renderLayout();
};

CK.applyPreset = function (index) {
  var p = CK.LAYOUT_PRESETS[index];
  if (!p) return;
  CK.tree = p.build();
  CK.focusedId = null;
  CK.closeDropdown();
  CK.renderLayout();
};

CK.popOut = function (view) {
  var url = location.pathname + "?view=" + encodeURIComponent(view);
  window.open(url, "_blank");
};

// ── Dropdown ─────────────────────────────────────────────────────────

CK.openDropdown = function (node, anchor) {
  CK.closeDropdown();
  var dd = document.createElement("div");
  dd.className = "dropdown";
  var rect = anchor.getBoundingClientRect();
  dd.style.left = rect.left + "px";
  dd.style.top = (rect.bottom) + "px";
  CK.viewNames().forEach(function (name) {
    var item = document.createElement("div");
    item.textContent = (CK.VIEWS[name].title || name);
    if (name === node.view) item.className = "sel";
    item.addEventListener("click", function (e) {
      e.stopPropagation();
      node.view = name;
      CK.closeDropdown();
      CK.renderLayout();
    });
    dd.appendChild(item);
  });
  document.getElementById("overlay-root").appendChild(dd);
  CK._dropdown = dd;
  CK._dropdownAnchor = anchor;
};

CK.closeDropdown = function () {
  if (CK._dropdown) { CK._dropdown.remove(); CK._dropdown = null; }
  CK._dropdownAnchor = null;
};

// Close the dropdown on any click outside it (and outside its anchor).
document.addEventListener("mousedown", function (e) {
  if (!CK._dropdown) return;
  if (CK._dropdown.contains(e.target)) return;
  if (CK._dropdownAnchor && CK._dropdownAnchor.contains(e.target)) return;
  CK.closeDropdown();
});

// Layouts menu (opened by the "layouts" status-bar button).
CK.openLayoutMenu = function (anchor) {
  CK.closeDropdown();
  var dd = document.createElement("div");
  dd.className = "dropdown";
  var rect = anchor.getBoundingClientRect();
  dd.style.left = rect.left + "px";
  dd.style.bottom = (window.innerHeight - rect.top) + "px";
  CK.LAYOUT_PRESETS.forEach(function (p, i) {
    var item = document.createElement("div");
    item.textContent = p.name;
    item.addEventListener("click", function (e) { e.stopPropagation(); CK.applyPreset(i); });
    dd.appendChild(item);
  });
  document.getElementById("overlay-root").appendChild(dd);
  CK._dropdown = dd;
  CK._dropdownAnchor = anchor;
};
