// Theme system: apply a CSS theme from ./styles via a <link>, first-run picker
// with hover preview, a "could not load" fallback, and a browsable explorer.

window.CK = window.CK || {};

CK.THEME_KEY = "cockatiel.web-control.theme.v4";
CK.THEME_SEEN_KEY = "cockatiel.web-control.theme.seen.v4";
CK.savedTheme = null;     // persisted file name (or null = modern default)
CK.currentTheme = null;   // currently applied

// Built-in themes, used as a fallback when GET /themes is unavailable (e.g. an
// older bridge binary). Custom themes still require the endpoint.
CK.BUILTIN_THEMES = [
  "modern-terminal.css",
  "lycan.css",
  "high-contrast.css",
  "kawaii-pink.css",
  "redlight-district.css",
  "light.css",
  "custom_theme_template.css"
];

// Remove every applied theme stylesheet (a full "unload").
CK.clearThemeLinks = function () {
  document.querySelectorAll("link.ck-theme-link").forEach(function (n) { n.remove(); });
  var legacy = document.getElementById("ck-theme");
  if (legacy) legacy.remove();
};

// Apply (or preview) a theme by fully UNLOADING the current theme link(s) and
// loading a fresh one. `opts.persist` (default true) saves the choice.
// Theme files live under /styles/ (served by the bridge).
CK.applyTheme = function (file, opts) {
  opts = opts || {};
  var persist = opts.persist !== false;
  CK.clearThemeLinks();
  if (!file) {
    CK.currentTheme = null;
    if (persist) {
      CK.savedTheme = null;
      try { localStorage.removeItem(CK.THEME_KEY); } catch (e) {}
      CK.persistTheme("");
    }
    if (opts.cb) opts.cb(true);
    return;
  }
  var name = file.indexOf(".css") < 0 ? file + ".css" : file;
  var el = document.createElement("link");
  el.className = "ck-theme-link";
  el.rel = "stylesheet";
  var done = false;
  el.onload = function () {
    if (done) return; done = true;
    CK.currentTheme = name;
    if (persist) {
      CK.savedTheme = name;
      try { localStorage.setItem(CK.THEME_KEY, name); } catch (e) {}
      CK.persistTheme(name);
    }
    if (opts.cb) opts.cb(true);
  };
  el.onerror = function () {
    if (done) return; done = true;
    if (el.parentNode) el.remove();
    if (window.console && console.warn) console.warn("[theme] failed to load /styles/" + name);
    if (opts.cb) opts.cb(false);
  };
  el.href = "/styles/" + name + "?t=" + Date.now();
  document.head.appendChild(el);
};

/// Persist the chosen theme into the module config file (via the bridge), so the
/// served HTML injects it on the next load. Empty string = the default theme.
CK.persistTheme = function (name) {
  try {
    fetch("/theme", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme: name })
    }).catch(function () {});
  } catch (e) {}
};

CK.loadThemes = function (cb) {
  fetch("/themes", { cache: "no-store" })
    .then(function (r) { return r.ok ? r.json() : []; })
    .then(function (list) {
      list = Array.isArray(list) ? list : [];
      if (window.console && console.log) console.log("[theme] /themes ->", list);
      cb(list);
    })
    .catch(function (e) {
      if (window.console && console.warn) console.warn("[theme] /themes fetch failed:", e);
      cb([]);
    });
};

function clearOverlay() {
  var ov = document.getElementById("theme-modal");
  if (ov) ov.remove();
}

// The theme picker. `opts.firstRun` hides the "cancel" affordance hint and marks
// the one-time popup as seen on dismiss.
CK.showThemePicker = function (opts) {
  opts = opts || {};
  clearOverlay();
  var ov = document.createElement("div");
  ov.className = "modal-overlay";
  ov.id = "theme-modal";
  var box = document.createElement("div");
  box.className = "modal-box";
  box.style.maxHeight = "80vh";
  box.style.overflowY = "auto";
  box.innerHTML =
    "<h2>choose a theme</h2>" +
    '<p class="hint">hover to preview · click to choose' +
    (opts.firstRun ? "" : ' · add custom themes to <code>./styles</code>') + "</p>";
  var list = document.createElement("div");
  list.className = "theme-list";
  box.appendChild(list);
  var row = document.createElement("div");
  row.className = "modal-row";
  var defBtn = document.createElement("button");
  defBtn.className = "btn";
  defBtn.textContent = "keep default (modern terminal)";
  row.appendChild(defBtn);
  box.appendChild(row);

  var saved = CK.savedTheme;
  var chosen = false; // set once the operator commits, so a stray mouseleave can't undo it
  function revert() { if (chosen) return; CK.applyTheme(saved, { persist: false }); }

  CK.loadThemes(function (themes) {
    var usingFallback = false;
    if (!themes.length) {
      themes = CK.BUILTIN_THEMES.slice();
      usingFallback = true;
    }
    if (usingFallback) {
      var note = document.createElement("p");
      note.className = "hint";
      note.textContent = "(couldn't list ./styles — showing built-ins; custom themes need the bridge's /themes route)";
      list.appendChild(note);
    }
    themes.forEach(function (file) {
      var item = document.createElement("div");
      item.className = "theme-item";
      item.textContent = file.replace(/\.css$/, "");
      if (file === saved) item.classList.add("sel");
      item.addEventListener("mouseenter", function () { if (!chosen) CK.applyTheme(file, { persist: false }); });
      item.addEventListener("click", function () {
        chosen = true;
        saved = file;
        CK.markThemeSeen();
        CK.applyTheme(file, { persist: true, cb: function (ok) { if (!ok) CK.themeLoadFailed(); } });
        clearOverlay();
      });
      list.appendChild(item);
    });
    list.addEventListener("mouseleave", revert);
  });

  defBtn.addEventListener("click", function () {
    chosen = true;
    CK.markThemeSeen();
    CK.applyTheme(null, { persist: true });
    clearOverlay();
  });

  // Dismissing reverts any preview and marks the popup seen.
  ov.addEventListener("mousedown", function (e) {
    if (e.target === ov) { revert(); CK.markThemeSeen(); clearOverlay(); }
  });

  ov.appendChild(box);
  document.getElementById("overlay-root").appendChild(ov);

  // Esc closes + reverts.
  var onEsc = function (e) {
    if (e.key === "Escape") { revert(); CK.markThemeSeen(); clearOverlay(); document.removeEventListener("keydown", onEsc); }
  };
  document.addEventListener("keydown", onEsc);
};

CK.markThemeSeen = function () {
  try { localStorage.setItem(CK.THEME_SEEN_KEY, "1"); } catch (e) {}
};

CK.themeLoadFailed = function () {
  clearOverlay();
  var ov = document.createElement("div");
  ov.className = "modal-overlay";
  ov.id = "theme-modal";
  ov.innerHTML =
    '<div class="modal-box">' +
    "<h2>theme could not be loaded</h2>" +
    "<p>Would you like to choose a built in theme?</p>" +
    '<div class="modal-row">' +
    '<button class="btn" data-t="y">yes</button>' +
    '<button class="btn" data-t="n">no</button>' +
    "</div></div>";
  document.getElementById("overlay-root").appendChild(ov);
  ov.querySelector('[data-t="y"]').addEventListener("click", function () {
    removeThemeOverlayAndPicker();
    CK.showThemePicker({ firstRun: false });
  });
  ov.querySelector('[data-t="n"]').addEventListener("click", function () {
    removeThemeOverlayAndPicker();
    CK.applyTheme(null, { persist: true });
  });
};

function removeThemeOverlayAndPicker() {
  var ov = document.getElementById("theme-modal");
  if (ov) ov.remove();
}

// Called once at boot. The configured theme is injected into the page (the
// bridge writes it to web_control_config.json); localStorage is only a fallback
// for file:// / off-bridge use.
CK.initTheme = function () {
  // Dev mode: forget the browser-side theme choice so every run is fresh.
  if (window.CK_INJECTED && window.CK_INJECTED.dev) {
    try {
      localStorage.removeItem(CK.THEME_KEY);
      localStorage.removeItem(CK.THEME_SEEN_KEY);
    } catch (e) {}
  }
  var cfg = (window.CK_INJECTED && (window.CK_INJECTED.theme || "")).toString().trim();
  var ls = "";
  try { ls = localStorage.getItem(CK.THEME_KEY) || ""; } catch (e) {}
  var chosen = cfg || ls || "";
  CK.savedTheme = chosen || null;

  var seen = false;
  try { seen = localStorage.getItem(CK.THEME_SEEN_KEY) === "1"; } catch (e) {}

  if (chosen) {
    CK.applyTheme(chosen, {
      persist: false,
      cb: function (ok) { if (!ok) CK.themeLoadFailed(); }
    });
  } else if (!seen) {
    // One-time startup popup.
    CK.showThemePicker({ firstRun: true });
  }
};
