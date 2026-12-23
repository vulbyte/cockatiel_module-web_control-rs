// Canvas stacked-bar chart renderer (port of the TUI's chart window drawing).
// Pure: takes data + visibility and draws; the graph view owns the toolbar.

window.CK = window.CK || {};

// Platform colors come from the served `rank_chart.json` (format.js owns the
// live map). Keep a minimal fallback only if that file was not loaded first.
CK.PLATFORM_COLORS = CK.PLATFORM_COLORS || {
  twitch: "#9146ff",
  youtube: "#ff0000",
  kick: "#53fc18",
  discord: "#5865f2",
  default: "#8b8b90"
};

CK.platformColor = function (platform) {
  var colors = CK.PLATFORM_COLORS || {};
  return colors[platform] || colors.default || "#8b8b90";
};

// All platforms present in the chart data, sorted alphabetically.
CK.chartPlatforms = function (chartData) {
  var set = {};
  chartData.forEach(function (b) {
    Object.keys(b.counts || {}).forEach(function (p) { set[p] = true; });
  });
  return Object.keys(set).sort();
};

// CSS color helper: read a theme variable, falling back to a static color.
function cssVar(name, fallback) {
  try {
    var v = getComputedStyle(document.documentElement).getPropertyValue(name);
    return (v && v.trim()) || fallback;
  } catch (e) { return fallback; }
}

// Draw a metric time series. `chart` is a `stats_chart` blob. `avg` is the
// primary line; `max` is drawn as a faint secondary line. Empty windows show
// a "no data in window" hint rather than an empty axis.
CK.drawMetricChart = function (canvas, chart) {
  var dpr = window.devicePixelRatio || 1;
  var w = canvas.clientWidth, h = canvas.clientHeight;
  if (w === 0 || h === 0) return;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  var ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  var series = (chart && Array.isArray(chart.series)) ? chart.series.slice() : [];
  if (!series.length) {
    ctx.fillStyle = "#7a7a82";
    ctx.fillText("no data in window", 8, h / 2);
    return;
  }
  series.sort(function (a, b) { return a.bucket - b.bucket; });

  var padL = 4, padR = 4, padT = 6, padB = 6;
  var plotW = Math.max(1, w - padL - padR);
  var plotH = Math.max(1, h - padT - padB);
  var baseY = padT + plotH;

  var start = (typeof chart.start_ms === "number") ? chart.start_ms : series[0].t_ms;
  var bucketMs = chart.bucket_ms > 0 ? chart.bucket_ms : 1;
  var nBuckets = chart.buckets > 0 ? chart.buckets : series.length;
  var end = start + bucketMs * nBuckets;

  var yMax = 0;
  series.forEach(function (p) {
    var m = (typeof p.max === "number") ? p.max : p.avg;
    if (typeof m === "number" && m > yMax) yMax = m;
  });
  if (!(yMax > 0)) yMax = 1;

  function px(t) { return padL + ((t - start) / (end - start || 1)) * plotW; }
  function py(v) { return baseY - (v / yMax) * plotH; }

  // Axis baseline.
  ctx.fillStyle = cssVar("--color-border", "#4a4a52");
  ctx.fillRect(padL, baseY, plotW, 1);

  function line(field, color, width, alpha) {
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.globalAlpha = alpha;
    var started = false;
    series.forEach(function (p) {
      var v = p[field];
      if (typeof v !== "number" || !isFinite(v)) { started = false; return; }
      var x = px(p.t_ms != null ? p.t_ms : (start + p.bucket * bucketMs));
      var y = py(v);
      if (!started) { ctx.moveTo(x, y); started = true; }
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  var accent = cssVar("--color-accent", "#61afef");
  line("max", accent, 1, 0.3);
  line("avg", accent, 1.5, 1);

  // Latest value label.
  var last = series[series.length - 1];
  var lastV = (last && typeof last.avg === "number") ? last.avg : null;
  if (lastV != null) {
    ctx.fillStyle = "#9a9aa2";
    ctx.font = "10px monospace";
    ctx.fillText("last " + formatMetric(lastV), padL + 4, padT + 10);
  }
};

function formatMetric(v) {
  if (v == null || !isFinite(v)) return "—";
  if (Math.abs(v) >= 100) return v.toFixed(0);
  if (Math.abs(v) >= 1) return v.toFixed(2);
  return v.toFixed(3);
}

// Draw the chart. `visible` is the set of platforms to include (hidden omitted).
CK.drawChart = function (canvas, chartData, visible, startMs, endMs) {
  var dpr = window.devicePixelRatio || 1;
  var w = canvas.clientWidth, h = canvas.clientHeight;
  if (w === 0 || h === 0) return;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  var ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  if (!chartData.length) {
    ctx.fillStyle = "#7a7a82";
    ctx.fillText("no data yet", 8, h / 2);
    return;
  }

  // Buckets sorted by timestamp.
  var buckets = chartData.slice().sort(function (a, b) { return a.timestamp - b.timestamp; });
  var platforms = CK.chartPlatforms(chartData).filter(function (p) { return visible[p]; });

  // Max total per bucket for scaling.
  var maxTotal = 0;
  buckets.forEach(function (b) {
    var total = 0;
    platforms.forEach(function (p) { total += (b.counts[p] || 0); });
    if (total > maxTotal) maxTotal = total;
  });

  var colW = w / buckets.length;
  var baseY = h - 2;

  buckets.forEach(function (b, i) {
    var x = i * colW;
    var y = baseY;
    platforms.forEach(function (p) {
      var n = b.counts[p] || 0;
      if (!n) return;
      var hgt = maxTotal ? (n / maxTotal) * (h - 8) : 0;
      y -= hgt;
      ctx.fillStyle = CK.platformColor(p);
      ctx.fillRect(x + 1, y, colW - 2, hgt);
    });
  });

  // Axis line.
  ctx.fillStyle = "#4a4a52";
  ctx.fillRect(0, baseY, w, 1);
};
