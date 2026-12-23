// Minimal global key bindings. The web UI is mouse-first; this handles the few
// global keys (Tab = focus next pane, Esc = close the open dropdown).

window.CK = window.CK || {};

CK.keys = {
  bindings: [],
  bind: function (fn) {
    CK.keys.bindings.push(fn);
    return CK.keys;
  }
};

document.addEventListener("keydown", function (e) {
  // Ignore keys typed into inputs / textareas (only Escape is allowed through
  // so modal dialogs can still be dismissed while a field has focus).
  var active = document.activeElement;
  var tag = (active && active.tagName) || "";
  var editing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" ||
    (active && active.isContentEditable);
  if (editing && e.key !== "Escape") return;

  for (var i = 0; i < CK.keys.bindings.length; i++) {
    if (CK.keys.bindings[i](e)) { e.preventDefault(); return; }
  }
});
