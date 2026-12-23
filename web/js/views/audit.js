// audit view: held-for-review messages with approve/reject.

window.CK = window.CK || {};

CK.auditCursor = 0;

// Escape `s` and wrap the text between `[` and `]` (brackets included) in a
// highlight span. Unbalanced brackets degrade gracefully: an unclosed `[`
// highlights the remainder, a stray `]` is literal.
function highlightMarkers(s) {
  var str = String(s == null ? "" : s);
  var out = "";
  var buf = "";
  var inMark = false;
  function flush(hi) {
    if (!buf) return;
    out += hi
      ? '<span class="audit-mark">' + CK.escapeHtml(buf) + "</span>"
      : CK.escapeHtml(buf);
    buf = "";
  }
  for (var i = 0; i < str.length; i++) {
    var ch = str[i];
    if (ch === "[" && !inMark) {
      flush(false);
      inMark = true;
      buf += ch;
    } else if (ch === "]" && inMark) {
      buf += ch;
      flush(true);
      inMark = false;
    } else {
      buf += ch;
    }
  }
  flush(inMark);
  return out;
}

function auditRefresh() {
  CK.query("audit_list", { limit: 100, offset: 0 });
}

CK.auditApprove = function (entry) {
  if (!entry) return;
  CK.query("audit_approve", { uuid7: entry.uuid7 });
  auditRefresh();
};

CK.auditReject = function (entry) {
  if (!entry) return;
  CK.query("audit_reject", { uuid7: entry.uuid7 });
  auditRefresh();
};

CK.registerView("audit", "audit", function (body) {
  var el = document.createElement("div");
  el.className = "view";

  if (CK.auditCursor >= CK.state.auditEntries.length) {
    CK.auditCursor = Math.max(0, CK.state.auditEntries.length - 1);
  }
  var sel = CK.state.auditEntries[CK.auditCursor] || null;
  var bar = document.createElement("div");
  bar.className = "chart-toolbar";
  var approve = document.createElement("span");
  approve.className = "chip";
  approve.textContent = "approve";
  approve.addEventListener("click", function () { CK.auditApprove(sel); });
  var reject = document.createElement("span");
  reject.className = "chip";
  reject.textContent = "reject";
  reject.addEventListener("click", function () { CK.auditReject(sel); });
  var refresh = document.createElement("span");
  refresh.className = "chip";
  refresh.textContent = "refresh";
  refresh.addEventListener("click", auditRefresh);
  bar.appendChild(approve); bar.appendChild(reject); bar.appendChild(refresh);
  if (CK.state.auditError) {
    var err = document.createElement("span");
    err.className = "error";
    err.textContent = CK.state.auditError;
    bar.appendChild(err);
  }
  el.appendChild(bar);

  var scroll = document.createElement("div");
  scroll.className = "view-scroll";
  scroll.style.padding = "0";

  var entries = CK.state.auditEntries;
  if (!entries.length) {
    scroll.textContent = "nothing held for review";
    scroll.style.color = "#7a7a82";
    scroll.style.padding = "0.25rem";
  } else {
    var tbl = document.createElement("table");
    tbl.className = "list";
    tbl.innerHTML = "<thead><tr><th>#</th><th>platform</th><th>user</th><th>age</th><th>reason</th><th>message</th></tr></thead>";
    var tbody = document.createElement("tbody");
    entries.forEach(function (e, i) {
      var tr = document.createElement("tr");
      if (i === CK.auditCursor) tr.className = "cursor";
      var user = (e.user_uuid7 || "").slice(0, 8);
      var age = e.persisted_at ? CK.fmtAge(e.persisted_at) : "";
      tr.innerHTML =
        "<td>" + (i + 1) + "</td>" +
        '<td style="color:' + CK.platformColor(e.platform) + '">' + CK.escapeHtml(e.platform) + "</td>" +
        "<td class='muted'>" + CK.escapeHtml(user || "—") + "</td>" +
        "<td class='muted'>" + CK.escapeHtml(age) + "</td>" +
        "<td>" + CK.escapeHtml(e.reason || "") + "</td>" +
        "<td>" + CK.escapeHtml(e.raw_message || "") + "</td>";
      tr.addEventListener("click", function () { CK.auditCursor = i; CK.refreshView("audit"); });
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    scroll.appendChild(tbl);
  }

  el.appendChild(scroll);

  var detail = document.createElement("div");
  detail.className = "audit-detail";
  if (!entries.length) {
    detail.innerHTML = '<span class="muted">no held messages</span>';
  } else if (!sel) {
    detail.innerHTML = '<span class="muted">select a held message</span>';
  } else {
    detail.innerHTML =
      '<div class="audit-detail-label">reason</div>' +
      '<div class="audit-detail-text">' + highlightMarkers(sel.reason) + "</div>" +
      '<div class="audit-detail-label">message</div>' +
      '<div class="audit-detail-text">' + highlightMarkers(sel.raw_message) + "</div>";
  }
  el.appendChild(detail);

  body.replaceChildren(el);
});

CK.on("audit", function () { CK.refreshView("audit"); });

CK.keys.bind(function (e) {
  if (document.querySelector(".modal-overlay:not(.hidden)")) return false;
  if (!CK.isViewFocused("audit")) return false;
  var entries = CK.state.auditEntries || [];
  var len = entries.length;
  if (e.key === "j" || e.key === "s" || e.key === "ArrowDown") {
    if (len) CK.auditCursor = Math.min(len - 1, CK.auditCursor + 1);
    CK.refreshView("audit"); return true;
  }
  if (e.key === "k" || e.key === "w" || e.key === "ArrowUp") {
    CK.auditCursor = Math.max(0, CK.auditCursor - 1);
    CK.refreshView("audit"); return true;
  }
  if (e.key === "g") { CK.auditCursor = 0; CK.refreshView("audit"); return true; }
  if (e.key === "G") { CK.auditCursor = Math.max(0, len - 1); CK.refreshView("audit"); return true; }
  if (e.key === "PageDown") { CK.auditCursor = Math.min(Math.max(0, len - 1), CK.auditCursor + 10); CK.refreshView("audit"); return true; }
  if (e.key === "PageUp") { CK.auditCursor = Math.max(0, CK.auditCursor - 10); CK.refreshView("audit"); return true; }
  if (e.key === "a") { CK.auditApprove(entries[CK.auditCursor]); return true; }
  if (e.key === "x") { CK.auditReject(entries[CK.auditCursor]); return true; }
  if (e.key === "r") { auditRefresh(); return true; }
  return false;
});
