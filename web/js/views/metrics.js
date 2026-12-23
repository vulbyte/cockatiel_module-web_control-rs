// Dedicated metrics viewer. Lists every metric in the engine's stats DB
// (`stats_metrics`) with its latest value / sources / samples / age, and draws
// the selected metric's bucketed time series (`stats_chart`) below the list.
// Requests fire only when the selection (metric/source/window) changes or on an
// explicit refresh — never on a plain re-render.

window.CK = window.CK || {};

CK.metricsViewSel = { metric: null, source: "", windowSecs: 3600, buckets: 60 };
CK._mvListReq = false;     // stats_metrics request in flight / attempted
CK._mvChartKey = null;     // stats_chart request key in flight

function mvChartKey(s) {
  return s.metric + "|" + (s.source || "") + "|" + s.windowSecs + "|" + s.buckets;
}

function mvEnsureList() {
  if (!CK.state.connected) return;
  if (CK.state.metricsLoaded || CK._mvListReq) return;
  CK._mvListReq = true;
  CK.query("stats_metrics", null);
}

function mvEnsureChart() {
  var s = CK.metricsViewSel;
  if (!s.metric || !CK.state.connected) return;
  var key = mvChartKey(s);
  if (CK.state.metricsCharts[key] || CK._mvChartKey === key) return;
  CK._mvChartKey = key;
  var payload = { metric: s.metric, window_secs: s.windowSecs, buckets: s.buckets };
  if (s.source) payload.source = s.source;
  CK.query("stats_chart", payload);
}

// Light formatting: raw-ish for large figures, more precision for small ones.
function mvFmtLatest(v) {
  if (typeof v !== "number" || !isFinite(v)) return "—";
  var a = Math.abs(v);
  if (a === 0) return "0";
  if (a >= 1000) return v.toFixed(0);
  if (a >= 100) return v.toFixed(1);
  if (a >= 1) return v.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
  return v.toPrecision(3);
}

CK.registerView("metrics", "metrics", function (body) {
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

  mvEnsureList();

  var list = CK.state.metricsList || [];
  if (list.length) {
    if (!CK.metricsViewSel.metric || !list.some(function (m) { return m.metric === CK.metricsViewSel.metric; })) {
      CK.metricsViewSel.metric = list[0].metric;
    }
    var cur = null;
    list.forEach(function (m) { if (m.metric === CK.metricsViewSel.metric) cur = m; });

    var slbl = document.createElement("span");
    slbl.className = "muted";
    slbl.textContent = "source";
    toolbar.appendChild(slbl);

    var sinp = document.createElement("input");
    sinp.className = "metrics-source";
    sinp.type = "text";
    sinp.placeholder = "all" + (cur && cur.sources ? " (" + cur.sources + ")" : "");
    sinp.value = CK.metricsViewSel.source || "";
    sinp.addEventListener("change", function () {
      CK.metricsViewSel.source = sinp.value.trim();
      CK._mvChartKey = null;
      CK.refreshView("metrics");
    });
    toolbar.appendChild(sinp);

    CK.METRIC_WINDOWS.forEach(function (pr) {
      chip(pr[0], CK.metricsViewSel.windowSecs === pr[1], function () {
        CK.metricsViewSel.windowSecs = pr[1];
        CK._mvChartKey = null;
        CK.refreshView("metrics");
      }, "window " + pr[0]);
    });

    chip("refresh", false, function () {
      CK._mvListReq = false;
      CK._mvChartKey = null;
      CK.state.metricsLoaded = false;
      delete CK.state.metricsCharts[mvChartKey(CK.metricsViewSel)];
      CK.query("stats_metrics", null);
      mvEnsureChart();
    }, "re-fetch metrics");
  } else {
    var none = document.createElement("span");
    none.className = "muted";
    none.textContent = CK.state.metricsError ? "metrics error" : "no samples";
    toolbar.appendChild(none);
    chip("retry", false, function () {
      CK._mvListReq = false;
      CK.state.metricsLoaded = false;
      CK.query("stats_metrics", null);
      CK.refreshView("metrics");
    }, "retry fetching metrics");
  }

  el.appendChild(toolbar);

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

  if (list.length) {
    var listWrap = document.createElement("div");
    listWrap.className = "metrics-list-wrap";

    var table = document.createElement("table");
    table.className = "list fixed metrics-table";
    table.innerHTML =
      "<thead><tr>" +
      "<th>metric</th><th>latest</th><th>sources</th><th>samples</th><th>age</th>" +
      "</tr></thead>";
    var tbody = document.createElement("tbody");
    list.forEach(function (m) {
      var tr = document.createElement("tr");
      if (m.metric === CK.metricsViewSel.metric) tr.className = "sel";
      var age = (typeof m.latest_ms === "number" && m.latest_ms > 0) ? CK.fmtAge(m.latest_ms) : "—";
      var cells = [
        m.metric,
        mvFmtLatest(m.latest),
        (typeof m.sources === "number") ? String(m.sources) : "—",
        (typeof m.samples === "number") ? String(m.samples) : "—",
        age
      ];
      cells.forEach(function (val) {
        var td = document.createElement("td");
        td.textContent = val == null ? "" : String(val);
        tr.appendChild(td);
      });
      tr.addEventListener("click", function () {
        if (CK.metricsViewSel.metric === m.metric) return;
        CK.metricsViewSel.metric = m.metric;
        CK.metricsViewSel.source = "";
        CK._mvChartKey = null;
        CK.refreshView("metrics");
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    listWrap.appendChild(table);
    el.appendChild(listWrap);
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

  mvEnsureChart();

  var draw = function () {
    var chart = CK.state.metricsCharts[mvChartKey(CK.metricsViewSel)] || null;
    CK.drawMetricChart(canvas, chart);
  };

  requestAnimationFrame(draw);
  if (CK._mvChartRO) CK._mvChartRO.disconnect();
  if (window.ResizeObserver) {
    CK._mvChartRO = new ResizeObserver(function () { draw(); });
    CK._mvChartRO.observe(wrap);
  } else {
    CK._mvChartRO = null;
    window.addEventListener("resize", draw);
  }
});

CK.on("metrics", function () {
  var a = document.activeElement;
  if (a && a.tagName === "INPUT" && a.closest && a.closest(".pane-body")) return;
  CK.refreshView("metrics");
});
CK.on("status", function () { CK.refreshView("metrics"); });

// [ / ] cycle the chart window when the metrics view is focused.
CK.keys.bind(function (e) {
  if (!CK.isViewFocused("metrics")) return false;
  var idx = -1;
  CK.METRIC_WINDOWS.forEach(function (pr, i) { if (pr[1] === CK.metricsViewSel.windowSecs) idx = i; });
  if (e.key === "[") {
    CK.metricsViewSel.windowSecs = CK.METRIC_WINDOWS[(idx - 1 + CK.METRIC_WINDOWS.length) % CK.METRIC_WINDOWS.length][1];
    CK._mvChartKey = null;
    CK.refreshView("metrics");
    return true;
  }
  if (e.key === "]") {
    CK.metricsViewSel.windowSecs = CK.METRIC_WINDOWS[(idx + 1) % CK.METRIC_WINDOWS.length][1];
    CK._mvChartKey = null;
    CK.refreshView("metrics");
    return true;
  }
  return false;
});
