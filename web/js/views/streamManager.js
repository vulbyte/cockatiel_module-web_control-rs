// stream_manager view: edit + submit the stream title / scheduled start /
// thumbnail via `stream_control`, and show per-adapter apply status.
// Mirrors the TUI window: a dirty in-progress edit is never clobbered by the
// poll, schedules must be local "YYYY-MM-DD HH:MM" (or empty), and Enter submits.

window.CK = window.CK || {};

CK._streamDraft = null;

function smFormatLocal(ms) {
  if (!ms) return "";
  var d = new Date(ms);
  if (isNaN(d.getTime())) return "";
  function p(n) { return (n < 10 ? "0" : "") + n; }
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) +
    " " + p(d.getHours()) + ":" + p(d.getMinutes());
}

function smParseLocal(s) {
  var t = String(s || "").trim();
  if (!t) return 0;
  var m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(t);
  if (!m) return null;
  var y = parseInt(m[1], 10), mo = parseInt(m[2], 10), d = parseInt(m[3], 10);
  var h = parseInt(m[4], 10), mi = parseInt(m[5], 10), se = m[6] ? parseInt(m[6], 10) : 0;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 59) return null;
  var dt = new Date(y, mo - 1, d, h, mi, se);
  if (isNaN(dt.getTime())) return null;
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return dt.getTime();
}

CK.registerView("streamManager", "stream manager", function (body) {
  var el = document.createElement("div");
  el.className = "view";

  var sc = CK.state.streamSchedule || {};
  var rev = typeof sc.revision === "number" ? sc.revision : 0;
  if (!CK._streamDraft) {
    CK._streamDraft = { revision: -1, title: "", start: "", thumb: "", dirty: false, error: null };
  }
  var draft = CK._streamDraft;
  if (!draft.dirty && draft.revision !== rev) {
    draft.title = sc.title || "";
    draft.start = smFormatLocal(sc.scheduled_start_ms);
    draft.thumb = sc.thumbnail_path || "";
    draft.revision = rev;
    draft.error = null;
  }

  var box = document.createElement("div");
  box.className = "prompt-box";

  var title = document.createElement("input");
  title.className = "prompt-input";
  title.placeholder = "title";
  title.value = draft.title;
  title.addEventListener("input", function () { draft.title = title.value; draft.dirty = true; });

  var start = document.createElement("input");
  start.className = "prompt-input";
  start.placeholder = "start (YYYY-MM-DD HH:MM)";
  start.value = draft.start;
  start.addEventListener("input", function () { draft.start = start.value; draft.dirty = true; });

  var thumb = document.createElement("input");
  thumb.className = "prompt-input";
  thumb.placeholder = "thumbnail path";
  thumb.value = draft.thumb;
  thumb.addEventListener("input", function () { draft.thumb = thumb.value; draft.dirty = true; });

  function submit() {
    var ms = smParseLocal(draft.start);
    if (ms === null) {
      draft.error = "start must be 'YYYY-MM-DD HH:MM' (local) or empty";
      renderError();
      return;
    }
    draft.error = null;
    draft.dirty = false;
    CK.query("stream_control", {
      title: draft.title,
      scheduled_start_ms: ms,
      thumbnail_path: draft.thumb
    });
    if (typeof renderError === "function") renderError();
  }

  [title, start, thumb].forEach(function (inp) {
    inp.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); submit(); }
    });
  });

  var submitChip = document.createElement("span");
  submitChip.className = "chip";
  submitChip.textContent = "submit";
  submitChip.title = "send stream_control (Enter)";
  submitChip.addEventListener("click", submit);

  var clearChip = document.createElement("span");
  clearChip.className = "chip";
  clearChip.textContent = "clear";
  clearChip.title = "clear the three fields";
  clearChip.addEventListener("click", function () {
    draft.title = ""; draft.start = ""; draft.thumb = ""; draft.dirty = true; draft.error = null;
    CK.refreshView("streamManager");
  });

  box.appendChild(document.createTextNode("title"));
  box.appendChild(title);
  box.appendChild(document.createTextNode("start"));
  box.appendChild(start);
  box.appendChild(document.createTextNode("thumbnail"));
  box.appendChild(thumb);
  var actions = document.createElement("div");
  actions.className = "modal-row";
  actions.appendChild(submitChip);
  actions.appendChild(clearChip);
  box.appendChild(actions);

  var errEl = document.createElement("div");
  errEl.className = "config-error error";
  errEl.textContent = draft.error || "";
  box.appendChild(errEl);
  function renderError() { errEl.textContent = draft.error || ""; }

  // Engine readout: the current stored control (revision + values).
  var eng = document.createElement("div");
  eng.className = "muted";
  eng.style.marginTop = "0.5rem";
  eng.textContent = "engine: rev " + rev +
    "  title=" + (sc.title ? JSON.stringify(sc.title) : "—") +
    "  start=" + (sc.scheduled_start_ms ? smFormatLocal(sc.scheduled_start_ms) : "none") +
    (draft.dirty ? "  (unsaved edits)" : "");
  box.appendChild(eng);

  // Per-adapter apply status.
  if (sc.statuses && sc.statuses.length) {
    var head = document.createElement("div");
    head.className = "muted";
    head.textContent = "adapter apply status";
    box.appendChild(head);
    sc.statuses.forEach(function (st) {
      var row = document.createElement("div");
      row.innerHTML =
        '<span class="badge ' + (st.ok ? "ok" : "err") + '">' + (st.ok ? "ok" : "FAIL") + "</span> " +
        CK.escapeHtml(st.platform) + " " + CK.escapeHtml(st.message || "");
      box.appendChild(row);
    });
  }

  el.appendChild(box);
  body.replaceChildren(el);
});

CK.on("streamManager", function () {
  // Never clobber an in-progress edit (or rebuild the DOM under a focused
  // field) on a poll tick.
  var draft = CK._streamDraft;
  if (draft && draft.dirty) return;
  var active = document.activeElement;
  if (active && active.tagName === "INPUT" && active.closest && active.closest(".pane-body")) return;
  CK.refreshView("streamManager");
});
