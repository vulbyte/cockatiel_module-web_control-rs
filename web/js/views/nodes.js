// remote nodes view: manage engine remote nodes over the control-surface
// `node_*` queries. Mirrors state from `node_list` (polled while this view is
// open via the `nodes` view interest) and never displays fingerprints/tokens.

window.CK = window.CK || {};

CK._nodesDraft = CK._nodesDraft || {
  host: "",
  port: "",
  name: "",
  modules: "tts-rs",
  start: true,
  localError: null,
  nodes: {}
};

function nodeDraft(nodeId) {
  var d = CK._nodesDraft;
  if (!d.nodes[nodeId]) {
    d.nodes[nodeId] = {
      bind_addr: "0.0.0.0",
      port: "",
      enabled: false,
      place: ""
    };
  }
  return d.nodes[nodeId];
}

function nodeStatusBadge(n) {
  var text, cls;
  if (n && n.pending) { text = "pending"; cls = "warn"; }
  else if (n && n.online) { text = "online"; cls = "ok"; }
  else { text = "offline"; cls = "dim"; }
  return '<span class="badge ' + cls + '">' + text + "</span>";
}

function nodeRss(bytes) {
  if (typeof bytes !== "number" || !isFinite(bytes) || bytes < 0) return "";
  var mib = bytes / (1024 * 1024);
  return (mib >= 10 ? Math.round(mib) : mib.toFixed(1)) + " MB";
}

function nodeItemName(x) {
  if (typeof x === "string") return x;
  if (x && typeof x === "object") return x.module_name || x.name || "";
  return "";
}

function nodeMutation(queryId, payload, refreshAll) {
  CK.state.nodeActionPending = queryId;
  CK.state.nodeActionError = null;
  CK.state.nodeActionOk = null;
  CK.query(queryId, payload);
  if (refreshAll !== false) CK.query("node_list", {});
  CK.refreshView("nodes");
}

function nodeApproveDeny(nodeId, approve) {
  if (!nodeId) return;
  nodeMutation(approve ? "node_approve" : "node_deny", { node_id: nodeId });
}

function nodeInput(placeholder, value, type) {
  var inp = document.createElement("input");
  inp.className = "prompt-input";
  inp.placeholder = placeholder || "";
  inp.type = type || "text";
  inp.value = value == null ? "" : String(value);
  inp.style.width = "auto";
  inp.style.minWidth = "6rem";
  return inp;
}

function nodeField(label, el) {
  var wrap = document.createElement("span");
  wrap.style.display = "inline-flex";
  wrap.style.alignItems = "center";
  wrap.style.gap = "0.3rem";
  var l = document.createElement("span");
  l.className = "muted";
  l.textContent = label;
  wrap.appendChild(l);
  wrap.appendChild(el);
  return wrap;
}

function nodeChip(label, fn, cls) {
  var b = document.createElement("button");
  b.className = "btn" + (cls ? " " + cls : "");
  b.textContent = label;
  b.addEventListener("click", fn);
  return b;
}

CK.registerView("nodes", "remote nodes", function (body) {
  var s = CK.state;
  var d = CK._nodesDraft;
  var prevScroll = body.querySelector(".view-scroll");
  var prevTop = prevScroll ? prevScroll.scrollTop : 0;

  var el = document.createElement("div");
  el.className = "view nodes-root";
  var scroll = document.createElement("div");
  scroll.className = "view-scroll";
  scroll.style.padding = "0.6rem";

  // ── Connect form ──────────────────────────────────────────────────
  var form = document.createElement("div");
  form.className = "prompt-box";

  var formTitle = document.createElement("div");
  formTitle.style.fontWeight = "bold";
  formTitle.textContent = "add remote node";
  form.appendChild(formTitle);

  var hostIn = nodeInput("host / ip", d.host);
  hostIn.addEventListener("input", function () { d.host = hostIn.value; });
  var portIn = nodeInput("port", d.port, "text");
  portIn.inputMode = "numeric";
  portIn.addEventListener("input", function () { d.port = portIn.value; });
  var nameIn = nodeInput("name (optional)", d.name);
  nameIn.addEventListener("input", function () { d.name = nameIn.value; });
  var modsIn = nodeInput("modules to place (comma-separated)", d.modules);
  modsIn.style.minWidth = "14rem";
  modsIn.addEventListener("input", function () { d.modules = modsIn.value; });

  var startWrap = document.createElement("label");
  startWrap.style.display = "inline-flex";
  startWrap.style.alignItems = "center";
  startWrap.style.gap = "0.3rem";
  var startCb = document.createElement("input");
  startCb.type = "checkbox";
  startCb.checked = !!d.start;
  startCb.addEventListener("change", function () { d.start = startCb.checked; });
  startWrap.appendChild(startCb);
  startWrap.appendChild(document.createTextNode("start immediately"));

  var row1 = document.createElement("div");
  row1.className = "modal-row";
  row1.style.flexWrap = "wrap";
  row1.appendChild(nodeField("host", hostIn));
  row1.appendChild(nodeField("port", portIn));
  row1.appendChild(nodeField("name", nameIn));
  form.appendChild(row1);

  var row2 = document.createElement("div");
  row2.className = "modal-row";
  row2.style.flexWrap = "wrap";
  row2.appendChild(nodeField("modules", modsIn));
  row2.appendChild(startWrap);
  form.appendChild(row2);

  function submitConnect() {
    var host = d.host.trim();
    var portText = d.port.trim();
    d.localError = null;
    if (!host) { d.localError = "host/IP is required"; CK.refreshView("nodes"); return; }
    if (!/^\d+$/.test(portText)) { d.localError = "port must be a number"; CK.refreshView("nodes"); return; }
    var port = parseInt(portText, 10);
    if (!isFinite(port) || port < 1 || port > 65535) {
      d.localError = "port must be between 1 and 65535";
      CK.refreshView("nodes");
      return;
    }
    var modules = d.modules.split(",").map(function (x) { return x.trim(); }).filter(function (x) { return !!x; });
    var payload = { host: host, port: port, modules: modules, start: !!d.start };
    var name = d.name.trim();
    if (name) payload.name = name;
    s.nodeConnectPending = true;
    s.nodeConnectError = null;
    s.nodeConnectResult = null;
    CK.query("node_connect", payload);
    CK.query("node_list", {});
    CK.refreshView("nodes");
  }

  var connectRow = document.createElement("div");
  connectRow.className = "modal-row";
  connectRow.appendChild(nodeChip("connect", submitConnect));
  if (d.localError) {
    var le = document.createElement("span");
    le.className = "error";
    le.textContent = d.localError;
    connectRow.appendChild(le);
  }
  if (s.nodeConnectPending) {
    var cp = document.createElement("span");
    cp.className = "muted";
    cp.textContent = "connecting...";
    connectRow.appendChild(cp);
  }
  form.appendChild(connectRow);

  if (s.nodeConnectError) {
    var ce = document.createElement("div");
    ce.className = "error";
    ce.textContent = "connect failed: " + s.nodeConnectError;
    form.appendChild(ce);
  }
  if (s.nodeConnectResult) {
    var cr = s.nodeConnectResult;
    var res = document.createElement("div");
    res.className = "muted";
    var placements = Array.isArray(cr.placements) ? cr.placements.map(nodeItemName).filter(Boolean) : [];
    var startedText;
    if (Array.isArray(cr.started)) {
      var startedList = cr.started.map(nodeItemName).filter(Boolean);
      startedText = startedList.length ? startedList.join(", ") : "none";
    } else {
      startedText = cr.started ? "yes" : "no";
    }
    var out = "node " + (cr.node_id || "") +
      " · accepted=" + (cr.accepted ? "yes" : "no") +
      " · online=" + (cr.online ? "yes" : "no") +
      (cr.address ? " · address=" + cr.address : "") +
      " · placed=" + (placements.length ? placements.join(", ") : "none") +
      " · started=" + startedText;
    res.textContent = out;
    form.appendChild(res);
    if (cr.warning) {
      var wr = document.createElement("div");
      wr.className = "warn-text";
      wr.textContent = "warning: " + cr.warning;
      form.appendChild(wr);
    }
  }
  scroll.appendChild(form);

  // ── Action status line ───────────────────────────────────────────
  var actionLine = document.createElement("div");
  actionLine.style.margin = "0.4rem 0";
  if (s.nodeActionPending) {
    actionLine.className = "muted";
    actionLine.textContent = "applying " + s.nodeActionPending + "...";
  } else if (s.nodeActionError) {
    actionLine.className = "error";
    actionLine.textContent = s.nodeActionError;
  } else if (s.nodeActionOk) {
    actionLine.className = "muted";
    actionLine.textContent = s.nodeActionOk + " ok";
  }
  scroll.appendChild(actionLine);

  if (s.nodeListError) {
    var nle = document.createElement("div");
    nle.className = "error";
    nle.textContent = s.nodeListError;
    scroll.appendChild(nle);
  }

  var nl = s.nodeList || { nodes: [], pending: [] };
  var nodes = Array.isArray(nl.nodes) ? nl.nodes : [];
  var pending = Array.isArray(nl.pending) ? nl.pending : [];

  // ── Pending approvals ────────────────────────────────────────────
  if (pending.length) {
    var pHead = document.createElement("div");
    pHead.style.fontWeight = "bold";
    pHead.style.marginTop = "0.6rem";
    pHead.textContent = "pending approvals";
    scroll.appendChild(pHead);
    pending.forEach(function (p) {
      if (typeof p === "string") p = { node_id: p };
      p = p || {};
      var pid = p.node_id || p.id || p.node_id_uuid7;
      var prow = document.createElement("div");
      prow.className = "node-card";
      prow.style.border = "1px solid var(--color-border)";
      prow.style.padding = "0.4rem";
      prow.style.margin = "0.3rem 0";
      prow.style.borderRadius = "0.25rem";
      var label = document.createElement("span");
      label.textContent = (p.name || pid || "unknown") + (p.address ? " · " + p.address : "");
      prow.appendChild(label);
      prow.appendChild(document.createTextNode(" "));
      prow.appendChild(nodeChip("approve", function () { nodeApproveDeny(pid, true); }));
      prow.appendChild(document.createTextNode(" "));
      prow.appendChild(nodeChip("deny", function () { nodeApproveDeny(pid, false); }, "danger"));
      scroll.appendChild(prow);
    });
  }

  // ── Node list ────────────────────────────────────────────────────
  var nHead = document.createElement("div");
  nHead.style.fontWeight = "bold";
  nHead.style.marginTop = "0.6rem";
  nHead.textContent = "nodes";
  scroll.appendChild(nHead);

  if (!nodes.length) {
    var none = document.createElement("div");
    none.className = "muted";
    none.textContent = "no remote nodes yet";
    scroll.appendChild(none);
  }

  nodes.forEach(function (n) {
    var nid = n.node_id || n.id || "";
    var nd = nodeDraft(nid);
    var card = document.createElement("div");
    card.className = "node-card";
    card.style.border = "1px solid var(--color-border)";
    card.style.padding = "0.5rem";
    card.style.margin = "0.35rem 0";
    card.style.borderRadius = "0.25rem";

    // Header: name/id, status, address, approve/deny when pending.
    var head = document.createElement("div");
    head.innerHTML = "<strong>" + CK.escapeHtml(n.name || nid || "unknown") + "</strong> " +
      nodeStatusBadge(n) +
      (n.address ? " <span class='muted'>" + CK.escapeHtml(n.address) + "</span>" : "") +
      (nid ? " <span class='muted'>[" + CK.escapeHtml(nid) + "]</span>" : "");
    card.appendChild(head);

    if (n.pending) {
      var ar = document.createElement("div");
      ar.style.marginTop = "0.3rem";
      ar.appendChild(nodeChip("approve", function () { nodeApproveDeny(nid, true); }));
      ar.appendChild(document.createTextNode(" "));
      ar.appendChild(nodeChip("deny", function () { nodeApproveDeny(nid, false); }, "danger"));
      card.appendChild(ar);
    }

    // Placements + instances.
    var placements = Array.isArray(n.placements) ? n.placements : [];
    var plLine = document.createElement("div");
    plLine.style.marginTop = "0.3rem";
    var plLabel = document.createElement("span");
    plLabel.className = "muted";
    plLabel.textContent = "placements: ";
    plLine.appendChild(plLabel);
    if (!placements.length) {
      var plNone = document.createElement("span");
      plNone.className = "muted";
      plNone.textContent = "none";
      plLine.appendChild(plNone);
    }
    placements.forEach(function (pl) {
      var mname = nodeItemName(pl);
      if (!mname) return;
      var tag = document.createElement("span");
      tag.style.marginRight = "0.4rem";
      tag.appendChild(document.createTextNode(mname + " "));
      tag.appendChild(nodeChip("unplace", function () {
        nodeMutation("node_unplace", { module_name: mname });
      }));
      plLine.appendChild(tag);
    });
    // Add placement control.
    var placeIn = nodeInput("module", nd.place);
    placeIn.addEventListener("input", function () { nd.place = placeIn.value; });
    placeIn.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); doPlace(); }
    });
    function doPlace() {
      var mname = nd.place.trim();
      if (!mname) return;
      nd.place = "";
      nodeMutation("node_place", { module_name: mname, node_id: nid });
    }
    plLine.appendChild(nodeField("place", placeIn));
    plLine.appendChild(document.createTextNode(" "));
    plLine.appendChild(nodeChip("place", doPlace));
    card.appendChild(plLine);

    var instances = Array.isArray(n.instances) ? n.instances : [];
    if (instances.length) {
      var instWrap = document.createElement("div");
      instWrap.style.marginTop = "0.3rem";
      var il = document.createElement("span");
      il.className = "muted";
      il.textContent = "instances: ";
      instWrap.appendChild(il);
      instances.forEach(function (inst, idx) {
        if (idx) instWrap.appendChild(document.createTextNode(" · "));
        var bits = [inst.module_name || "", inst.state || ""];
        if (inst.pid != null) bits.push("pid " + inst.pid);
        var rss = nodeRss(inst.rss_bytes);
        if (rss) bits.push(rss);
        var sSpan = document.createElement("span");
        sSpan.textContent = bits.filter(Boolean).join(" ");
        instWrap.appendChild(sSpan);
      });
      card.appendChild(instWrap);
    }

    // Per-node listen control.
    var listenRow = document.createElement("div");
    listenRow.style.marginTop = "0.4rem";
    listenRow.style.display = "flex";
    listenRow.style.flexWrap = "wrap";
    listenRow.style.gap = "0.4rem";
    listenRow.style.alignItems = "center";

    var bindIn = nodeInput("0.0.0.0", nd.bind_addr || "0.0.0.0");
    bindIn.addEventListener("input", function () { nd.bind_addr = bindIn.value; });
    var lportIn = nodeInput("port", nd.port);
    lportIn.inputMode = "numeric";
    lportIn.addEventListener("input", function () { nd.port = lportIn.value; });
    var enabledWrap = document.createElement("label");
    enabledWrap.style.display = "inline-flex";
    enabledWrap.style.alignItems = "center";
    enabledWrap.style.gap = "0.3rem";
    var enabledCb = document.createElement("input");
    enabledCb.type = "checkbox";
    enabledCb.checked = !!nd.enabled;
    enabledCb.addEventListener("change", function () { nd.enabled = enabledCb.checked; });
    enabledWrap.appendChild(enabledCb);
    enabledWrap.appendChild(document.createTextNode("listen enabled"));

    function applyListen() {
      var bindAddr = (nd.bind_addr || "0.0.0.0").trim() || "0.0.0.0";
      var pt = String(nd.port || "").trim();
      if (!/^\d+$/.test(pt)) {
        CK.state.nodeActionError = "listen port must be a number";
        CK.refreshView("nodes");
        return;
      }
      var port = parseInt(pt, 10);
      if (!isFinite(port) || port < 1 || port > 65535) {
        CK.state.nodeActionError = "listen port must be between 1 and 65535";
        CK.refreshView("nodes");
        return;
      }
      nodeMutation("node_set_listen", {
        node_id: nid,
        bind_addr: bindAddr,
        port: port,
        enabled: !!nd.enabled
      });
    }

    listenRow.appendChild(nodeField("bind", bindIn));
    listenRow.appendChild(nodeField("listen port", lportIn));
    listenRow.appendChild(enabledWrap);
    listenRow.appendChild(nodeChip("set listen", applyListen));
    card.appendChild(listenRow);

    // Remove node (optional engine query).
    var removeRow = document.createElement("div");
    removeRow.style.marginTop = "0.35rem";
    removeRow.appendChild(nodeChip("remove node", function () {
      var doRemove = function () { nodeMutation("node_remove", { node_id: nid }); };
      if (CK.showConfirmModal) {
        CK.showConfirmModal(
          "node-remove-modal-" + nid,
          "Remove " + (n.name || nid) + "?",
          "This removes the node from the engine's node list and placements.",
          "Yes — remove node",
          doRemove
        );
      } else {
        doRemove();
      }
    }, "danger"));
    card.appendChild(removeRow);

    scroll.appendChild(card);
  });

  el.appendChild(scroll);
  body.replaceChildren(el);
  scroll.scrollTop = prevTop;
});

// Re-render on node_list / mutation results, but never rebuild the DOM under a
// focused input (which would drop the caret / interrupt typing).
CK.on("nodes", function () {
  var active = document.activeElement;
  if (active && active.tagName === "INPUT" && active.closest &&
      active.closest(".nodes-root")) {
    return;
  }
  CK.refreshView("nodes");
});
