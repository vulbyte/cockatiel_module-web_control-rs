// cockatiel_info view: branding, lifetime counters, build identity, connection.

window.CK = window.CK || {};

CK.registerView("info", "cockatiel", function (body) {
  var s = CK.state;
  var el = document.createElement("div");
  el.className = "view";
  el.style.overflowY = "auto";
  el.style.padding = "0.5rem";
  el.style.lineHeight = "1.5";

  var lines = [];
  lines.push("cockatiel");
  lines.push("-by vulbyte");
  lines.push("");
  lines.push("total messages: " + s.totalMessages);
  lines.push("total users:    " + s.totalUsers);
  lines.push("total commands: " + s.totalCommands);
  lines.push("");
  lines.push("engine: " + (s.engineVersion ? ("v" + s.engineVersion + (s.engineGitCommit ? " (" + s.engineGitCommit + ")" : "")) : "unknown"));
  lines.push("");
  lines.push("status: " + (s.connected ? "connected" : "disconnected"));

  var pre = document.createElement("pre");
  pre.style.color = "#9a9aa2";
  pre.textContent = lines.join("\n");
  el.appendChild(pre);
  body.replaceChildren(el);
});

CK.on("status", function () { CK.refreshView("info"); });
CK.on("graph", function () { CK.refreshView("info"); });
