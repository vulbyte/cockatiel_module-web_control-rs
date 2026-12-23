// timeline view: engine timeline events + per-kind counts, on-demand cleanup
// form, and the immutable delete-audit trail (mirrors the TUI timeline window).

window.CK = window.CK || {};

CK.timelineShowingAudit = false;
CK.timelineCursor = 0;
CK._timelineRequested = false;

function timelineQuery() {
  return {
    event_type: 0,
    platform: "",
    status: "",
    since_ms: 0,
    limit: 100,
    offset: 0
  };
}

function timelineRefresh() {
  if (CK.timelineShowingAudit) CK.query("timeline_delete_audit", { limit: 100, offset: 0 });
  else CK.query("timeline_list", timelineQuery());
}

function timelineFmt(ms) {
  if (!ms) return "—";
  var d = new Date(ms);
  return isNaN(d.getTime()) ? "—" : d.toLocaleString();
}

function timelineKind(e) {
  if (e.pipeline_status === "audit") return "audit";
  if (e.error_message) return "error";
  if (e.command) return "send";
  switch (e.event_type) {
    case 1: return "log";
    case 2: return "error";
    case 3: return "score";
    case 4: return "send";
    case 5: return "audit";
    default: return "chat";
  }
}

function timelineSummary(e) {
  if (e.raw_message) return e.raw_message;
  if (e.command) return e.command;
  if (e.error_message) return e.error_message;
  if (e.flags) return e.flags;
  return "";
}

function deleteAuditParts(e) {
  var v = null;
  try { v = JSON.parse(e.flags || "{}"); } catch (err) { v = null; }
  return {
    actor: (v && v.actor) || "—",
    deleted: (v && typeof v.deleted === "number") ? v.deleted : 0,
    cutoff: (v && v.cutoff_ms) || 0
  };
}

CK.showTimelineCleanupModal = function () {
  var old = document.getElementById("timeline-cleanup-modal");
  if (old) old.remove();
  var ov = document.createElement("div");
  ov.className = "modal-overlay";
  ov.id = "timeline-cleanup-modal";
  ov.addEventListener("click", function (e) { if (e.target === ov) ov.remove(); });
  var box = document.createElement("div");
  box.className = "modal-box";
  var h = document.createElement("h2");
  h.textContent = "cleanup timeline";
  box.appendChild(h);
  var desc = document.createElement("p");
  desc.textContent = "Delete non-critical timeline events older than N days. Logs and errors are deletable; chat/audit rows are kept. Every cleanup writes an immutable delete-audit event.";
  box.appendChild(desc);
  var daysLbl = document.createElement("div");
  daysLbl.className = "config-label";
  daysLbl.textContent = "older than (days)";
  box.appendChild(daysLbl);
  var days = document.createElement("input");
  days.type = "text";
  days.value = "30";
  box.appendChild(days);
  function check(label, id) {
    var lab = document.createElement("label");
    lab.className = "profiles-check";
    var cb = document.createElement("input");
    cb.type = "checkbox";
    cb.id = id;
    cb.checked = true;
    lab.appendChild(cb);
    lab.appendChild(document.createTextNode(" " + label));
    box.appendChild(lab);
    return cb;
  }
  var logs = check("logs", "tl-clean-logs");
  var errors = check("errors", "tl-clean-errors");
  var err = document.createElement("div");
  err.className = "config-error error";
  box.appendChild(err);
  var row = document.createElement("div");
  row.className = "modal-row";
  var hint = document.createElement("span");
  hint.className = "hint";
  hint.textContent = "Enter: run cleanup · Esc: cancel";
  row.appendChild(hint);
  var ok = document.createElement("button");
  ok.className = "btn danger";
  ok.textContent = "delete";
  ok.addEventListener("click", submit);
  var cancel = document.createElement("button");
  cancel.className = "btn";
  cancel.textContent = "cancel";
  cancel.addEventListener("click", function () { ov.remove(); });
  row.appendChild(ok);
  row.appendChild(cancel);
  box.appendChild(row);
  function submit() {
    var raw = String(days.value || "").trim();
    if (!/^\d+$/.test(raw) || parseInt(raw, 10) <= 0) {
      err.textContent = "days must be a positive whole number";
      return;
    }
    if (!logs.checked && !errors.checked) {
      err.textContent = "select at least one of logs / errors";
      return;
    }
    var d = parseInt(raw, 10);
    var cutoff_ms = Date.now() - d * 86400000;
    ov.remove();
    CK.query("timeline_cleanup", {
      cutoff_ms: cutoff_ms,
      logs: logs.checked,
      errors: errors.checked,
      actor: "cockatiel-web-control"
    });
    CK.query("timeline_list", timelineQuery());
  }
  days.addEventListener("keydown", function (e) {
    if (e.key === "Enter") { e.preventDefault(); submit(); }
    else if (e.key === "Escape") { e.preventDefault(); ov.remove(); }
  });
  ov.appendChild(box);
  document.getElementById("overlay-root").appendChild(ov);
  days.focus();
  days.select();
  CK._timelineCleanupModal = ov;
};

CK.registerView("timeline", "timeline", function (body) {
  var el = document.createElement("div");
  el.className = "view";

  if (!CK._timelineRequested && CK.state.connected) {
    CK._timelineRequested = true;
    timelineRefresh();
  }

  var showingAudit = CK.timelineShowingAudit;
  var list = showingAudit ? (CK.state.deleteAudit || []) : (CK.state.timelineEvents || []);
  if (CK.timelineCursor >= list.length) CK.timelineCursor = Math.max(0, list.length - 1);
  if (CK.timelineCursor < 0) CK.timelineCursor = 0;

  var bar = document.createElement("div");
  bar.className = "chart-toolbar";
  function chip(label, on, fn, title) {
    var c = document.createElement("span");
    c.className = "chip" + (on ? " on" : "");
    c.textContent = label;
    if (title) c.title = title;
    c.addEventListener("click", fn);
    bar.appendChild(c);
  }
  chip("events", !showingAudit, function () {
    CK.timelineShowingAudit = false; CK.timelineCursor = 0;
    timelineRefresh(); CK.refreshView("timeline");
  }, "timeline events");
  chip("delete audit", showingAudit, function () {
    CK.timelineShowingAudit = true; CK.timelineCursor = 0;
    timelineRefresh(); CK.refreshView("timeline");
  }, "immutable cleanup audit trail");
  if (!showingAudit) {
    var c = CK.state.timelineCounts || {};
    var lbl = "chat " + (c.chat || 0) + " / log " + (c.logs || 0) + " / error " + (c.errors || 0) +
      " / score " + (c.score || 0) + " / audit " + (c.audit || 0) + " / total " + (c.total || 0);
    var span = document.createElement("span");
    span.className = "muted";
    span.textContent = lbl;
    bar.appendChild(span);
  }
  chip("refresh", false, timelineRefresh, "re-fetch (r)");
  if (!showingAudit) chip("cleanup", false, CK.showTimelineCleanupModal, "delete old logs/errors (c)");
  if (CK.state.cleanupResult) {
    var res = document.createElement("span");
    res.className = "muted";
    res.textContent = "last cleanup: deleted " + (CK.state.cleanupResult.deleted || 0) +
      " (audit " + ((CK.state.cleanupResult.audit_id || "").slice(0, 8)) + ")";
    bar.appendChild(res);
  }
  el.appendChild(bar);

  var scroll = document.createElement("div");
  scroll.className = "view-scroll";
  scroll.style.padding = "0";

  if (!list.length) {
    scroll.textContent = showingAudit ? "no delete-audit events" : "no timeline events";
    scroll.style.color = "#7a7a82";
    scroll.style.padding = "0.25rem";
  } else if (showingAudit) {
    var tbl = document.createElement("table");
    tbl.className = "list";
    tbl.innerHTML = "<thead><tr><th>#</th><th>time</th><th>actor</th><th>deleted</th><th>cutoff</th></tr></thead>";
    var tbody = document.createElement("tbody");
    list.forEach(function (e, i) {
      var tr = document.createElement("tr");
      if (i === CK.timelineCursor) tr.className = "cursor";
      var p = deleteAuditParts(e);
      tr.innerHTML =
        "<td>" + (i + 1) + "</td>" +
        "<td class='muted'>" + CK.escapeHtml(timelineFmt(e.persisted_at)) + "</td>" +
        "<td>" + CK.escapeHtml(p.actor) + "</td>" +
        "<td>" + p.deleted + "</td>" +
        "<td class='muted'>" + CK.escapeHtml(timelineFmt(p.cutoff)) + "</td>";
      tr.addEventListener("click", function () { CK.timelineCursor = i; CK.refreshView("timeline"); });
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    scroll.appendChild(tbl);
  } else {
    var tbl = document.createElement("table");
    tbl.className = "list";
    tbl.innerHTML = "<thead><tr><th>#</th><th>time</th><th>kind</th><th>platform</th><th>summary</th></tr></thead>";
    var tbody = document.createElement("tbody");
    list.forEach(function (e, i) {
      var tr = document.createElement("tr");
      if (i === CK.timelineCursor) tr.className = "cursor";
      var kind = timelineKind(e);
      var color = kind === "error" ? "var(--red)" : (kind === "score" ? "var(--yellow)" : (kind === "audit" ? "var(--magenta)" : "var(--fg-dim)"));
      tr.innerHTML =
        "<td>" + (i + 1) + "</td>" +
        "<td class='muted'>" + CK.escapeHtml(timelineFmt(e.persisted_at)) + "</td>" +
        "<td style='color:" + color + "'>" + CK.escapeHtml(kind) + "</td>" +
        "<td class='muted'>" + CK.escapeHtml(e.platform || "") + "</td>" +
        "<td>" + CK.escapeHtml(timelineSummary(e)) + "</td>";
      tr.addEventListener("click", function () { CK.timelineCursor = i; CK.refreshView("timeline"); });
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    scroll.appendChild(tbl);
  }

  el.appendChild(scroll);
  body.replaceChildren(el);
});

CK.on("timeline", function () { CK.refreshView("timeline"); });
CK.on("status", function () {
  if (CK.state.connected && !CK._timelineRequested) {
    CK._timelineRequested = true;
    timelineRefresh();
  }
  CK.refreshView("timeline");
});

CK.keys.bind(function (e) {
  if (document.querySelector(".modal-overlay:not(.hidden)")) return false;
  if (!CK.isViewFocused("timeline")) return false;
  var list = CK.timelineShowingAudit ? (CK.state.deleteAudit || []) : (CK.state.timelineEvents || []);
  var len = list.length;
  if (e.key === "j" || e.key === "s" || e.key === "ArrowDown") {
    if (len) CK.timelineCursor = Math.min(len - 1, CK.timelineCursor + 1);
    CK.refreshView("timeline"); return true;
  }
  if (e.key === "k" || e.key === "w" || e.key === "ArrowUp") {
    CK.timelineCursor = Math.max(0, CK.timelineCursor - 1);
    CK.refreshView("timeline"); return true;
  }
  if (e.key === "g") { CK.timelineCursor = 0; CK.refreshView("timeline"); return true; }
  if (e.key === "G") { CK.timelineCursor = Math.max(0, len - 1); CK.refreshView("timeline"); return true; }
  if (e.key === "PageDown") { CK.timelineCursor = Math.min(Math.max(0, len - 1), CK.timelineCursor + 10); CK.refreshView("timeline"); return true; }
  if (e.key === "PageUp") { CK.timelineCursor = Math.max(0, CK.timelineCursor - 10); CK.refreshView("timeline"); return true; }
  if (e.key === "r") { timelineRefresh(); return true; }
  if (e.key === "c" && !CK.timelineShowingAudit) { CK.showTimelineCleanupModal(); return true; }
  if (e.key === "d" || e.key === "ArrowRight") {
    CK.timelineShowingAudit = true; CK.timelineCursor = 0;
    CK.query("timeline_delete_audit", { limit: 100, offset: 0 });
    CK.refreshView("timeline"); return true;
  }
  if (e.key === "l" || e.key === "h" || e.key === "a" || e.key === "ArrowLeft") {
    CK.timelineShowingAudit = false; CK.timelineCursor = 0;
    CK.query("timeline_list", timelineQuery());
    CK.refreshView("timeline"); return true;
  }
  return false;
});

// Close the cleanup modal on Esc (it is not a registered overlay above).
CK.keys.bind(function (e) {
  var ov = document.getElementById("timeline-cleanup-modal");
  if (!ov) return false;
  if (e.key === "Escape") { ov.remove(); return true; }
  return false;
});
