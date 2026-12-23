// top_users view: current-stream leaderboard with a substring filter.

window.CK = window.CK || {};

CK.userFilter = "";
CK.userCursor = 0;

CK.registerView("users", "top users", function (body) {
  var el = document.createElement("div");
  el.className = "view";

  var bar = document.createElement("div");
  bar.className = "chart-toolbar";
  var f = document.createElement("input");
  f.className = "prompt-input";
  f.placeholder = "/ filter";
  f.value = CK.userFilter;
  bar.appendChild(f);
  el.appendChild(bar);

  var scroll = document.createElement("div");
  scroll.className = "view-scroll";
  scroll.style.padding = "0";
  el.appendChild(scroll);

  function entriesNow() {
    var q = (CK.userFilter || "").trim().toLowerCase();
    return (CK.state.leaderboard || []).filter(function (e) {
      return !q || (e.username || "").toLowerCase().indexOf(q) >= 0;
    });
  }
  function renderEntries() {
    var entries = entriesNow();
    if (CK.userCursor >= entries.length) CK.userCursor = Math.max(0, entries.length - 1);
    if (CK.userCursor < 0) CK.userCursor = 0;
    if (!entries.length) {
      scroll.textContent = CK.userFilter ? "(no chatters match filter)" : "(no chatters yet this stream)";
      scroll.style.color = "#7a7a82";
      scroll.style.padding = "0.25rem";
      return;
    }
    scroll.style.padding = "0";
    var tbl = document.createElement("table");
    tbl.className = "list";
    tbl.innerHTML = "<thead><tr><th>#</th><th>user</th><th>earned</th><th>total</th></tr></thead>";
    var tbody = document.createElement("tbody");
    entries.forEach(function (e, i) {
      var tr = document.createElement("tr");
      if (i === CK.userCursor) tr.className = "cursor";
      var earned = e.earned || 0;
      // The user-db row is authoritative for lifetime total + rank/tier colour.
      var u = null;
      for (var k = 0; k < CK.state.users.length; k++) {
        if (CK.state.users[k].uuid7 === e.uuid) { u = CK.state.users[k]; break; }
      }
      var nameStyle = u ? ("color:" + CK.rankColor(u.rank || 0)) : "";
      var total = u ? (u.total_score || 0) : null;
      tr.innerHTML =
        "<td>" + (i + 1) + "</td>" +
        "<td style='" + nameStyle + "'>" + CK.escapeHtml(e.username) + "</td>" +
        '<td style="color:' + (earned >= 0 ? "var(--green)" : "var(--red)") + '">' + (earned >= 0 ? "+" : "") + earned + "</td>" +
        "<td>" + (total == null ? "—" : total) + "</td>";
      tr.addEventListener("click", function () { CK.userCursor = i; renderEntries(); });
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    scroll.replaceChildren(tbl);
  }
  f.addEventListener("input", function () {
    CK.userFilter = f.value;
    CK.userCursor = 0;
    renderEntries();
  });
  renderEntries();
  body.replaceChildren(el);
});

CK.on("users", function () {
  var a = document.activeElement;
  if (a && a.tagName === "INPUT" && a.closest && a.closest(".pane-body")) return;
  CK.refreshView("users");
});

CK.keys.bind(function (e) {
  if (document.querySelector(".modal-overlay:not(.hidden)")) return false;
  if (!CK.isViewFocused("users")) return false;
  var entries = (CK.state.leaderboard || []).filter(function (en) {
    return !CK.userFilter || (en.username || "").toLowerCase().indexOf(CK.userFilter.trim().toLowerCase()) >= 0;
  });
  var len = entries.length;
  if (e.key === "j" || e.key === "s" || e.key === "ArrowDown") {
    if (len) CK.userCursor = Math.min(len - 1, CK.userCursor + 1);
    CK.refreshView("users"); return true;
  }
  if (e.key === "k" || e.key === "w" || e.key === "ArrowUp") {
    CK.userCursor = Math.max(0, CK.userCursor - 1);
    CK.refreshView("users"); return true;
  }
  if (e.key === "g") { CK.userCursor = 0; CK.refreshView("users"); return true; }
  if (e.key === "G") { CK.userCursor = Math.max(0, len - 1); CK.refreshView("users"); return true; }
  if (e.key === "/") {
    var inp = document.querySelector(".pane.active .prompt-input");
    if (inp) { inp.focus(); inp.select(); }
    return true;
  }
  return false;
});
