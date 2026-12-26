// module_manager view — a 1:1 port of the TUI's grouped module list:
//   [ENGINE] header + engine row, then [ADAPTERS] / [PRE-PROCESS] / [IN-PROCESS]
//   / [POST-PROCESS] headers (always present) with alphabetical modules, then
//   [DATABASES] and [PLATFORMS] sections.
// Columns: MODULE STATUS TIME RAM <one per profile> LIVE ROLE RANK COST SEMVER GIT.
// Selection indexes the full row list (headers + engine + modules), like the TUI.

window.CK = window.CK || {};

CK.moduleCursor = 1;
CK.moduleCol = "module";
CK.profileMembershipOpen = false;
CK._modulesSig = null;

var GROUPS = [
  ["control", "CONTROL"],
  ["adapters", "ADAPTERS"],
  ["preprocess", "PRE-PROCESS"],
  ["inprocess", "IN-PROCESS"],
  ["postprocess", "POST-PROCESS"]
];

function groupForPosition(pos) {
  switch (pos) {
    case "input": return "adapters";
    case "preprocess": return "preprocess";
    case "inprocess": return "inprocess";
    case "postprocess":
    case "output": return "postprocess";
    default: return "preprocess";
  }
}

function effectiveGroup(m) {
  return m.isControl ? "control" : groupForPosition(m.position);
}

// Row navigation mirrors the TUI: group headers are display-only, so w/s
// and Up/Down skip them and land on the engine row or a module row.
function isSelectableRow(r) {
  return r && (r.kind === "engine" || r.kind === "module");
}
function nearestSelectable(rows, idx) {
  if (!rows.length) return 0;
  if (idx < 0) idx = 0;
  if (idx >= rows.length) idx = rows.length - 1;
  if (isSelectableRow(rows[idx])) return idx;
  for (var d = 1; d < rows.length; d++) {
    if (idx + d < rows.length && isSelectableRow(rows[idx + d])) return idx + d;
    if (idx - d >= 0 && isSelectableRow(rows[idx - d])) return idx - d;
  }
  return idx;
}
function nextSelectable(rows, idx, dir) {
  var i = idx;
  for (var step = 0; step < rows.length; step++) {
    i += dir;
    if (i < 0 || i >= rows.length) return idx;
    if (isSelectableRow(rows[i])) return i;
  }
  return idx;
}

// Column ids in the exact table order, matching the TUI's ordered fixed columns
// with the per-profile columns injected after RAM.
function columnIdsFor(profileCols) {
  var ids = ["module", "status", "contact", "time", "ram"];
  profileCols.forEach(function (pc) { ids.push("profile:" + pc.name); });
  ids.push("live", "auto", "role", "rank", "cost", "semver", "git");
  return ids;
}

function annotateRowCells(tr, colIds, isSelectedRow) {
  var cells = tr.children;
  for (var i = 0; i < cells.length; i++) {
    var cell = cells[i];
    if (cell.colSpan && cell.colSpan > 1) continue;
    var cid = colIds[i];
    if (!cid) continue;
    cell.setAttribute("data-col", cid);
    if (CK.moduleCol === cid) {
      cell.classList.add("col-sel-cell");
      if (isSelectedRow) cell.classList.add("col-intersection");
    }
  }
}

// Send a module mutation and re-query module_list right after it (queries are
// serialized on the socket, so the engine applies the write before answering).
function moduleAction(queryId, payload) {
  CK.state.moduleActionError = null;
  CK.query(queryId, payload);
  CK.query("module_list", {});
}

function moduleSend(queryId, payload) {
  CK.query(queryId, payload);
  CK.query("module_list", {});
}

function selectedTarget(sel) {
  return (sel && sel.kind === "module") ? ("module:" + sel.module.name) : "engine";
}

function shiftLetter(e) {
  var k = e.key || "";
  if (k.length !== 1) return "";
  var upper = k.toUpperCase();
  var isLower = k === k.toLowerCase();
  if (!isLower) return upper;
  if (e.shiftKey) return upper;
  return "";
}

// Build the selectable row model: [{kind:'header'|'engine'|'module', group, module?, index?}]
function buildRows(s) {
  var rows = [{ kind: "header", group: "engine", label: "ENGINE" }, { kind: "engine" }];
  GROUPS.forEach(function (g) {
    var members = [];
    s.moduleEntries.forEach(function (m, i) {
      if (effectiveGroup(m) === g[0]) members.push({ m: m, i: i });
    });
    members.sort(function (a, b) {
      var la = a.m.name.toLowerCase(), lb = b.m.name.toLowerCase();
      if (la !== lb) return la < lb ? -1 : 1;
      return a.m.name < b.m.name ? -1 : (a.m.name > b.m.name ? 1 : 0);
    });
    rows.push({ kind: "header", group: g[0], label: g[1] });
    members.forEach(function (x) { rows.push({ kind: "module", group: g[0], module: x.m, index: x.i }); });
  });
  return rows;
}

function groupTotalMs(s, group) {
  var t = 0;
  s.moduleEntries.forEach(function (m) {
    if (effectiveGroup(m) === group) t += (m.avgMs || 0);
  });
  return t;
}
function engineTotalMs(s) {
  return GROUPS.reduce(function (acc, g) { return acc + groupTotalMs(s, g[0]); }, 0);
}

function badge(text, cls, color) {
  return '<span class="badge ' + cls + '"' +
    (color ? ' style="color:' + CK.escapeHtml(color) + '"' : "") +
    ">" + CK.escapeHtml(text) + "</span>";
}

function isModuleBuilding(m) {
  return !!(m && (m.building || m.status === "building"));
}

function buildPercentOf(m) {
  return (m && typeof m.buildPercent === "number" && isFinite(m.buildPercent))
    ? Math.max(0, Math.min(100, Math.floor(m.buildPercent)))
    : 0;
}

function buildProgressHtml(percent) {
  return '<span class="build-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' +
    percent + '" title="building ' + percent + '%">' +
    '<span class="build-progress-fill" style="width:' + percent + '%"></span></span>';
}

function statusBadge(m) {
  if (isModuleBuilding(m)) {
    var pct = buildPercentOf(m);
    return badge("building " + pct + "%", CK.statusClass("building"), CK.statusColor("building")) +
      " " + buildProgressHtml(pct);
  }
  return badge(m.status, CK.statusClass(m.status), CK.statusColor(m.status));
}

function pauseBadge(s) {
  if (s.blockedReason) return { text: "BLOCKED (" + s.blockedReason + ")", cls: "warn" };
  if (s.pipelinePaused) return { text: "PAUSED", cls: "warn" };
  return { text: "RUNNING", cls: "ok" };
}

function ramLabel(bytes) {
  if (bytes == null) return "";
  var mib = 1024 * 1024, gib = 1024 * 1024 * 1024;
  if (bytes < gib) return Math.round(bytes / mib) + " MB";
  return (bytes / gib).toFixed(1) + " GB";
}

function ramClass(bytes) {
  if (bytes == null) return "muted";
  if (bytes >= 2 * 1024 * 1024 * 1024) return "error";
  if (bytes >= 1024 * 1024 * 1024) return "warn-text";
  return "";
}

// The per-profile columns are the union of profile names in the shared
// `profile_styles` map (every module_list row carries the same map). Order is
// deterministic: not_live, currently_live, then the rest alphabetically.
function profileColumns(s) {
  var names = {};
  (s.moduleEntries || []).forEach(function (m) {
    var styles = m.profileStyles || {};
    Object.keys(styles).forEach(function (n) { names[n] = true; });
  });
  function rank(n) {
    if (n === "not_live") return 0;
    if (n === "currently_live") return 1;
    return 2;
  }
  var list = Object.keys(names);
  list.sort(function (a, b) {
    var ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    return a < b ? -1 : (a > b ? 1 : 0);
  });
  return list.map(function (name) {
    var st = null;
    (s.moduleEntries || []).some(function (m) {
      var styles = m.profileStyles || {};
      if (styles[name]) { st = styles[name]; return true; }
      return false;
    });
    st = st || {};
    var label = (typeof st.abbr === "string" && st.abbr) ? st.abbr : String(name == null ? "" : name).slice(0, 3);
    var color = (typeof st.color === "string" && st.color) ? st.color : "";
    return { name: name, label: label, color: color };
  });
}

function emptyCells(n) {
  var out = "";
  for (var i = 0; i < n; i++) out += "<td></td>";
  return out;
}

// Escape a value for use inside a single-quoted HTML attribute.
function attr(s) {
  return CK.escapeHtml(s).replace(/'/g, "&#39;");
}

// One column per profile. Adapters are always-on (they dictate liveness), so
// they render a dim X and cannot be toggled. Others show a membership dot in
// the profile's colour; the effective active profile's dot is inverted.
function profileCellHtml(m, pc) {
  var nameAttr = attr(pc.name);
  if (m.isLocked) {
    return '<td class="profile-cell profile-adapter" data-profile="' + nameAttr +
      '" title="this module is always-on and cannot be changed in a profile"><span class="profile-x">X</span></td>';
  }
  var member = Array.isArray(m.profiles) && m.profiles.indexOf(pc.name) >= 0;
  var active = pc.name === m.activeProfile;
  var color = pc.color || "";
  var style = color ? ' style="--pc:' + attr(color) + '"' : "";
  var cls = "profile-cell";
  var inner = "";
  if (member) {
    cls += " profile-member";
    inner = '<span class="profile-dot' + (active ? " profile-dot-active" : "") + '"' + style + ">●</span>";
  } else if (active) {
    cls += " profile-active";
  }
  var title = (member ? "remove " : "add ") + m.name + (member ? " from " : " to ") + pc.name;
  return '<td class="' + cls + '" data-profile="' + nameAttr + '" title="' + attr(title) + '">' + inner + "</td>";
}

// Elapsed time since a module's last inbound contact. Uses the latest engine
// tick clock when available, else the browser clock + module_list's last_seen.
// While the document is unfocused and refresh_while_unfocused is off, the cell
// shows `…` (the tick is still received; only the paint is suppressed).
function contactLabel(m, s) {
  if (m.lastSeen == null) return "—";
  if (!s.refreshWhileUnfocused && !s.documentFocused) return "…";
  var now = (typeof s.lastTickMs === "number") ? s.lastTickMs : Date.now();
  var secs = Math.max(0, (now - m.lastSeen) / 1000);
  return CK.fmtDur(secs);
}

function selectedRow(rows) {
  return rows[CK.moduleCursor] || null;
}

// Signature of what is displayed, so an unchanged poll does not rebuild the DOM
// (which would reset scroll / cause a visible shift).
function signature(rows, s) {
  var parts = [CK.moduleCursor, CK.moduleCol || "", CK.chartRev];
  rows.forEach(function (r) {
    if (r.kind === "module") {
      var m = r.module;
      parts.push([m.name, m.status, m.lastSeen, m.avgMs, m.ramBytes, m.autostart, m.liveOnly, m.building ? 1 : 0, m.buildPercent, m.authority, m.minRank, m.price, m.version, m.gitCommit, r.group, (m.profiles || []).join(","), m.activeProfile, m.inActiveProfile ? 1 : 0, m.isLocked ? 1 : 0, m.isControl ? 1 : 0, JSON.stringify(m.profileStyles || {})].join("|"));
    } else {
      parts.push(r.kind + ":" + (r.group || ""));
    }
  });
  parts.push([s.connected, s.pipelinePaused, s.blockedReason, s.engineVersion, s.engineGitCommit, s.moduleActionError || ""].join("|"));
  parts.push([s.lastTickMs, s.refreshWhileUnfocused ? 1 : 0, s.documentFocused ? 1 : 0].join("|"));
  parts.push([s.dbSizeMb, s.dbTargetMb, s.timelineBackup, s.userdbBackup].join("|"));
  Object.keys(s.platformCounts || {}).sort().forEach(function (p) { parts.push("p:" + p + ":" + s.platformCounts[p] + ":" + (s.platformErrors[p] || 0) + ":" + (s.auditRejections[p] || 0)); });
  return parts.join(";");
}

CK.registerView("modules", "module manager", function (body) {
  var s = CK.state;
  var rows = buildRows(s);
  CK.moduleCursor = nearestSelectable(rows, CK.moduleCursor);
  var profileCols = profileColumns(s);
  var colIds = columnIdsFor(profileCols);
  if (CK.moduleCol && colIds.indexOf(CK.moduleCol) < 0) CK.moduleCol = "module";

  var sig = signature(rows, s);
  if (sig === CK._modulesSig && body.querySelector(".modules-root")) {
    return; // unchanged: keep the DOM (and scroll position) as-is
  }
  CK._modulesSig = sig;

  // Preserve scroll position across rebuilds.
  var prevScroll = body.querySelector(".view-scroll");
  var prevTop = prevScroll ? prevScroll.scrollTop : 0;

  var el = document.createElement("div");
  el.className = "view modules-root";

  var sel = selectedRow(rows);
  var selName = sel && sel.kind === "module" ? sel.module.name : null;
  var selModule = selName ? sel.module : null;

  // Context action bar.
  var bar = document.createElement("div");
  bar.className = "chart-toolbar";
  function chip(label, enabled, fn, title) {
    var b = document.createElement("span");
    b.className = "chip" + (enabled ? "" : " dim");
    b.textContent = label;
    if (title) b.title = title;
    if (enabled) b.addEventListener("click", fn);
    bar.appendChild(b);
  }
  chip("start", !!selName, function () { moduleSend("module_start", { name: selName }); }, "start module (Enter on Status)");
  chip("stop", !!selName, function () { moduleSend("module_stop", { name: selName }); }, "stop module (Enter on Status)");
  chip("restart", !!selName, function () { moduleSend("module_restart", { name: selName }); }, "restart module");
  chip("delete", !!selName, function () { confirmDeleteModule(selName); }, "delete module (Shift+Backspace)");
  chip("autostart", !!selName, function () {
    moduleAction("module_update_manifest", { name: selName, autostart: !selModule.autostart });
  }, "toggle autostart (Enter on AUTO)");
  chip("live-only", !!selName, function () {
    moduleAction("module_update_manifest", { name: selName, live_only: !selModule.liveOnly });
  }, "toggle live-only (Enter on LIVE)");
  chip("price", !!selName, function () {
    CK.showModulePriceModal(selName, selModule.price);
  }, "edit per-use cost in points (Enter on COST)");
  chip("rank", !!selName, function () {
    CK.showModuleRankModal(selName, selModule.minRank);
  }, "edit minimum rank 0-1 (Enter on ROLE/RANK)");
  chip("authority", !!selName, function () {
    CK.showModuleAuthorityModal(selName, selModule.authority);
  }, "edit authority tier (Enter on ROLE)");
  chip("clear config", !!selName, function () { confirmClearModuleConfig(selName); },
    "empty this module's .env + config.json values, keeping keys");
  chip("credentials", !!(selModule && selModule.credentials && selModule.credentials.length), function () {
    CK.showConfigEditor("module:" + selName, "env");
  }, "edit this module's .env credentials (Enter on MODULE)");
  chip("duplicate", !!selName, function () {
    moduleAction("module_duplicate", { name: selName });
  }, "duplicate module under a new name and start it (C)");
  chip("config", true, function () {
    CK.showConfigEditor(selectedTarget(sel), "json");
  }, "edit the selected module's or the engine's config.json/.env (Enter on MODULE)");
  chip("tests", !!selName, function () { moduleSend("test_run", { suite: "all", module: selName, iterations: 20 }); }, "run compliance tests (T)");
  chip("profiles", true, function () { CK.showProfilesModal(); }, "manage module profiles (P)");
  chip("dbs", true, function () { CK.showDbManager(); }, "inspect databases and clean up stats.db");
  chip("pause/resume", true, function () { CK.query("pipeline_set_paused", { paused: !s.pipelinePaused }); }, "toggle the engine dispatch gate");
  if (s.moduleActionError) {
    var err = document.createElement("span");
    err.className = "error";
    err.textContent = s.moduleActionError;
    bar.appendChild(err);
  }
  el.appendChild(bar);

  var scroll = document.createElement("div");
  scroll.className = "view-scroll";
  scroll.style.padding = "0";

  var totalCols = colIds.length;

  var tbl = document.createElement("table");
  tbl.className = "list fixed";
  var colgroup = "<colgroup>" +
    "<col style='width:16ch'><col style='width:12ch'><col style='width:8ch'><col style='width:8ch'><col style='width:8ch'>";
  profileCols.forEach(function () { colgroup += "<col style='width:5ch'>"; });
  colgroup += "<col style='width:5ch'><col style='width:5ch'><col style='width:7ch'><col style='width:9ch'><col style='width:6ch'><col style='width:9ch'><col style='width:11ch'>" +
    "</colgroup>";
  function th(label, cid, extra) {
    return "<th data-col='" + attr(cid) + "'" +
      (CK.moduleCol === cid ? " class='col-sel'" : "") +
      (extra || "") + ">" + CK.escapeHtml(label) + "</th>";
  }
  var headCells = th("MODULE", "module") + th("STATUS", "status") +
    th("CONTACT", "contact") + th("TIME", "time") + th("RAM", "ram");
  profileCols.forEach(function (pc) {
    headCells += th(pc.label, "profile:" + pc.name,
      (pc.color ? " style='color:" + attr(pc.color) + "'" : "") +
      " title='" + attr(pc.name) + "'");
  });
  headCells += th("LIVE", "live") + th("AUTO", "auto") + th("ROLE", "role") + th("RANK", "rank") +
    th("COST", "cost") + th("SEMVER", "semver") + th("GIT", "git");
  tbl.innerHTML = colgroup + "<thead><tr>" + headCells + "</tr></thead>";
  var tbody = document.createElement("tbody");

  rows.forEach(function (r, idx) {
    var tr = document.createElement("tr");
    var isCursor = idx === CK.moduleCursor;
    if (isCursor) tr.className = "cursor";

    if (r.kind === "header") {
      var total = r.group === "engine" ? engineTotalMs(s) : groupTotalMs(s, r.group);
      var totalColor = total > 0 ? CK.timeColor(total) : "";
      tr.className += " group-header";
      tr.innerHTML = "<td>[" + r.label + "]</td>" + emptyCells(2) + "<td" +
        (totalColor ? " style='color:" + CK.escapeHtml(totalColor) + "'" : "") + ">" +
        (total > 0 ? CK.fmtMs(total) : "") + "</td>" + emptyCells(totalCols - 4);
    } else if (r.kind === "engine") {
      var pb = pauseBadge(s);
      var engMs = engineTotalMs(s);
      var engColor = engMs > 0 ? CK.timeColor(engMs) : "";
      var connStatus = s.connected ? "connected" : "disconnected";
      tr.innerHTML =
        "<td>cockatiel-engine</td>" +
        "<td>" + badge(connStatus, s.connected ? "ok" : "err", CK.statusColor(connStatus)) + " " +
        badge(pb.text, pb.cls, "") + "</td>" +
        "<td class='muted'>—</td>" +
        "<td" + (engColor ? " style='color:" + CK.escapeHtml(engColor) + "'" : "") + ">" +
        (engMs > 0 ? CK.fmtMs(engMs) : "") + "</td>" +
        "<td class='muted'>—</td>" + emptyCells(totalCols - 7) +
        "<td>" + CK.semverHtml(s.engineVersion) + "</td>" +
        "<td>" + CK.escapeHtml(s.engineGitCommit) + "</td>";
      annotateRowCells(tr, colIds, isCursor);
    } else {
      var m = r.module;
      var role = CK.roleName(m.authority);
      var roleColor = (CK.ROLE_COLORS && CK.ROLE_COLORS[role]) || "";
      var timeColor = CK.timeColor(m.avgMs);
      tr.innerHTML =
        "<td>" + CK.escapeHtml(m.name) + "</td>" +
        "<td>" + statusBadge(m) + "</td>" +
        "<td class='muted'>" + CK.escapeHtml(contactLabel(m, s)) + "</td>" +
        "<td" + (timeColor ? " style='color:" + CK.escapeHtml(timeColor) + "'" : "") + ">" + CK.fmtMs(m.avgMs) + "</td>" +
        "<td class='" + ramClass(m.ramBytes) + "'>" + ramLabel(m.ramBytes) + "</td>" +
        profileCols.map(function (pc) { return profileCellHtml(m, pc); }).join("") +
        "<td>" + (m.liveOnly ? "L" : "") + "</td>" +
        "<td>" + (m.autostart ? "A" : "") + "</td>" +
        "<td" + (roleColor ? " style='color:" + CK.escapeHtml(roleColor) + "'" : "") + ">" + CK.escapeHtml(role) + "</td>" +
        "<td>" + (m.minRank > 0 ? CK.escapeHtml(CK.rankTier(m.minRank)) : "") + "</td>" +
        "<td>" + (m.price > 0 ? m.price + "p" : "") + "</td>" +
        "<td>" + CK.semverHtml(m.version) + "</td>" +
        "<td>" + CK.escapeHtml(m.gitCommit) + "</td>";
      annotateRowCells(tr, colIds, isCursor);
    }
    tr.addEventListener("click", function (e) {
      var cell = e.target && e.target.closest ? e.target.closest("td[data-profile]") : null;
      if (cell) {
        var pname = cell.getAttribute("data-profile");
        if (r.kind === "module" && r.module.isLocked) {
          showNotice("this module is always-on and cannot be changed in a profile.");
        } else if (r.kind === "module") {
          toggleProfileMembership(r.module.name, pname);
        }
        return;
      }
      if (!isSelectableRow(r)) return;
      CK.moduleCursor = idx;
      CK.refreshView("modules");
    });
    tbody.appendChild(tr);
  });

  // [DATABASES] section.
  var dbHeader = document.createElement("tr");
  dbHeader.className = "group-header";
  dbHeader.innerHTML = "<td>[DATABASES]</td>" + emptyCells(totalCols - 1);
  tbody.appendChild(dbHeader);
  var near = s.dbTargetMb > 0 && (s.dbSizeMb / s.dbTargetMb) >= 0.95;
  var timelineStatus = !s.connected ? "disconnected" : (near ? "NEAR-LIMIT" : "connected");
  var dbRows = [
    ["timeline:", timelineStatus + (s.dbTargetMb > 0 ? "  (" + Math.round(s.dbSizeMb) + "/" + s.dbTargetMb + " MB)" : "")],
    ["backup:", "timeline=" + (s.timelineBackup ? "set" : "NONE") + "  userdb=" + (s.userdbBackup ? "set" : "NONE")]
  ];
  dbRows.forEach(function (dr) {
    var tr = document.createElement("tr");
    tr.innerHTML = "<td style='padding-left:2ch'>" + CK.escapeHtml(dr[0]) + "</td><td colspan='" + (totalCols - 1) + "' class='muted'>" + CK.escapeHtml(dr[1]) + "</td>";
    tbody.appendChild(tr);
  });

  // [PLATFORMS] section.
  var platHeader = document.createElement("tr");
  platHeader.className = "group-header";
  platHeader.innerHTML = "<td>[PLATFORMS]</td>" + emptyCells(totalCols - 1);
  tbody.appendChild(platHeader);
  var plats = Object.keys(s.platformCounts || {}).sort(function (a, b) { return (s.platformCounts[b] || 0) - (s.platformCounts[a] || 0); });
  if (!plats.length) {
    var tr0 = document.createElement("tr");
    tr0.innerHTML = "<td style='padding-left:2ch' class='muted'>none</td><td colspan='" + (totalCols - 1) + "'></td>";
    tbody.appendChild(tr0);
  }
  var platExtra = totalCols - 12;
  plats.forEach(function (p) {
    var errs = s.platformErrors[p] || 0;
    var rejected = s.auditRejections[p] || 0;
    var tr = document.createElement("tr");
    tr.innerHTML = "<td style='padding-left:2ch;color:" + CK.platformColor(p) + "'>" + CK.escapeHtml(p) + "</td>" +
      "<td class='muted'>CONNECTED</td>" +
      "<td colspan='" + (5 + platExtra) + "' class='muted'>" + (s.platformCounts[p] || 0) + " msgs</td>" +
      "<td colspan='3' class='" + (errs ? "error" : "muted") + "'>" + (errs ? errs + " err" : "") + "</td>" +
      "<td colspan='2' class='muted'>" + (rejected ? rejected + " rejected" : "") + "</td>";
    tbody.appendChild(tr);
  });

  tbl.appendChild(tbody);
  scroll.appendChild(tbl);
  el.appendChild(scroll);
  body.replaceChildren(el);
  scroll.scrollTop = prevTop;
});

CK.roleName = function (authority) {
  var tier = (CK.state.authorityTiers || []).filter(function (t) { return t.value === authority; })[0];
  return tier ? tier.name : "user";
};

function selectedModuleRow() {
  var sel = selectedRow(buildRows(CK.state));
  return (sel && sel.kind === "module") ? sel : null;
}

CK.keys.bind(function (e) {
  // Modal handlers are registered later and own keys while any modal is open.
  if (document.querySelector(".modal-overlay:not(.hidden)")) return false;
  if (!CK.isViewFocused("modules")) return false;
  var rows = buildRows(CK.state);
  var cols = columnIdsFor(profileColumns(CK.state));

  // Row navigation: w/s + Up/Down, skipping group headers like the TUI.
  if (e.key === "s" || e.key === "ArrowDown") {
    if (e.shiftKey) return false;
    CK.moduleCursor = nextSelectable(rows, CK.moduleCursor, 1);
    CK.refreshView("modules"); return true;
  }
  if (e.key === "w" || e.key === "ArrowUp") {
    if (e.shiftKey) return false;
    CK.moduleCursor = nextSelectable(rows, CK.moduleCursor, -1);
    CK.refreshView("modules"); return true;
  }

  // Column navigation: a/d + Left/Right.
  if (e.key === "a" || e.key === "ArrowLeft") {
    if (e.shiftKey) return false;
    if (!cols.length) return false;
    if (!CK.moduleCol) CK.moduleCol = cols[cols.length - 1];
    else {
      var li = cols.indexOf(CK.moduleCol);
      if (li > 0) CK.moduleCol = cols[li - 1];
    }
    CK.refreshView("modules"); return true;
  }
  if (e.key === "d" || e.key === "ArrowRight") {
    if (e.shiftKey) return false;
    if (!cols.length) return false;
    if (!CK.moduleCol) CK.moduleCol = cols[0];
    else {
      var ri = cols.indexOf(CK.moduleCol);
      if (ri >= 0 && ri < cols.length - 1) CK.moduleCol = cols[ri + 1];
    }
    CK.refreshView("modules"); return true;
  }

  // Enter edits/toggles the highlighted cell (Space keeps the profile toggle).
  if (e.key === "Enter" || ((e.key === " " || e.key === "Spacebar") && CK.moduleCol && CK.moduleCol.indexOf("profile:") === 0)) {
    var col = CK.moduleCol;
    if (!col) return true;
    var selRow = selectedRow(rows);
    var mr = (selRow && selRow.kind === "module") ? selRow : null;
    var mm = mr ? mr.module : null;
    var mname = mm ? mm.name : null;
    if (col === "module") {
      CK.showConfigEditor(selectedTarget(selRow), "json");
      return true;
    }
    if (col === "status") {
      if (!mr) return true;
      var running = mm.status === "connected" || mm.status === "starting" || mm.status === "building" || isModuleBuilding(mm);
      moduleSend(running ? "module_stop" : "module_start", { name: mname });
      return true;
    }
    if (col === "live") {
      if (mm) moduleAction("module_update_manifest", { name: mname, live_only: !mm.liveOnly });
      return true;
    }
    if (col === "auto") {
      if (mm) moduleAction("module_update_manifest", { name: mname, autostart: !mm.autostart });
      return true;
    }
    if (col === "role") {
      if (mm) CK.showModuleAuthorityModal(mname, mm.authority);
      return true;
    }
    if (col === "rank") {
      if (mm) CK.showModuleRankModal(mname, mm.minRank);
      return true;
    }
    if (col === "cost") {
      if (mm) CK.showModulePriceModal(mname, mm.price);
      return true;
    }
    if (col.indexOf("profile:") === 0) {
      if (!mr) return true;
      var pname = col.slice("profile:".length);
      if (mm.isLocked) {
        showNotice("this module is always-on and cannot be changed in a profile.");
      } else {
        toggleProfileMembership(mname, pname);
      }
      return true;
    }
    return true;
  }

  if (e.key === "Escape") {
    if (CK.moduleCol) { CK.moduleCol = null; CK.refreshView("modules"); return true; }
    return false;
  }

  // Shift+Backspace deletes the selected module.
  if (e.key === "Backspace" && e.shiftKey) {
    var delRow = selectedModuleRow();
    if (!delRow) return true;
    confirmDeleteModule(delRow.module.name);
    return true;
  }

  // The reduced 60% action set: C copy, T test, P profiles, N add/connect hint.
  var ch = shiftLetter(e);
  if (ch) {
    var row = selectedModuleRow();
    var rowName = row ? row.module.name : null;
    switch (ch) {
      case "C":
        if (!rowName) return false;
        moduleAction("module_duplicate", { name: rowName });
        return true;
      case "T":
        if (!rowName) return false;
        moduleSend("test_run", { suite: "all", module: rowName, iterations: 20 });
        return true;
      case "P":
        CK.showProfilesModal();
        return true;
      case "N":
        showNotice("Add: the local module folder browser is TUI-only (N opens the chooser in the TUI). Use the Remote Nodes view to connect a node in the browser.");
        return true;
      default:
        return false;
    }
  }
  return false;
});

CK.on("modules", function () { CK.refreshView("modules"); });
CK.on("status", function () { CK.refreshView("modules"); });

// ── Profiles management modal ────────────────────────────────────────
// Opened from the toolbar "profiles" chip. Queries `profile_list`, then renders
// a list + editor. Every mutation re-queries module_list + profile_list so the
// table column and the modal both reflect the change immediately.
CK.profileSel = null;

function profileByName(name) {
  var list = (CK.state.profileList && CK.state.profileList.profiles) || [];
  for (var i = 0; i < list.length; i++) if (list[i].name === name) return list[i];
  return null;
}

function closeModalById(id) {
  var old = document.getElementById(id);
  if (old) old.remove();
}

CK.showModuleInputModal = function (opts) {
  closeModalById(opts.id);
  var ov = document.createElement("div");
  ov.className = "modal-overlay";
  ov.id = opts.id;
  ov.addEventListener("click", function (e) { if (e.target === ov) ov.remove(); });
  var box = document.createElement("div");
  box.className = "modal-box";
  var h = document.createElement("h2");
  h.textContent = opts.title;
  box.appendChild(h);
  var lbl = document.createElement("div");
  lbl.className = "config-label";
  lbl.textContent = opts.label;
  box.appendChild(lbl);
  var inp = document.createElement("input");
  inp.type = "text";
  inp.value = opts.value == null ? "" : String(opts.value);
  inp.placeholder = opts.placeholder || "";
  box.appendChild(inp);
  var err = document.createElement("div");
  err.className = "config-error error";
  box.appendChild(err);
  if (opts.hint) {
    var hint = document.createElement("div");
    hint.className = "hint";
    hint.textContent = opts.hint;
    box.appendChild(hint);
  }
  function submit() {
    var res = opts.validate ? opts.validate(inp.value) : { ok: true, value: inp.value };
    if (!res.ok) { err.textContent = res.error || "invalid value"; return; }
    ov.remove();
    opts.onSave(res.value);
  }
  inp.addEventListener("keydown", function (e) {
    if (e.key === "Enter") { e.preventDefault(); submit(); }
    else if (e.key === "Escape") { e.preventDefault(); ov.remove(); }
  });
  var row = document.createElement("div");
  row.className = "modal-row";
  var hint2 = document.createElement("span");
  hint2.className = "hint";
  hint2.textContent = "Enter: save · Esc: cancel";
  row.appendChild(hint2);
  var save = document.createElement("button");
  save.className = "btn";
  save.textContent = "save";
  save.addEventListener("click", submit);
  var cancel = document.createElement("button");
  cancel.className = "btn";
  cancel.textContent = "cancel";
  cancel.addEventListener("click", function () { ov.remove(); });
  row.appendChild(save);
  row.appendChild(cancel);
  box.appendChild(row);
  ov.appendChild(box);
  document.getElementById("overlay-root").appendChild(ov);
  inp.focus();
  inp.select();
};

CK.showModulePriceModal = function (name, current) {
  CK.showModuleInputModal({
    id: "module-price-modal",
    title: "cost — " + name,
    label: "Cost (points) for " + name + ":",
    value: current > 0 ? String(current) : "",
    placeholder: "0 (free)",
    hint: "Enter to save · Esc to cancel · empty = free",
    validate: function (raw) {
      var t = String(raw || "").trim();
      if (t === "") return { ok: true, value: 0 };
      if (!/^\d+$/.test(t)) return { ok: false, error: "price must be a whole number of points" };
      var n = parseInt(t, 10);
      if (!isFinite(n) || n < 0) return { ok: false, error: "price must be non-negative" };
      return { ok: true, value: Math.min(n, 4294967295) };
    },
    onSave: function (price) {
      moduleAction("module_update_manifest", { name: name, price: price });
    }
  });
};

CK.showModuleRankModal = function (name, current) {
  CK.showModuleInputModal({
    id: "module-rank-modal",
    title: "minimum rank — " + name,
    label: "Minimum rank (0-1) for " + name + ":",
    value: typeof current === "number" ? String(current) : "",
    placeholder: "0 (no gate)",
    hint: "Enter to save · Esc to cancel · 0 = no gate",
    validate: function (raw) {
      var t = String(raw || "").trim();
      if (t === "") return { ok: true, value: 0 };
      var n = Number(t);
      if (!isFinite(n)) return { ok: false, error: "rank must be a number between 0 and 1" };
      return { ok: true, value: Math.max(0, Math.min(1, n)) };
    },
    onSave: function (minRank) {
      moduleAction("module_update_manifest", { name: name, min_rank: minRank });
    }
  });
};

CK.showModuleAuthorityModal = function (name, current) {
  closeModalById("module-authority-modal");
  var tiers = (CK.state.authorityTiers || []).slice();
  if (!tiers.length) {
    tiers = [
      { name: "user", value: 0 }, { name: "sponsor", value: 1 },
      { name: "mod", value: 2 }, { name: "admin", value: 3 }, { name: "owner", value: 4 }
    ];
  }
  var selected = 0;
  for (var i = 0; i < tiers.length; i++) {
    if (tiers[i].value === current) { selected = i; break; }
  }
  var ov = document.createElement("div");
  ov.className = "modal-overlay";
  ov.id = "module-authority-modal";
  ov.addEventListener("click", function (e) { if (e.target === ov) ov.remove(); });
  var box = document.createElement("div");
  box.className = "modal-box";
  var h = document.createElement("h2");
  h.textContent = "authority — " + name;
  box.appendChild(h);
  var list = document.createElement("div");
  list.className = "profiles-list";
  box.appendChild(list);
  function render() {
    list.innerHTML = "";
    tiers.forEach(function (t, idx) {
      var row = document.createElement("div");
      row.className = "profiles-item" + (idx === selected ? " sel" : "");
      row.textContent = (idx === selected ? ">" : " ") + " " + t.name + " (" + t.value + ")";
      row.addEventListener("click", function () { selected = idx; render(); });
      list.appendChild(row);
    });
  }
  render();
  function save() {
    var t = tiers[selected];
    ov.remove();
    if (t) moduleAction("module_update_manifest", { name: name, authority: t.value });
  }
  var row = document.createElement("div");
  row.className = "modal-row";
  var hint = document.createElement("span");
  hint.className = "hint";
  hint.textContent = "w/s or ↑/↓: move · Enter: save · Esc: cancel";
  row.appendChild(hint);
  var saveBtn = document.createElement("button");
  saveBtn.className = "btn";
  saveBtn.textContent = "save";
  saveBtn.addEventListener("click", save);
  var cancel = document.createElement("button");
  cancel.className = "btn";
  cancel.textContent = "cancel";
  cancel.addEventListener("click", function () { ov.remove(); });
  row.appendChild(saveBtn);
  row.appendChild(cancel);
  box.appendChild(row);
  ov.appendChild(box);
  document.getElementById("overlay-root").appendChild(ov);
  CK._authorityModal = {
    ov: ov, tiers: tiers,
    getSelected: function () { return selected; },
    setSelected: function (i) { selected = Math.max(0, Math.min(tiers.length - 1, i)); render(); },
    save: save
  };
};

CK.showConfirmModal = function (id, title, message, yesLabel, onYes) {
  closeModalById(id);
  var ov = document.createElement("div");
  ov.className = "modal-overlay";
  ov.id = id;
  ov.addEventListener("click", function (e) { if (e.target === ov) ov.remove(); });
  var box = document.createElement("div");
  box.className = "modal-box";
  var h = document.createElement("h2");
  h.textContent = title;
  box.appendChild(h);
  var p = document.createElement("p");
  p.textContent = message;
  box.appendChild(p);
  var row = document.createElement("div");
  row.className = "modal-row";
  var hint = document.createElement("span");
  hint.className = "hint";
  hint.textContent = "y/Enter: confirm · n/Esc: cancel";
  row.appendChild(hint);
  var yes = document.createElement("button");
  yes.className = "btn danger";
  yes.textContent = yesLabel;
  yes.addEventListener("click", function () { ov.remove(); CK._confirmModal = null; onYes(); });
  var no = document.createElement("button");
  no.className = "btn";
  no.textContent = "cancel";
  no.addEventListener("click", function () { ov.remove(); CK._confirmModal = null; });
  row.appendChild(yes);
  row.appendChild(no);
  box.appendChild(row);
  ov.appendChild(box);
  document.getElementById("overlay-root").appendChild(ov);
  CK._confirmModal = { id: id, onYes: onYes };
};

function confirmDeleteModule(name) {
  if (!name) return;
  CK.showConfirmModal(
    "module-delete-modal",
    "Delete " + name + "?",
    "This KILLS the module process and removes it from modules.json + the engine's config.json ordering, and hides it from the engine now. It is NOT permanent: the module folder is left in place and the module will reappear if it reconnects or the engine/stack restarts.",
    "Yes — delete module",
    function () { moduleAction("module_delete", { name: name }); }
  );
}

function confirmClearModuleConfig(name) {
  if (!name) return;
  CK.showConfirmModal(
    "module-clear-modal",
    "Clear " + name + "'s config?",
    "This empties every value in the module's .env and config.json (keys and structure stay). You will need to re-enter credentials/settings before the module can run.",
    "Yes — clear all values",
    function () { moduleAction("module_clear_config", { name: name }); }
  );
}

// Small auto-dismissing notice (used for the adapter X).
function showNotice(text) {
  var old = document.getElementById("ck-notice");
  if (old) old.remove();
  var n = document.createElement("div");
  n.id = "ck-notice";
  n.className = "ck-notice";
  n.textContent = text;
  document.body.appendChild(n);
  setTimeout(function () { if (n.parentNode) n.remove(); }, 4200);
}

// Current module membership for a profile: prefer the authoritative
// profile_list entry, else derive it from every module's `profiles`.
function currentProfileModules(name) {
  var pl = CK.state.profileList;
  if (pl && Array.isArray(pl.profiles)) {
    for (var i = 0; i < pl.profiles.length; i++) {
      if (pl.profiles[i].name === name) return (pl.profiles[i].modules || []).slice();
    }
  }
  var set = [];
  (CK.state.moduleEntries || []).forEach(function (m) {
    if (Array.isArray(m.profiles) && m.profiles.indexOf(name) >= 0 && set.indexOf(m.name) < 0) set.push(m.name);
  });
  return set;
}

// Toggle one module's membership in one profile, then re-query the lists (via
// profileMutate). Local state is updated optimistically so the column repaints
// before the next poll lands.
function toggleProfileMembership(moduleName, profileName) {
  var modules = currentProfileModules(profileName);
  var pos = modules.indexOf(moduleName);
  if (pos >= 0) modules.splice(pos, 1); else modules.push(moduleName);
  modules.sort();
  var nowMember = modules.indexOf(moduleName) >= 0;

  var pl = CK.state.profileList;
  if (pl && Array.isArray(pl.profiles)) {
    for (var i = 0; i < pl.profiles.length; i++) {
      if (pl.profiles[i].name === profileName) pl.profiles[i].modules = modules.slice();
    }
  }
  (CK.state.moduleEntries || []).forEach(function (m) {
    if (m.name !== moduleName) return;
    var list = Array.isArray(m.profiles) ? m.profiles.slice() : [];
    var idx = list.indexOf(profileName);
    if (nowMember && idx < 0) list.push(profileName);
    if (!nowMember && idx >= 0) list.splice(idx, 1);
    m.profiles = list;
  });

  profileMutate("profile_set_modules", { name: profileName, modules: modules });
  CK.refreshView("modules");
}

function profileBtn(text, fn, cls) {
  var b = document.createElement("button");
  b.className = "btn" + (cls ? " " + cls : "");
  b.textContent = text;
  b.addEventListener("click", fn);
  return b;
}

function randomHexColor() {
  return "#" + Math.floor(Math.random() * 0x1000000).toString(16).padStart(6, "0");
}

function colorSwatch(color) {
  var sw = document.createElement("span");
  sw.className = "color-swatch";
  sw.style.background = color || "#888888";
  return sw;
}

function profileAbbr(p) {
  return (p && typeof p.abbr === "string" && p.abbr) ? p.abbr : String((p && p.name) || "").slice(0, 3);
}

function profileColor(p) {
  return (p && typeof p.color === "string" && p.color) ? p.color : "#888888";
}

// Send a mutation, then refresh both sources. Queries are serialized on the
// socket, so the engine applies the mutation before answering the lists.
function profileMutate(queryId, payload) {
  CK.state.profileError = null;
  var sent = CK.query(queryId, payload);
  if (sent) CK.state.pendingProfileMutations++;
  CK.query("module_list", {});
  CK.query("profile_list", {});
}

function activateSelectedProfile() {
  var p = profileByName(CK.profileSel);
  if (!p) return;
  var target = p.reserved ? "auto" : p.name;
  profileMutate("profile_set_active", { name: target });
}

CK.showProfilesModal = function () {
  CK.closeDropdown();
  var existing = document.getElementById("profiles-modal");
  if (existing) existing.remove();
  CK.state.profileError = null;
  CK.profileSel = CK.state.profileList.effectiveActive || CK.state.profileList.active || null;
  CK.profileMembershipOpen = false;
  var ov = document.createElement("div");
  ov.className = "modal-overlay";
  ov.id = "profiles-modal";
  ov.addEventListener("click", function (e) { if (e.target === ov) ov.remove(); });
  document.getElementById("overlay-root").appendChild(ov);
  renderProfilesModal();
  CK.query("profile_list", {});
};

function renderProfilesModal() {
  var ov = document.getElementById("profiles-modal");
  if (!ov) return;
  var pl = CK.state.profileList || { active: "auto", effectiveActive: "auto", profiles: [] };
  var profiles = pl.profiles || [];
  if (!profileByName(CK.profileSel)) CK.profileSel = profiles.length ? profiles[0].name : null;
  var sel = profileByName(CK.profileSel);

  var box = document.createElement("div");
  box.className = "modal-box profiles-box";
  var head = document.createElement("div");
  head.innerHTML = "<h2>profiles</h2>" +
    (CK.state.profileError ? '<div class="profiles-error error">' + CK.escapeHtml(CK.state.profileError) + "</div>" : "") +
    '<div class="profiles-active-line muted">active: ' + CK.escapeHtml(pl.active) +
    " &middot; effective: " + CK.escapeHtml(pl.effectiveActive) + "</div>";
  box.appendChild(head);

  var layout = document.createElement("div");
  layout.className = "profiles-layout";

  // Left: profile list.
  var list = document.createElement("div");
  list.className = "profiles-list";
  if (!profiles.length) {
    var none = document.createElement("div");
    none.className = "muted";
    none.textContent = "no profiles";
    list.appendChild(none);
  }
  profiles.forEach(function (p) {
    var row = document.createElement("div");
    row.className = "profiles-item" + (p.name === CK.profileSel ? " sel" : "");
    var tags = p.reserved ? '<span class="badge dim">reserved</span>' : '<span class="badge cyan">custom</span>';
    if (p.name === pl.active) tags += ' <span class="badge warn">active</span>';
    if (p.name === pl.effectiveActive) tags += ' <span class="badge ok">effective</span>';
    row.innerHTML = colorSwatch(profileColor(p)).outerHTML +
      '<span class="profiles-abbr" style="color:' + CK.escapeHtml(profileColor(p)) + '">' +
      CK.escapeHtml(profileAbbr(p)) + "</span> " +
      '<span class="profiles-name">' + CK.escapeHtml(p.name) + "</span> " + tags;
    row.addEventListener("click", function () { CK.profileSel = p.name; renderProfilesModal(); });
    list.appendChild(row);
  });
  layout.appendChild(list);

  // Right: selected profile editor.
  var detail = document.createElement("div");
  detail.className = "profiles-detail";
  if (!sel) {
    var mt = document.createElement("div");
    mt.className = "muted";
    mt.textContent = "select a profile";
    detail.appendChild(mt);
  } else {
    // Set-active: auto + custom profiles only (reserved follow liveness).
    var activeLabel = document.createElement("div");
    activeLabel.className = "profiles-label";
    activeLabel.textContent = "set active";
    detail.appendChild(activeLabel);
    var activeRow = document.createElement("div");
    activeRow.className = "profiles-chips";
    var autoChip = document.createElement("span");
    autoChip.className = "chip" + (pl.active === "auto" ? " on" : "");
    autoChip.textContent = "auto";
    autoChip.title = "reserved profiles are chosen automatically by liveness";
    autoChip.addEventListener("click", function () { profileMutate("profile_set_active", { name: "auto" }); });
    activeRow.appendChild(autoChip);
    profiles.forEach(function (p) {
      if (p.reserved) return;
      var c = document.createElement("span");
      c.className = "chip" + (pl.active === p.name ? " on" : "");
      c.textContent = p.name;
      c.addEventListener("click", function () { profileMutate("profile_set_active", { name: p.name }); });
      activeRow.appendChild(c);
    });
    detail.appendChild(activeRow);

    // Edit style: abbreviation + color (works for reserved and custom).
    var styleLabel = document.createElement("div");
    styleLabel.className = "profiles-label";
    styleLabel.textContent = "style";
    detail.appendChild(styleLabel);
    var styleRow = document.createElement("div");
    styleRow.className = "profiles-create";
    var abbrIn = document.createElement("input");
    abbrIn.value = profileAbbr(sel);
    abbrIn.maxLength = 8;
    abbrIn.title = "abbreviation";
    abbrIn.style.width = "5rem";
    var colorIn = document.createElement("input");
    colorIn.value = profileColor(sel);
    colorIn.title = "color (#rrggbb)";
    colorIn.style.width = "8rem";
    var swatch = colorSwatch(colorIn.value);
    colorIn.addEventListener("input", function () { swatch.style.background = colorIn.value; });
    styleRow.appendChild(abbrIn);
    styleRow.appendChild(colorIn);
    styleRow.appendChild(swatch);
    styleRow.appendChild(profileBtn("save style", function () {
      var abbr = abbrIn.value.trim();
      var color = colorIn.value.trim();
      profileMutate("profile_set_style", { name: sel.name, abbr: abbr, color: color });
    }));
    detail.appendChild(styleRow);

    // Membership: collapsible checkbox section (m / Right toggles it), mirroring
    // the TUI profiles dialog's membership sub-view.
    var modLabel = document.createElement("div");
    modLabel.className = "profiles-label profiles-membership-toggle";
    modLabel.textContent = "membership " + (CK.profileMembershipOpen ? "▾" : "▸") + " (m/→)";
    modLabel.style.cursor = "pointer";
    modLabel.addEventListener("click", function () {
      CK.profileMembershipOpen = !CK.profileMembershipOpen;
      renderProfilesModal();
    });
    detail.appendChild(modLabel);
    if (CK.profileMembershipOpen) {
      var checks = [];
      var modWrap = document.createElement("div");
      modWrap.className = "profiles-mods";
      var names = CK.state.moduleEntries.filter(function (m) { return !m.isLocked; }).map(function (m) { return m.name; }).filter(function (n) { return !!n; });
      names.sort(function (a, b) { var la = a.toLowerCase(), lb = b.toLowerCase(); return la < lb ? -1 : (la > lb ? 1 : 0); });
      if (!names.length) {
        var nm = document.createElement("span");
        nm.className = "muted";
        nm.textContent = "no modules loaded";
        modWrap.appendChild(nm);
      }
      names.forEach(function (name) {
        var lab = document.createElement("label");
        lab.className = "profiles-check";
        var cb = document.createElement("input");
        cb.type = "checkbox";
        cb.value = name;
        cb.checked = sel.modules.indexOf(name) >= 0;
        checks.push(cb);
        lab.appendChild(cb);
        lab.appendChild(document.createTextNode(" " + name));
        modWrap.appendChild(lab);
      });
      detail.appendChild(modWrap);
      detail.appendChild(profileBtn("save membership", function () {
        var chosen = checks.filter(function (c) { return c.checked; }).map(function (c) { return c.value; });
        profileMutate("profile_set_modules", { name: sel.name, modules: chosen });
      }));
    }

    // Rename / delete: custom profiles only.
    if (!sel.reserved) {
      var renameRow = document.createElement("div");
      renameRow.className = "profiles-rename";
      var rn = document.createElement("input");
      rn.value = sel.name;
      rn.placeholder = "new name";
      renameRow.appendChild(rn);
      renameRow.appendChild(profileBtn("rename", function () {
        var nn = rn.value.trim();
        if (!nn || nn === sel.name) return;
        CK.profileSel = nn;
        profileMutate("profile_rename", { name: sel.name, new_name: nn });
      }));
      detail.appendChild(renameRow);
      detail.appendChild(profileBtn("delete", function () {
        CK.profileSel = null;
        profileMutate("profile_delete", { name: sel.name });
      }, "danger"));
    }
  }
  layout.appendChild(detail);
  box.appendChild(layout);

  // Create custom profile.
  var createRow = document.createElement("div");
  createRow.className = "modal-row profiles-create";
  var ci = document.createElement("input");
  ci.placeholder = "new profile name";
  var abbrInit = document.createElement("input");
  abbrInit.placeholder = "abbr";
  abbrInit.maxLength = 8;
  abbrInit.style.width = "5rem";
  var abbrTouched = false;
  abbrInit.addEventListener("input", function () { abbrTouched = true; });
  var defaultColor = randomHexColor();
  var colorInit = document.createElement("input");
  colorInit.value = defaultColor;
  colorInit.title = "color (#rrggbb)";
  colorInit.style.width = "8rem";
  var createSwatch = colorSwatch(colorInit.value);
  colorInit.addEventListener("input", function () { createSwatch.style.background = colorInit.value; });
  // While the color is still the untouched random default, regenerate it when
  // the name field is first focused / typed.
  function regenColorIfDefault() {
    if (colorInit.value === defaultColor) {
      defaultColor = randomHexColor();
      colorInit.value = defaultColor;
      createSwatch.style.background = defaultColor;
    }
  }
  ci.addEventListener("focus", regenColorIfDefault);
  ci.addEventListener("input", function () {
    regenColorIfDefault();
    if (!abbrTouched) abbrInit.value = ci.value.trim().slice(0, 3);
  });
  createRow.appendChild(ci);
  createRow.appendChild(abbrInit);
  createRow.appendChild(colorInit);
  createRow.appendChild(createSwatch);
  createRow.appendChild(profileBtn("create", function () {
    var name = ci.value.trim();
    if (!name) return;
    CK.profileSel = name;
    profileMutate("profile_create", {
      name: name,
      abbr: abbrInit.value.trim() || name.slice(0, 3),
      color: colorInit.value.trim() || defaultColor
    });
  }));
  box.appendChild(createRow);

  var closeRow = document.createElement("div");
  closeRow.className = "modal-row";
  var hint = document.createElement("span");
  hint.className = "hint";
  hint.textContent = "j/k: select · Enter/a/Space: activate (reserved=auto) · m/Right: membership · Esc: close";
  closeRow.appendChild(hint);
  closeRow.appendChild(profileBtn("close", function () { ov.remove(); }));
  box.appendChild(closeRow);

  ov.replaceChildren(box);
}

// Re-render the modal whenever a profile result lands (no-op when closed).
CK.on("profiles", function () { renderProfilesModal(); });

// Modal key handlers (registered before main.js's global dispatcher so they win
// over the generic dropdown-close handler; the modules view handler above yields
// while any modal is open).
CK.keys.bind(function (e) {
  // Authority picker.
  var auth = CK._authorityModal;
  if (auth && document.body.contains(auth.ov)) {
    if (e.key === "Escape") { auth.ov.remove(); return true; }
    if (e.key === "s" || e.key === "ArrowDown") {
      auth.setSelected(auth.getSelected() + 1); return true;
    }
    if (e.key === "w" || e.key === "ArrowUp") {
      auth.setSelected(auth.getSelected() - 1); return true;
    }
    if (e.key === "Enter") { auth.save(); return true; }
    return false;
  }
  // Confirm modal (delete / clear config).
  var confirm = CK._confirmModal;
  if (confirm) {
    var cov = document.getElementById(confirm.id);
    if (cov) {
      if (e.key === "Escape" || e.key === "n" || e.key === "N") { cov.remove(); CK._confirmModal = null; return true; }
      if (e.key === "y" || e.key === "Y" || e.key === "Enter") {
        cov.remove(); CK._confirmModal = null; confirm.onYes(); return true;
      }
      return true;
    }
    CK._confirmModal = null;
  }
  // Profiles manager.
  var ov = document.getElementById("profiles-modal");
  if (!ov) return false;
  if (e.key === "Escape") { ov.remove(); return true; }
  var profiles = (CK.state.profileList && CK.state.profileList.profiles) || [];
  if (!profiles.length) return false;
  if (e.key === "j" || e.key === "ArrowDown") {
    var ci = profiles.findIndex(function (p) { return p.name === CK.profileSel; });
    CK.profileSel = profiles[Math.min(profiles.length - 1, Math.max(0, ci) + 1)].name;
    renderProfilesModal(); return true;
  }
  if (e.key === "k" || e.key === "ArrowUp") {
    var ck = profiles.findIndex(function (p) { return p.name === CK.profileSel; });
    CK.profileSel = profiles[Math.max(0, (ck < 0 ? 0 : ck) - 1)].name;
    renderProfilesModal(); return true;
  }
  if (e.key === "m" || e.key === "ArrowRight") {
    CK.profileMembershipOpen = !CK.profileMembershipOpen;
    renderProfilesModal(); return true;
  }
  if (e.key === "Enter" || e.key === " " || e.key === "Spacebar" || e.key === "a") {
    activateSelectedProfile(); return true;
  }
  return false;
});
