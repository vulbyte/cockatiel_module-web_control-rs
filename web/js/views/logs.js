// logs view: filter tabs (All/Logs/Errors/System/Messages) + scrollable ring.

window.CK = window.CK || {};

CK.logFilter = "all"; // all | logs | errors | system | messages

var FILTERS = [
  ["all", "All"], ["logs", "Logs"], ["errors", "Errors"],
  ["system", "System"], ["messages", "Messages"]
];

function matchesFilter(entry) {
  if (CK.logFilter === "all") return true;
  var t = entry.eventType;
  if (CK.logFilter === "logs") return t === 1;
  if (CK.logFilter === "errors") return t === 3;
  if (CK.logFilter === "system") return t === 4;
  if (CK.logFilter === "messages") return t === 5;
  return true;
}

CK.registerView("logs", "log", function (body) {
  var el = document.createElement("div");
  el.className = "view";

  var tabs = document.createElement("div");
  tabs.className = "chart-toolbar";
  FILTERS.forEach(function (f) {
    var chip = document.createElement("span");
    chip.className = "chip" + (CK.logFilter === f[0] ? " on" : "");
    chip.textContent = f[1];
    chip.addEventListener("click", function () {
      CK.logFilter = f[0];
      CK.refreshView("logs");
    });
    tabs.appendChild(chip);
  });
  el.appendChild(tabs);

  var scroll = document.createElement("div");
  scroll.className = "view-scroll";

  var entries = CK.logs.filter(matchesFilter);
  if (!entries.length) {
    scroll.textContent = "(no entries)";
    scroll.style.color = "#7a7a82";
  } else {
    var pre = document.createElement("pre");
    pre.style.fontSize = "0.72rem";
    pre.innerHTML = entries.map(function (e) {
      var color = "#9a9aa2";
      if (e.eventType === 3) color = "#f87171";
      else if (e.eventType === 2) color = "#facc15";
      else if (e.eventType === 4) color = "#22d3ee";
      else if (e.eventType === 5) color = "#4ade80";
      return '<span style="color:' + color + '">[' + CK.escapeHtml(e.source) + "] " + CK.escapeHtml(e.message) + "</span>";
    }).join("\n");
    scroll.appendChild(pre);
  }
  el.appendChild(scroll);
  body.replaceChildren(el);
});

CK.on("logs", function () { CK.refreshView("logs"); });
