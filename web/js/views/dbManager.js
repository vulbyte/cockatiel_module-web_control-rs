// database-manager modal (phase D3). Lists the engine's DB targets
// (`db_info`: timeline scratch, timeline archive, stats.db) with size + stats
// summary, and offers age-tier cleanup for the stats DB via
// `db_cleanup_preview` / `db_cleanup`. Timeline/archive are read-only here.

window.CK = window.CK || {};

CK.dbManager = null;

CK.showDbManager = function () {
  CK.closeDropdown();
  var existing = document.getElementById("db-manager-modal");
  if (existing) existing.remove();
  CK.state.dbCleanupPreview = null;
  CK.state.dbCleanupResult = null;
  CK.state.dbCleanupError = null;
  CK.dbManager = {
    days: 30,
    seenSeq: CK.state.dbCleanupSeq || 0
  };
  var ov = document.createElement("div");
  ov.className = "modal-overlay";
  ov.id = "db-manager-modal";
  ov.addEventListener("click", function (e) { if (e.target === ov) ov.remove(); });
  document.getElementById("overlay-root").appendChild(ov);
  CK.query("db_info", null);
  renderDbManager();
};

function renderDbManager() {
  var ov = document.getElementById("db-manager-modal");
  var m = CK.dbManager;
  if (!ov || !m) return;

  // A completed cleanup re-fetches the target list once.
  if (CK.state.dbCleanupSeq !== m.seenSeq) {
    m.seenSeq = CK.state.dbCleanupSeq;
    if (CK.state.dbCleanupResult && CK.state.dbCleanupResult.ok) CK.query("db_info", null);
  }

  var box = document.createElement("div");
  box.className = "modal-box db-box";

  var h = document.createElement("h2");
  h.textContent = "databases";
  box.appendChild(h);

  if (CK.state.dbInfoError) {
    box.appendChild(errorLine(CK.state.dbInfoError));
  }

  var targets = CK.state.dbTargets || [];
  if (!targets.length) {
    var none = document.createElement("div");
    none.className = "muted";
    none.textContent = CK.state.dbInfoError ? "" : "loading…";
    box.appendChild(none);
  } else {
    var tbl = document.createElement("table");
    tbl.className = "list db-table";
    tbl.innerHTML = "<thead><tr><th>target</th><th>path</th><th>exists</th><th>size</th></tr></thead>";
    var tbody = document.createElement("tbody");
    targets.forEach(function (t) {
      var tr = document.createElement("tr");
      tr.innerHTML =
        "<td>" + CK.escapeHtml(t.label || t.id || "") + "</td>" +
        "<td class='db-path'>" + CK.escapeHtml(t.path || "") + "</td>" +
        "<td>" + (t.exists ? "yes" : "no") + "</td>" +
        "<td>" + CK.escapeHtml(t.exists ? CK.fmtBytes(t.size_bytes) : "—") + "</td>";
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    box.appendChild(tbl);
  }

  // Stats summary + cleanup controls (stats target only).
  var stats = null;
  targets.forEach(function (t) { if (t.id === "stats") stats = t; });
  if (stats && stats.info) {
    box.appendChild(renderStatsInfo(stats.info));
    box.appendChild(renderCleanup(m));
  }

  var note = document.createElement("div");
  note.className = "config-note";
  note.textContent = "timeline/archive cleanup is managed elsewhere (TUI); only stats.db supports cleanup here.";
  box.appendChild(note);

  var row = document.createElement("div");
  row.className = "modal-row";
  var hint = document.createElement("span");
  hint.className = "hint";
  hint.textContent = "Esc: close";
  row.appendChild(hint);
  var refresh = document.createElement("button");
  refresh.className = "btn";
  refresh.textContent = "refresh";
  refresh.addEventListener("click", function () { CK.query("db_info", null); });
  row.appendChild(refresh);
  var close = document.createElement("button");
  close.className = "btn";
  close.textContent = "close";
  close.addEventListener("click", function () { ov.remove(); });
  row.appendChild(close);
  box.appendChild(row);

  ov.replaceChildren(box);
}

function renderStatsInfo(info) {
  var wrap = document.createElement("div");
  wrap.className = "db-stats-info";

  var lines = [];
  lines.push("samples: " + (info.samples != null ? info.samples : "—"));
  lines.push("metrics: " + (info.metrics != null ? info.metrics : "—"));
  if (info.oldest_ms) lines.push("oldest: " + CK.fmtAge(info.oldest_ms) + " ago");
  if (info.newest_ms) lines.push("newest: " + CK.fmtAge(info.newest_ms) + " ago");
  if (info.retention_ms) lines.push("retention: " + CK.fmtDur(info.retention_ms / 1000));

  var pre = document.createElement("pre");
  pre.className = "db-stats-pre";
  pre.textContent = lines.join("\n");
  wrap.appendChild(pre);
  return wrap;
}

function renderCleanup(m) {
  var wrap = document.createElement("div");
  wrap.className = "db-cleanup";

  var label = document.createElement("span");
  label.className = "config-label";
  label.textContent = "stats cleanup — older than";
  wrap.appendChild(label);

  var days = document.createElement("input");
  days.className = "db-days";
  days.type = "number";
  days.min = "0";
  days.value = String(m.days);
  days.addEventListener("input", function () {
    var n = parseInt(days.value, 10);
    m.days = (isFinite(n) && n >= 0) ? n : 0;
  });
  wrap.appendChild(days);

  var unit = document.createElement("span");
  unit.className = "muted";
  unit.textContent = "days";
  wrap.appendChild(unit);

  var preview = document.createElement("button");
  preview.className = "btn";
  preview.textContent = "preview";
  preview.addEventListener("click", function () {
    CK.state.dbCleanupError = null;
    CK.state.dbCleanupResult = null;
    CK.query("db_cleanup_preview", { target: "stats", older_than_days: m.days });
  });
  wrap.appendChild(preview);

  var pv = CK.state.dbCleanupPreview;
  if (pv) {
    var txt = document.createElement("span");
    txt.className = "db-preview";
    txt.textContent = "would delete " + (pv.count || 0) + " sample(s) older than " +
      (pv.older_than_days != null ? pv.older_than_days : m.days) + " day(s)";
    wrap.appendChild(txt);

    var exec = document.createElement("button");
    exec.className = "btn danger";
    exec.textContent = "execute";
    exec.disabled = !pv.count;
    exec.addEventListener("click", function () {
      if (!window.confirm("Delete " + (pv.count || 0) + " sample(s) from stats.db? This cannot be undone.")) return;
      CK.state.dbCleanupError = null;
      CK.query("db_cleanup", { target: "stats", older_than_days: pv.older_than_days });
    });
    wrap.appendChild(exec);
  }

  if (CK.state.dbCleanupResult && CK.state.dbCleanupResult.ok) {
    var ok = document.createElement("span");
    ok.className = "config-ok";
    ok.textContent = "cleanup done";
    wrap.appendChild(ok);
  }
  if (CK.state.dbCleanupError) wrap.appendChild(errorLine(CK.state.dbCleanupError));

  return wrap;
}

function errorLine(msg) {
  var e = document.createElement("div");
  e.className = "config-error error";
  e.textContent = msg;
  return e;
}

CK.on("dbManager", function () { renderDbManager(); });

CK.keys.bind(function (e) {
  var ov = document.getElementById("db-manager-modal");
  if (!ov) return false;
  if (e.key === "Escape") { ov.remove(); return true; }
  return false;
});
