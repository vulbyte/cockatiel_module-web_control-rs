// engine_graph view. Two modes share the pane:
//   * "messages" — stacked per-platform message chart with platform toggles and
//     a client-side time-window preset ladder (within the bridge's 16h domain).
//   * "metrics"  — a `stats_chart` line chart with metric / source / window
//     selectors fed by `stats_metrics` (phase D2).

window.CK = window.CK || {};

CK.hiddenPlatforms = {};   // platform -> true when hidden
CK.chartWindowSecs = 16 * 3600;

CK.CHART_PRESETS = [
  ["5m", 5 * 60], ["30m", 30 * 60], ["1h", 3600], ["4h", 4 * 3600],
  ["8h", 8 * 3600], ["16h", 16 * 3600]
];

// ── metrics mode state ────────────────────────────────────────────────
CK.graphMode = "messages";                 // "messages" | "metrics"
CK.metricsSel = { metric: null, source: "", windowSecs: 3600, buckets: 120 };
CK.METRIC_WINDOWS = [
  ["5m", 5 * 60], ["1h", 3600], ["6h", 6 * 3600], ["24h", 24 * 3600]
];
CK._metricsReq = false;        // stats_metrics in flight / attempted
CK._metricsReqKey = null;      // stats_chart request key in flight

function windowedBuckets(chartData) {
  if (!chartData.length) return [];
  var buckets = chartData.slice().sort(function (a, b) { return a.timestamp - b.timestamp; });
  var maxTs = CK.state.chartEndMs || buckets[buckets.length - 1].timestamp;
  var cutoff = maxTs - CK.chartWindowSecs * 1000;
  return buckets.filter(function (b) { return b.timestamp >= cutoff; });
}

function metricsChartKey(s) {
  return s.metric + "|" + (s.source || "") + "|" + s.windowSecs + "|" + s.buckets;
}

// Fetch `stats_chart` for the current selection unless it is already loaded or
// already in flight (guards re-render loops).
function ensureMetricsChart() {
  var s = CK.metricsSel;
  if (!s.metric) return;
  var key = metricsChartKey(s);
  if (CK.state.metricsCharts[key] || CK._metricsReqKey === key) return;
  CK._metricsReqKey = key;
  var payload = { metric: s.metric, window_secs: s.windowSecs, buckets: s.buckets };
  if (s.source) payload.source = s.source;
  CK.query("stats_chart", payload);
}

function ensureMetricsList() {
  if (CK.state.metricsLoaded || CK._metricsReq) return;
  CK._metricsReq = true;
  CK.query("stats_metrics", null);
}

// ── view ──────────────────────────────────────────────────────────────
CK.registerView("graph", "message chart", function (body) {
  var el = document.createElement("div");
  el.className = "view";

  var toolbar = document.createElement("div");
  toolbar.className = "chart-toolbar";

  function chip(label, on, fn, title) {
    var c = document.createElement("span");
    c.className = "chip" + (on ? " on" : "");
    c.textContent = label;
    if (title) c.title = title;
    c.addEventListener("click", fn);
    toolbar.appendChild(c);
  }

  function modeChip(mode, label) {
    chip(label, CK.graphMode === mode, function () {
      if (CK.graphMode === mode) return;
      CK.graphMode = mode;
      CK.refreshView("graph");
    }, "show " + label);
  }
  modeChip("messages", "messages");
  modeChip("metrics", "metrics");

  var sep = document.createElement("span");
  sep.className = "muted";
  sep.textContent = "·";
  toolbar.appendChild(sep);

  var metricsMode = CK.graphMode === "metrics";

  if (!metricsMode) {
    var platforms = CK.chartPlatforms(CK.state.chartData);
    platforms.forEach(function (p) {
      var c = document.createElement("span");
      c.className = "chip" + (CK.hiddenPlatforms[p] ? "" : " on");
      c.style.borderColor = CK.platformColor(p);
      c.textContent = (CK.hiddenPlatforms[p] ? "[ ] " : "[✓] ") + p;
      c.addEventListener("click", function () {
        CK.hiddenPlatforms[p] = !CK.hiddenPlatforms[p];
        CK.refreshView("graph");
      });
      toolbar.appendChild(c);
    });

    var win = document.createElement("span");
    win.className = "chip";
    var label = "";
    CK.CHART_PRESETS.forEach(function (pr) { if (pr[1] === CK.chartWindowSecs) label = pr[0]; });
    win.textContent = "win [" + (label || "16h") + "]";
    toolbar.appendChild(win);
  } else {
    ensureMetricsList();
    var list = CK.state.metricsList || [];
    if (list.length) {
      if (!CK.metricsSel.metric || !list.some(function (m) { return m.metric === CK.metricsSel.metric; })) {
        CK.metricsSel.metric = list[0].metric;
      }

      var mlbl = document.createElement("span");
      mlbl.className = "muted";
      mlbl.textContent = "metric";
      toolbar.appendChild(mlbl);

      var msel = document.createElement("select");
      msel.className = "metrics-select";
      var cur = null;
      list.forEach(function (m) {
        var o = document.createElement("option");
        o.value = m.metric;
        o.textContent = m.metric + " (" + (m.samples || 0) + ")";
        if (m.metric === CK.metricsSel.metric) cur = m;
        msel.appendChild(o);
      });
      msel.value = CK.metricsSel.metric;
      msel.addEventListener("change", function () {
        CK.metricsSel.metric = msel.value;
        CK.metricsSel.source = "";
        CK._metricsReqKey = null;
        CK.refreshView("graph");
      });
      toolbar.appendChild(msel);

      var slbl = document.createElement("span");
      slbl.className = "muted";
      slbl.textContent = "source";
      toolbar.appendChild(slbl);

      var sinp = document.createElement("input");
      sinp.className = "metrics-source";
      sinp.type = "text";
      sinp.placeholder = "all" + (cur && cur.sources ? " (" + cur.sources + ")" : "");
      sinp.value = CK.metricsSel.source || "";
      sinp.addEventListener("change", function () {
        CK.metricsSel.source = sinp.value.trim();
        CK._metricsReqKey = null;
        CK.refreshView("graph");
      });
      toolbar.appendChild(sinp);

      CK.METRIC_WINDOWS.forEach(function (pr) {
        chip(pr[0], CK.metricsSel.windowSecs === pr[1], function () {
          CK.metricsSel.windowSecs = pr[1];
          CK._metricsReqKey = null;
          CK.refreshView("graph");
        }, "window " + pr[0]);
      });

      chip("refresh", false, function () {
        CK._metricsReq = false;
        CK._metricsReqKey = null;
        CK.state.metricsLoaded = false;
        delete CK.state.metricsCharts[metricsChartKey(CK.metricsSel)];
        CK.query("stats_metrics", null);
        ensureMetricsChart();
      }, "re-fetch metrics");
    } else {
      var none = document.createElement("span");
      none.className = "muted";
      none.textContent = CK.state.metricsError ? "metrics error" : "no metrics";
      toolbar.appendChild(none);
      chip("retry", false, function () {
        CK._metricsReq = false;
        CK.state.metricsLoaded = false;
        CK.query("stats_metrics", null);
        CK.refreshView("graph");
      }, "retry fetching metrics");
    }
  }

  el.appendChild(toolbar);

  if (metricsMode) {
    ensureMetricsChart();
    if (CK.state.metricsError) {
      var e1 = document.createElement("div");
      e1.className = "error";
      e1.style.padding = "0.25rem 0.5rem";
      e1.textContent = CK.state.metricsError;
      el.appendChild(e1);
    }
    if (CK.state.metricsChartError) {
      var e2 = document.createElement("div");
      e2.className = "error";
      e2.style.padding = "0.25rem 0.5rem";
      e2.textContent = CK.state.metricsChartError;
      el.appendChild(e2);
    }
  }

  var canvas = document.createElement("canvas");
  canvas.className = "chart";
  var wrap = document.createElement("div");
  wrap.style.flex = "1";
  wrap.style.minHeight = "0";
  wrap.style.padding = "0.25rem";
  wrap.appendChild(canvas);
  el.appendChild(wrap);

  body.replaceChildren(el);

  var draw = function () {
    if (CK.graphMode === "metrics") {
      var chart = CK.state.metricsCharts[metricsChartKey(CK.metricsSel)] || CK.state.metricsChart;
      CK.drawMetricChart(canvas, chart);
      return;
    }
    var visible = {};
    platforms.forEach(function (p) { visible[p] = !CK.hiddenPlatforms[p]; });
    CK.drawChart(canvas, windowedBuckets(CK.state.chartData), visible, 0, 0);
  };

  // Draw after layout, then keep the canvas correct when the pane resizes
  // (fixes the empty-space-until-resize gap).
  requestAnimationFrame(draw);
  if (CK._chartRO) CK._chartRO.disconnect();
  if (window.ResizeObserver) {
    CK._chartRO = new ResizeObserver(function () { draw(); });
    CK._chartRO.observe(wrap);
  } else {
    CK._chartRO = null;
    window.addEventListener("resize", draw);
  }
});

CK.on("graph", function () {
  var a = document.activeElement;
  if (a && a.tagName === "INPUT" && a.closest && a.closest(".pane-body")) return;
  CK.refreshView("graph");
});
CK.on("status", function () { CK.refreshView("graph"); });

// Preset cycling via [ and ] (message mode only).
CK.keys.bind(function (e) {
  if (!CK.isViewFocused("graph")) return false;
  if (CK.graphMode === "metrics") {
    var max = -1;
    CK.METRIC_WINDOWS.forEach(function (pr, i) { if (pr[1] === CK.metricsSel.windowSecs) max = i; });
    if (e.key === "[") {
      var pi = (max - 1 + CK.METRIC_WINDOWS.length) % CK.METRIC_WINDOWS.length;
      CK.metricsSel.windowSecs = CK.METRIC_WINDOWS[pi][1];
      CK._metricsReqKey = null;
      CK.refreshView("graph");
      return true;
    }
    if (e.key === "]") {
      var ni = (max + 1) % CK.METRIC_WINDOWS.length;
      CK.metricsSel.windowSecs = CK.METRIC_WINDOWS[ni][1];
      CK._metricsReqKey = null;
      CK.refreshView("graph");
      return true;
    }
    return false;
  }
  var idx = -1;
  CK.CHART_PRESETS.forEach(function (pr, i) { if (pr[1] === CK.chartWindowSecs) idx = i; });
  if (e.key === "[") { CK.chartWindowSecs = CK.CHART_PRESETS[(idx - 1 + CK.CHART_PRESETS.length) % CK.CHART_PRESETS.length][1]; CK.refreshView("graph"); return true; }
  if (e.key === "]") { CK.chartWindowSecs = CK.CHART_PRESETS[(idx + 1) % CK.CHART_PRESETS.length][1]; CK.refreshView("graph"); return true; }
  return false;
});
