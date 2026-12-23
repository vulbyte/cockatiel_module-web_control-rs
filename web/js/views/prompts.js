// prompts view: the pending engine-prompt queue. Renders the selected prompt
// with yes/no (boolean) or a text/credential input, and a countdown.

window.CK = window.CK || {};

CK.selectedPrompt = 0;

function promptInputEl(p) {
  var kind = p.prompt_type; // 1=boolean, 2=string, 3=credential
  if (kind === 2 || kind === 3) {
    var input = document.createElement("input");
    input.className = "prompt-input";
    input.type = (kind === 3) ? "password" : "text";
    input.placeholder = (kind === 3) ? "paste secret" : "type here";
    return { input: input, kind: "text" };
  }
  return { input: null, kind: "bool" };
}

// Multi-field SETUP FORM. `p.fields` (non-empty) drives the widgets; each field
// kind is 0=TEXT, 1=SECRET, 2=BOOLEAN ("true"/"false"), 3=SELECT. On submit the
// gathered key -> value map is sent as PromptResponse.values.
function promptFormEl(p) {
  var form = document.createElement("div");
  form.className = "prompt-form";
  var widgets = [];

  (p.fields || []).forEach(function (f) {
    var field = document.createElement("div");
    field.className = "prompt-field";

    var label = document.createElement("label");
    label.className = "prompt-field-label";
    label.textContent = f.label || f.key || "";
    field.appendChild(label);

    var widget, getValue;
    var kind = f.kind | 0;
    if (kind === 2) {
      var boolSel = document.createElement("select");
      var yesOpt = document.createElement("option");
      yesOpt.value = "true"; yesOpt.textContent = "yes";
      var noOpt = document.createElement("option");
      noOpt.value = "false"; noOpt.textContent = "no";
      boolSel.appendChild(yesOpt); boolSel.appendChild(noOpt);
      boolSel.value = (String(f.initial) === "true") ? "true" : "false";
      widget = boolSel;
      getValue = function () { return boolSel.value; };
    } else if (kind === 3) {
      var sel = document.createElement("select");
      var opts = f.options || [];
      opts.forEach(function (o) {
        var opt = document.createElement("option");
        opt.value = o; opt.textContent = o;
        sel.appendChild(opt);
      });
      var initial = f.initial || "";
      if (initial) {
        var found = false;
        for (var i = 0; i < sel.options.length; i++) {
          if (sel.options[i].value === initial) found = true;
        }
        if (!found) {
          var extra = document.createElement("option");
          extra.value = initial; extra.textContent = initial;
          sel.appendChild(extra);
        }
        sel.value = initial;
      } else if (sel.options.length) {
        sel.value = sel.options[0].value;
      }
      widget = sel;
      getValue = function () { return sel.value; };
    } else {
      var input = document.createElement("input");
      input.className = "prompt-input";
      input.type = (kind === 1) ? "password" : "text";
      input.value = f.initial || "";
      widget = input;
      getValue = function () { return input.value; };
    }
    field.appendChild(widget);

    if (f.help) {
      var help = document.createElement("div");
      help.className = "muted";
      help.textContent = f.help;
      field.appendChild(help);
    }

    widgets.push({ field: f, get: getValue, widget: widget });
    form.appendChild(field);
  });

  var err = document.createElement("div");
  err.className = "muted";
  err.style.color = "var(--yellow)";
  form.appendChild(err);

  var row = document.createElement("div");
  var submit = document.createElement("span");
  submit.className = "chip";
  submit.textContent = "submit";
  submit.addEventListener("click", function () {
    var values = {};
    for (var i = 0; i < widgets.length; i++) {
      var w = widgets[i];
      var raw = w.get();
      var val = String(raw == null ? "" : raw);
      if (w.field.required && val === "") {
        err.textContent = "required: " + (w.field.label || w.field.key || "");
        if (w.widget && w.widget.focus) w.widget.focus();
        return;
      }
      values[w.field.key] = val;
    }
    err.textContent = "";
    CK.answerPrompt(p.prompt_id_uuid7, true, "", values);
    CK.removePrompt(p.prompt_id_uuid7);
  });
  var no = document.createElement("span");
  no.className = "chip";
  no.textContent = "cancel";
  no.addEventListener("click", function () {
    CK.answerPrompt(p.prompt_id_uuid7, false, "", {});
    CK.removePrompt(p.prompt_id_uuid7);
  });
  row.appendChild(submit);
  row.appendChild(document.createTextNode(" "));
  row.appendChild(no);
  form.appendChild(row);

  widgets.forEach(function (w) {
    if (w.widget && w.widget.tagName === "INPUT") {
      w.widget.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter") { ev.preventDefault(); submit.click(); }
      });
    }
  });

  return form;
}

CK.registerView("prompts", "prompts", function (body) {
  var el = document.createElement("div");
  el.className = "view";

  // No-backup warning (mirrors the TUI's red banner).
  if (!CK.state.timelineBackup || !CK.state.userdbBackup) {
    var warn = document.createElement("div");
    var missing = [];
    if (!CK.state.timelineBackup) missing.push("TIMELINE");
    if (!CK.state.userdbBackup) missing.push("USER DB");
    warn.style.background = "rgba(248,113,113,0.15)";
    warn.style.color = "var(--yellow)";
    warn.style.padding = "0.2rem 0.4rem";
    warn.style.fontSize = "0.72rem";
    warn.style.cursor = "pointer";
    warn.title = "click to open config and set a backup database location";
    warn.textContent = "!! NO BACKUP DATABASE SET (" + missing.join(" + ") + ") — A CORRUPTION COULD MEAN TOTAL DATA LOSS";
    warn.addEventListener("click", function () { CK.showConfigEditor("engine", "json"); });
    el.appendChild(warn);
  }

  if (!CK.prompts.length) {
    var empty = document.createElement("div");
    empty.style.flex = "1";
    empty.style.display = "flex";
    empty.style.alignItems = "center";
    empty.style.justifyContent = "center";
    empty.style.color = "#7a7a82";
    empty.textContent = "no pending prompts";
    el.appendChild(empty);
    body.replaceChildren(el);
    return;
  }

  var idx = Math.min(CK.selectedPrompt, CK.prompts.length - 1);
  var p = CK.prompts[idx];
  var remaining = Math.max(0, Math.round((p.deadline - Date.now()) / 1000));

  var box = document.createElement("div");
  box.className = "prompt-box";

  var head = document.createElement("div");
  head.innerHTML =
    '<span class="prompt-title">' + CK.escapeHtml(p.prompt || p.input_label || "Question") + "</span> " +
    '<span class="muted">from ' + CK.escapeHtml(p.origin || "engine") + "</span> " +
    '<span class="prompt-countdown">' + remaining + "s</span>";
  box.appendChild(head);

  if (p.details) {
    var d = document.createElement("div");
    d.className = "muted";
    d.textContent = p.details;
    box.appendChild(d);
  }
  if (p.instructions) {
    var ins = document.createElement("div");
    ins.className = "muted";
    ins.textContent = p.instructions;
    box.appendChild(ins);
  }
  if (p.link) {
    var a = document.createElement("a");
    a.href = p.link;
    a.target = "_blank";
    a.textContent = "open " + p.link;
    a.style.color = "var(--cyan)";
    box.appendChild(a);
  }

  if (Array.isArray(p.fields) && p.fields.length > 0) {
    box.appendChild(promptFormEl(p));
  } else {
    var control = promptInputEl(p);
    if (control.kind === "text") {
      box.appendChild(control.input);
      var submit = document.createElement("div");
      var yes = document.createElement("span");
      yes.className = "chip";
      yes.textContent = "submit";
      yes.addEventListener("click", function () { CK.answerPrompt(p.prompt_id_uuid7, true, control.input.value); CK.removePrompt(p.prompt_id_uuid7); });
      control.input.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter") { ev.preventDefault(); yes.click(); }
      });
      var no = document.createElement("span");
      no.className = "chip";
      no.textContent = "cancel";
      no.addEventListener("click", function () { CK.answerPrompt(p.prompt_id_uuid7, false, ""); CK.removePrompt(p.prompt_id_uuid7); });
      submit.appendChild(yes); submit.appendChild(document.createTextNode(" ")); submit.appendChild(no);
      box.appendChild(submit);
    } else {
      var row = document.createElement("div");
      row.className = "answer-row";
      var yes = document.createElement("span");
      yes.className = "yes";
      yes.textContent = "[y] " + (p.yes_dialog || "Allow");
      yes.addEventListener("click", function () { CK.answerPrompt(p.prompt_id_uuid7, true, ""); CK.removePrompt(p.prompt_id_uuid7); });
      var no = document.createElement("span");
      no.className = "no";
      no.textContent = "[n] " + (p.no_dialog || "Deny");
      no.addEventListener("click", function () { CK.answerPrompt(p.prompt_id_uuid7, false, "n"); CK.removePrompt(p.prompt_id_uuid7); });
      row.appendChild(yes); row.appendChild(no);
      box.appendChild(row);
    }
  }

  // Queue cycling.
  if (CK.prompts.length > 1) {
    var q = document.createElement("div");
    q.className = "muted";
    q.textContent = "prompt " + (idx + 1) + "/" + CK.prompts.length + "  (use < > to cycle)";
    box.appendChild(q);
  }

  el.appendChild(box);
  body.replaceChildren(el);
});

function activePrompt() {
  if (!CK.prompts.length) return null;
  var idx = Math.min(CK.selectedPrompt, CK.prompts.length - 1);
  return CK.prompts[idx];
}

function answerBooleanPrompt(p, accepted) {
  CK.answerPrompt(p.prompt_id_uuid7, accepted, accepted ? "" : "n", {});
  CK.removePrompt(p.prompt_id_uuid7);
}

CK.keys.bind(function (e) {
  if (document.querySelector(".modal-overlay:not(.hidden)")) return false;
  if (!CK.isViewFocused("prompts")) return false;
  if (e.key === "<") { CK.selectedPrompt = Math.max(CK.selectedPrompt - 1, 0); CK.refreshView("prompts"); return true; }
  if (e.key === ">") { CK.selectedPrompt = Math.min(CK.selectedPrompt + 1, CK.prompts.length - 1); CK.refreshView("prompts"); return true; }
  var p = activePrompt();
  if (!p) return false;
  if (Array.isArray(p.fields) && p.fields.length > 0) return false;
  var isText = p.prompt_type === 2 || p.prompt_type === 3;
  if (isText) {
    if (e.key === "Enter") {
      var inp = document.querySelector(".pane.active .prompt-input");
      if (inp) { inp.focus(); return true; }
    }
    return false;
  }
  if (e.key === "y" || e.key === "Y") { answerBooleanPrompt(p, true); return true; }
  if (e.key === "n" || e.key === "N") { answerBooleanPrompt(p, false); return true; }
  if (e.key === "Escape") { answerBooleanPrompt(p, false); return true; }
  return false;
});

CK.on("prompts", function () { CK.refreshView("prompts"); });

// Tick the countdown once a second while prompts are pending, and drop any that
// have passed their deadline (the bridge also expires + broadcasts removal).
setInterval(function () {
  if (!CK.prompts.length) return;
  var now = Date.now();
  var before = CK.prompts.length;
  CK.prompts = CK.prompts.filter(function (p) { return (p.deadline || Infinity) > now; });
  if (before !== CK.prompts.length) {
    if (CK.selectedPrompt >= CK.prompts.length) CK.selectedPrompt = 0;
    CK.emit("prompts");
  } else {
    CK.refreshView("prompts");
  }
}, 1000);
