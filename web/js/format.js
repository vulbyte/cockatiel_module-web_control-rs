// Formatting helpers. No framework; adds to the global CK namespace.

window.CK = window.CK || {};

// Minimal pre-load fallback only. The real ladder + palette come from the
// bridge's `/rank_chart.json` (see CK.loadRankChart) on startup and on a short
// poll, so streamers can edit the chart without reloading the page.
CK.RANK_TIERS = [
  { name: "granite", min: 0.0, color: "#696969" }
];

// Fallback palettes: used before the chart loads and for any key the chart
// omits, so a partial/missing chart never blanks a rendered color.
CK.FALLBACK_ROLE_COLORS = {
  user: "#808080", sponsor: "#22c55e", mod: "#3b82f6",
  admin: "#ff00ff", owner: "#ff0000"
};
CK.FALLBACK_SEMVER_COLORS = {
  major: "#ffa8a8", minor: "#a8e6a8", patch: "#a8c0ff"
};
CK.FALLBACK_TIME_COLORS = {
  fast: "#3b82f6", good: "#22c55e", warn: "#eab308", slow: "#ef4444"
};
CK.FALLBACK_STATUS_COLORS = {
  online: "#22c55e", connected: "#22c55e", starting: "#eab308",
  building: "#779ecb", restarting: "#eab308", offline: "#3a3a3a",
  stopped: "#eab308", disconnected: "#eab308", error: "#f87171",
  crashed: "#ef4444"
};
CK.FALLBACK_PLATFORM_COLORS = {
  twitch: "#9146ff", youtube: "#ff0000", kick: "#53fc18",
  discord: "#5865f2", picarto: "#35a774", default: "#8b8b90"
};

CK.ROLE_COLORS = mergeColors(CK.FALLBACK_ROLE_COLORS);
CK.SEMVER_COLORS = mergeColors(CK.FALLBACK_SEMVER_COLORS);
CK.TIME_COLORS = mergeColors(CK.FALLBACK_TIME_COLORS);
CK.STATUS_COLORS = mergeColors(CK.FALLBACK_STATUS_COLORS);
CK.PLATFORM_COLORS = mergeColors(CK.FALLBACK_PLATFORM_COLORS);

CK.chart = { tiers: CK.RANK_TIERS };
CK.chartRev = 0;
CK._chartSig = null;

function cloneMap(m) {
  var out = {};
  Object.keys(m).forEach(function (k) { out[k] = m[k]; });
  return out;
}

function mergeColors(base, extra) {
  var out = cloneMap(base);
  if (extra && typeof extra === "object") {
    Object.keys(extra).forEach(function (k) {
      if (typeof extra[k] === "string" && extra[k]) out[k] = extra[k];
    });
  }
  return out;
}

function sortedTiers() {
  var tiers = (CK.chart && Array.isArray(CK.chart.tiers) && CK.chart.tiers.length)
    ? CK.chart.tiers
    : CK.RANK_TIERS;
  return tiers.slice().sort(function (a, b) { return a.min - b.min; });
}

// Merge a fetched chart into the live palette. Invalid entries are ignored; a
// chart with no usable tiers keeps the fallback ladder.
CK.applyRankChart = function (chart) {
  var tiers = [];
  if (chart && Array.isArray(chart.tiers)) {
    chart.tiers.forEach(function (t) {
      if (!t || typeof t.name !== "string" || typeof t.min !== "number" || !isFinite(t.min)) return;
      tiers.push({
        name: t.name,
        min: t.min,
        color: typeof t.color === "string" ? t.color : ""
      });
    });
    tiers.sort(function (a, b) { return a.min - b.min; });
  }
  CK.chart = { tiers: tiers.length ? tiers : CK.RANK_TIERS };
  if (chart && typeof chart === "object") CK.chart.raw = chart;
  CK.ROLE_COLORS = mergeColors(CK.FALLBACK_ROLE_COLORS, chart && chart.roles);
  CK.SEMVER_COLORS = mergeColors(CK.FALLBACK_SEMVER_COLORS, chart && chart.semver);
  CK.TIME_COLORS = mergeColors(CK.FALLBACK_TIME_COLORS, chart && chart.time);
  CK.STATUS_COLORS = mergeColors(CK.FALLBACK_STATUS_COLORS, chart && chart.status);
  CK.PLATFORM_COLORS = mergeColors(CK.FALLBACK_PLATFORM_COLORS, chart && chart.platforms);
};

// Fetch the chart and refresh dependent views only when its contents change.
// Failures are swallowed: the last good chart (or the fallback) stays in use.
CK.loadRankChart = function () {
  return fetch("/rank_chart.json", { cache: "no-store" })
    .then(function (r) {
      if (!r.ok) throw new Error("rank_chart " + r.status);
      return r.json();
    })
    .then(function (chart) {
      if (!chart || typeof chart !== "object") return null;
      var sig = JSON.stringify(chart);
      if (sig === CK._chartSig) return chart;
      CK._chartSig = sig;
      CK.applyRankChart(chart);
      CK.chartRev++;
      CK.emit("chart");
      return chart;
    })
    .catch(function () { return null; });
};

CK.rankTier = function (rank) {
  var tiers = sortedTiers();
  var name = tiers.length ? tiers[0].name : "granite";
  for (var i = 0; i < tiers.length; i++) {
    if (rank >= tiers[i].min) name = tiers[i].name;
  }
  return name;
};

CK.rankColor = function (rank) {
  var tiers = sortedTiers();
  var color = tiers.length ? tiers[0].color : "#696969";
  for (var i = 0; i < tiers.length; i++) {
    if (rank >= tiers[i].min) color = tiers[i].color || color;
  }
  return color || "#696969";
};

// Time-band color for an average MS figure (same thresholds as the TUI).
CK.timeColor = function (ms) {
  if (typeof ms !== "number" || !isFinite(ms)) return "";
  var band = ms < 6 ? "fast" : ms < 15 ? "good" : ms < 100 ? "warn" : "slow";
  return (CK.TIME_COLORS && CK.TIME_COLORS[band]) || "";
};

CK.statusColor = function (status) {
  return (CK.STATUS_COLORS && CK.STATUS_COLORS[status]) || "";
};

// Render `major.minor.patch` with each numeric part tinted from the chart.
CK.semverHtml = function (version) {
  if (version == null || version === "") return "";
  var names = ["major", "minor", "patch"];
  return String(version).split(".").map(function (part, i) {
    var esc = CK.escapeHtml(part);
    var color = names[i] ? CK.SEMVER_COLORS[names[i]] : "";
    return color ? '<span style="color:' + CK.escapeHtml(color) + '">' + esc + "</span>" : esc;
  }).join(".");
};

CK.fmtBytes = function (n) {
  if (n == null) return "—";
  var units = ["B", "KB", "MB", "GB", "TB"];
  var v = n, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return (i === 0 ? v : v.toFixed(1)) + " " + units[i];
};

CK.fmtMs = function (ms) {
  if (ms == null) return "—";
  if (ms < 1) return "<1ms";
  return ms.toFixed(1) + "ms";
};

CK.fmtDur = function (secs) {
  if (secs == null) return "—";
  secs = Math.round(secs);
  if (secs < 60) return secs + "s";
  if (secs < 3600) return Math.floor(secs / 60) + "m";
  if (secs < 86400) return Math.floor(secs / 3600) + "h";
  return Math.floor(secs / 86400) + "d";
};

CK.fmtAge = function (ms) {
  return CK.fmtDur((Date.now() - ms) / 1000);
};

CK.statusClass = function (status) {
  switch (status) {
    case "connected": return "ok";
    case "error":
    case "crashed":
    case "startup failed": return "err";
    case "building":
    case "starting":
    case "restarting":
    case "waiting for prompt": return "warn";
    case "offline":
    case "disconnected":
    case "stopped": return "dim";
    default: return "dim";
  }
};

CK.escapeHtml = function (s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
};
