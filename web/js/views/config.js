// config editor modal — edits a target's config.json (raw text) and .env (keys
// only; values are secrets the engine never returns). Opened from the modules
// toolbar "config" chip, the NO-BACKUP banner, or programmatically via
// CK.showConfigEditor(targetId?, source?).

window.CK = window.CK || {};

CK.configEditor = null;

function cfgDataKey(target, source) {
  return target + "|" + source;
}

CK.showConfigEditor = function (targetId, source) {
  CK.closeDropdown();
  var existing = document.getElementById("config-modal");
  if (existing) existing.remove();
  CK.state.configError = null;
  CK.state.configOk = null;
  CK.configEditor = {
    target: targetId || null,
    source: (source === "env") ? "env" : "json",
    jsonText: "",
    jsonDirty: false,
    jsonRev: -1,
    envKeys: [],
    envSet: {},
    envRemove: {},
    addKey: "",
    addValue: "",
    envRev: -1,
    requestedTarget: null,
    seenWriteSeq: CK.state.configWriteSeq || 0
  };
  var ov = document.createElement("div");
  ov.className = "modal-overlay";
  ov.id = "config-modal";
  ov.addEventListener("click", function (e) { if (e.target === ov) ov.remove(); });
  document.getElementById("overlay-root").appendChild(ov);
  renderConfigEditor();
  CK.query("config_targets", null);
};

// Re-read both sources for the active target. Called on open, target change and
// after a successful write (so added/removed env keys show up).
function cfgEnsureReads() {
  var e = CK.configEditor;
  if (!e || !e.target) return;
  if (e.requestedTarget === e.target) return;
  e.requestedTarget = e.target;
  e.jsonRev = -1;
  e.envRev = -1;
  CK.query("config_read", { target: e.target, source: "json" });
  CK.query("config_read", { target: e.target, source: "env" });
}

function renderConfigEditor() {
  var ov = document.getElementById("config-modal");
  var e = CK.configEditor;
  if (!ov || !e) return;

  var targets = CK.state.configTargets || [];
  if (targets.length && (!e.target || !targets.some(function (t) { return t.id === e.target; }))) {
    e.target = targets[0].id;
    e.requestedTarget = null;
  }

  // A completed write resets the drafts and forces a fresh read.
  if (CK.state.configWriteSeq !== e.seenWriteSeq) {
    e.seenWriteSeq = CK.state.configWriteSeq;
    if (CK.state.configWriteOk) {
      e.jsonDirty = false;
      e.envSet = {};
      e.envRemove = {};
      e.addKey = "";
      e.addValue = "";
      e.requestedTarget = null;
    }
  }

  // Pull freshly-read data into the drafts (only when the user hasn't begun
  // editing the JSON; env key lists always follow the server).
  var jd = e.target ? CK.state.configData[cfgDataKey(e.target, "json")] : null;
  if (jd && jd.rev !== e.jsonRev) {
    e.jsonRev = jd.rev;
    if (!e.jsonDirty) e.jsonText = jd.text || "";
  }
  var ed = e.target ? CK.state.configData[cfgDataKey(e.target, "env")] : null;
  if (ed && ed.rev !== e.envRev) {
    e.envRev = ed.rev;
    e.envKeys = (ed.keys || []).slice();
    e.envSet = {};
    e.envRemove = {};
  }

  cfgEnsureReads();

  var box = document.createElement("div");
  box.className = "modal-box config-box";

  var head = document.createElement("div");
  var h = document.createElement("h2");
  h.textContent = "config";
  head.appendChild(h);
  box.appendChild(head);

  // Target selector.
  var targetRow = document.createElement("div");
  targetRow.className = "config-target-row";
  var tl = document.createElement("label");
  tl.className = "config-label";
  tl.textContent = "target";
  targetRow.appendChild(tl);
  var sel = document.createElement("select");
  sel.className = "config-target";
  if (!targets.length) {
    var opt0 = document.createElement("option");
    opt0.value = "";
    opt0.textContent = "no targets";
    sel.appendChild(opt0);
    sel.disabled = true;
  } else {
    targets.forEach(function (t) {
      var o = document.createElement("option");
      o.value = t.id;
      o.textContent = t.label || t.id;
      sel.appendChild(o);
    });
    sel.value = e.target;
  }
  sel.addEventListener("change", function () {
    e.target = sel.value;
    e.requestedTarget = null;
    e.jsonDirty = false;
    renderConfigEditor();
  });
  targetRow.appendChild(sel);
  box.appendChild(targetRow);

  // Source tabs.
  var tabs = document.createElement("div");
  tabs.className = "config-tabs";
  function tab(name, label) {
    var b = document.createElement("span");
    b.className = "chip" + (e.source === name ? " on" : "");
    b.textContent = label;
    b.addEventListener("click", function () {
      if (e.source === name) return;
      e.source = name;
      renderConfigEditor();
    });
    tabs.appendChild(b);
  }
  tab("json", "config.json");
  tab("env", ".env");
  box.appendChild(tabs);

  if (!e.target) {
    var none = document.createElement("div");
    none.className = "muted";
    none.textContent = "no config targets available";
    box.appendChild(none);
  } else if (e.source === "json") {
    box.appendChild(renderJsonEditor(e));
  } else {
    box.appendChild(renderEnvEditor(e));
  }

  // Status: error then confirmation.
  if (CK.state.configError) {
    var err = document.createElement("div");
    err.className = "config-error error";
    err.textContent = CK.state.configError;
    box.appendChild(err);
  } else if (CK.state.configOk) {
    var ok = document.createElement("div");
    ok.className = "config-ok";
    ok.textContent = "saved.";
    box.appendChild(ok);
  }

  var note = document.createElement("div");
  note.className = "config-note";
  note.textContent = "changes may require restarting the engine or the module to take effect.";
  box.appendChild(note);

  var closeRow = document.createElement("div");
  closeRow.className = "modal-row";
  var hint = document.createElement("span");
  hint.className = "hint";
  hint.textContent = "Esc: close";
  closeRow.appendChild(hint);
  var closeBtn = document.createElement("button");
  closeBtn.className = "btn";
  closeBtn.textContent = "close";
  closeBtn.addEventListener("click", function () { ov.remove(); });
  closeRow.appendChild(closeBtn);
  box.appendChild(closeRow);

  ov.replaceChildren(box);
}

function renderJsonEditor(e) {
  var wrap = document.createElement("div");
  wrap.className = "config-json";

  var ta = document.createElement("textarea");
  ta.className = "config-textarea";
  ta.spellcheck = false;
  ta.value = e.jsonText;
  ta.addEventListener("input", function () {
    e.jsonText = ta.value;
    e.jsonDirty = true;
  });
  wrap.appendChild(ta);

  var row = document.createElement("div");
  row.className = "modal-row";
  var save = document.createElement("button");
  save.className = "btn";
  save.textContent = "save config.json";
  save.addEventListener("click", function () {
    CK.state.configError = null;
    CK.state.configOk = null;
    CK.query("config_write", { target: e.target, source: "json", text: e.jsonText });
  });
  row.appendChild(save);
  wrap.appendChild(row);
  return wrap;
}

function renderEnvEditor(e) {
  var wrap = document.createElement("div");
  wrap.className = "config-env";

  var table = document.createElement("div");
  table.className = "config-env-table";

  e.envKeys.forEach(function (key) {
    var row = document.createElement("div");
    row.className = "config-env-row" + (e.envRemove[key] ? " removed" : "");

    var name = document.createElement("span");
    name.className = "config-env-key";
    name.textContent = key;
    row.appendChild(name);

    var mask = document.createElement("span");
    mask.className = "config-env-mask";
    mask.textContent = "•••";
    mask.title = "value hidden";
    row.appendChild(mask);

    var inp = document.createElement("input");
    inp.className = "config-env-value";
    inp.type = "password";
    inp.autocomplete = "off";
    inp.placeholder = e.envRemove[key] ? "(will be removed)" : "new value (optional)";
    inp.value = e.envSet[key] || "";
    inp.disabled = !!e.envRemove[key];
    inp.addEventListener("input", function () {
      if (inp.value === "") delete e.envSet[key];
      else e.envSet[key] = inp.value;
    });
    row.appendChild(inp);

    var rm = document.createElement("button");
    rm.className = "btn config-env-remove" + (e.envRemove[key] ? " danger" : "");
    rm.textContent = e.envRemove[key] ? "undo" : "remove";
    rm.addEventListener("click", function () {
      if (e.envRemove[key]) delete e.envRemove[key];
      else { e.envRemove[key] = true; delete e.envSet[key]; }
      renderConfigEditor();
    });
    row.appendChild(rm);

    table.appendChild(row);
  });

  if (!e.envKeys.length) {
    var empty = document.createElement("div");
    empty.className = "muted";
    empty.textContent = "no keys";
    table.appendChild(empty);
  }
  wrap.appendChild(table);

  // Add-key row.
  var add = document.createElement("div");
  add.className = "config-env-add";
  var addLbl = document.createElement("span");
  addLbl.className = "config-label";
  addLbl.textContent = "add key";
  add.appendChild(addLbl);
  var addKey = document.createElement("input");
  addKey.className = "config-env-value";
  addKey.placeholder = "KEY";
  addKey.value = e.addKey;
  addKey.addEventListener("input", function () { e.addKey = addKey.value; });
  add.appendChild(addKey);
  var addVal = document.createElement("input");
  addVal.className = "config-env-value";
  addVal.type = "password";
  addVal.autocomplete = "off";
  addVal.placeholder = "value";
  addVal.value = e.addValue;
  addVal.addEventListener("input", function () { e.addValue = addVal.value; });
  add.appendChild(addVal);
  wrap.appendChild(add);

  var row = document.createElement("div");
  row.className = "modal-row";
  var save = document.createElement("button");
  save.className = "btn";
  save.textContent = "save .env";
  save.addEventListener("click", function () {
    var set = {};
    Object.keys(e.envSet).forEach(function (k) {
      if (e.envSet[k] !== "") set[k] = e.envSet[k];
    });
    var addK = (e.addKey || "").trim();
    if (addK) set[addK] = e.addValue || "";
    var remove = Object.keys(e.envRemove).filter(function (k) { return e.envRemove[k]; });
    CK.state.configError = null;
    CK.state.configOk = null;
    CK.query("config_write", { target: e.target, source: "env", set: set, remove: remove });
  });
  row.appendChild(save);
  wrap.appendChild(row);
  return wrap;
}

// Re-render whenever a config_* result lands (no-op when the modal is closed).
CK.on("config", function () { renderConfigEditor(); });

// Esc closes the config modal (registered before main.js's global dispatcher).
CK.keys.bind(function (e) {
  var ov = document.getElementById("config-modal");
  if (!ov) return false;
  if (e.key === "Escape") { ov.remove(); return true; }
  return false;
});
