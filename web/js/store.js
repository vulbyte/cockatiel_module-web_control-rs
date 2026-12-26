// Application state + the query-result merge (a port of the TUI's
// db.rs::update_stats_from_query). Each engine result is merged into CK.state
// and every registered view is told to re-render.

window.CK = window.CK || {};

CK.state = {
  connected: false,
  engineStatus: "disconnected",

  // stats
  totalMessages: 0,
  totalUsers: 0,
  totalCommands: 0,
  platformCounts: {},
  platformErrors: {},
  auditRejections: {},
  chartData: [],       // [{timestamp, counts:{platform:n}}]
  chartStartMs: 0,
  chartEndMs: 0,
  chartBucketMs: 0,

  // modules
  moduleEntries: [],
  // Profiles: `active` is the configured choice (auto|<custom>),
  // `effectiveActive` is what the engine actually selected (may be a reserved
  // liveness profile). `profiles` is [{name, reserved, modules:[...]}].
  profileList: { active: "auto", effectiveActive: "auto", profiles: [] },
  pendingProfileMutations: 0,
  profileError: null,
  moduleActionError: null,
  modulesConfigured: 0,
  modulesLive: 0,
  modulesReady: false,
  modulesEverReady: false,
  moduleListSeen: false,
  // Last engine tick clock (epoch ms) + per-module last contact. The bridge
  // pushes a `tick` frame every second; until the first one arrives the views
  // fall back to module_list's `last_seen` and the browser clock.
  lastTickMs: null,
  // Bridge UI preference (from the hello frame) + live focus state.
  refreshWhileUnfocused: true,
  documentFocused: true,

  // db_status
  timelineBackup: false,
  userdbBackup: false,
  pipelinePaused: true,
  blockedReason: null,
  resumeWhenUnblocked: false,
  dbSizeMb: 0,
  dbTargetMb: 0,

  // stream_live
  streamLive: false,
  streamManualOverride: null,

  // engine_info
  engineVersion: "",
  engineGitCommit: "",
  authorityTiers: [
    { name: "user", value: 0 }, { name: "sponsor", value: 1 },
    { name: "mod", value: 2 }, { name: "admin", value: 3 },
    { name: "owner", value: 4 }
  ],

  // config editor
  configTargets: [],   // [{id,label,kind}]
  configData: {},      // "target|source" -> {target,source,text?,keys?,rev}
  configRev: 0,
  configError: null,
  configOk: null,
  configWriteSeq: 0,
  configWriteOk: null,

  // metrics graph (D2)
  metricsList: [],       // [{metric, sources, samples}]
  metricsLoaded: false,
  metricsError: null,
  metricsChart: null,    // stats_chart blob {metric,source,window_secs,buckets,bucket_ms,start_ms,series}
  // Charts keyed by "<metric>|<source>|<window_secs>|<buckets>" so the graph
  // and dedicated metrics views can each hold a different selection without
  // overwriting one another (and re-requesting in a loop).
  metricsCharts: {},
  metricsChartError: null,

  // database manager (D3)
  dbTargets: [],         // [{id,label,path,exists,size_bytes,info?}]
  dbInfoError: null,
  dbCleanupPreview: null, // {target, older_than_days, count}
  dbCleanupResult: null,  // {target, ok}
  dbCleanupError: null,
  dbCleanupSeq: 0,

  // remote nodes (engine control-surface `node_*` queries)
  nodeList: { nodes: [], pending: [] },
  nodeListError: null,
  nodeConnectPending: false,
  nodeConnectResult: null,
  nodeConnectError: null,
  nodeActionPending: null,
  nodeActionOk: null,
  nodeActionError: null,
  nodeActionSeq: 0,
  // Inventory modules known per node id ([{name,description,version,...}]).
  nodeModulesByNode: {},
  // Active add-modules checklist: {node_id, system_name, modules, selected}.
  // `selected` is keyed by module name and deliberately survives poll merges.
  nodeChecklist: null,
  nodeModuleAddPending: false,

  // extended (on-demand)
  leaderboard: [],
  users: [],
  auditEntries: [],
  timelineEvents: [],
  timelineCounts: {},
  streamSchedule: null,
  userLastError: null
};

// Log ring buffer (mirrors the TUI's shared 500-line buffer).
CK.logs = [];
CK.LOG_CAP = 500;
CK.pushLog = function (source, message, eventType) {
  CK.logs.push({ source: source, message: message, eventType: eventType || 1 });
  if (CK.logs.length > CK.LOG_CAP) CK.logs.splice(0, CK.logs.length - CK.LOG_CAP);
  CK.emit("logs");
};

// Remote node module inventory helpers. Kept defensive: the engine may spell
// inventory fields `module_name` or `name`, and place the list directly on a
// node/connect result or under `available_modules` / `inventory.modules`.
CK.nodeModuleName = function (m) {
  if (typeof m === "string") return m.trim();
  if (m && typeof m === "object") {
    var n = m.module_name || m.name || m.source_module_name || m.module || "";
    return typeof n === "string" ? n.trim() : "";
  }
  return "";
};

CK.normalizeNodeModule = function (m) {
  var name = CK.nodeModuleName(m);
  if (!name) return null;
  var o = (m && typeof m === "object") ? m : {};
  var hasBinary = null;
  if (typeof o.has_binary === "boolean") hasBinary = o.has_binary;
  else if (typeof o.has_binary === "number") hasBinary = !!o.has_binary;
  return {
    name: name,
    description: (typeof o.description === "string") ? o.description : (o.desc || ""),
    version: (typeof o.version === "string") ? o.version : "",
    capabilities: (typeof o.capabilities === "string") ? o.capabilities : "",
    has_binary: hasBinary
  };
};

CK.mergeNodeModuleLists = function (a, b) {
  var out = [];
  var byName = {};
  function add(list) {
    (Array.isArray(list) ? list : []).forEach(function (m) {
      var n = CK.normalizeNodeModule(m);
      if (!n) return;
      if (byName[n.name]) {
        var prev = byName[n.name];
        ["description", "version", "capabilities"].forEach(function (k) {
          if (!n[k] && prev[k]) n[k] = prev[k];
        });
        if (n.has_binary == null) n.has_binary = prev.has_binary;
        out[out.indexOf(prev)] = n;
        byName[n.name] = n;
      } else {
        byName[n.name] = n;
        out.push(n);
      }
    });
  }
  add(a);
  add(b);
  return out;
};

CK.nodeModulesFromObject = function (obj) {
  if (!obj || typeof obj !== "object") return [];
  var list = [];
  if (Array.isArray(obj.modules)) list = list.concat(obj.modules);
  if (Array.isArray(obj.available_modules)) list = list.concat(obj.available_modules);
  if (obj.inventory && Array.isArray(obj.inventory.modules)) {
    list = list.concat(obj.inventory.modules);
  }
  return CK.mergeNodeModuleLists([], list);
};

CK.setNodeChecklist = function (nodeId, systemName, modules) {
  var nid = (nodeId == null) ? "" : String(nodeId).trim();
  if (!nid) return null;
  var prev = CK.state.nodeChecklist;
  var same = !!(prev && prev.node_id === nid);
  var known = CK.mergeNodeModuleLists(CK.state.nodeModulesByNode[nid] || [], modules || []);
  CK.state.nodeModulesByNode[nid] = known;
  var name = (typeof systemName === "string") ? systemName.trim() : "";
  if (!name && same && prev.system_name) name = prev.system_name;
  var selected = same && prev.selected ? prev.selected : {};
  CK.state.nodeChecklist = {
    node_id: nid,
    system_name: name,
    modules: known,
    selected: selected
  };
  return CK.state.nodeChecklist;
};

// Pending prompts queue.
CK.prompts = [];
CK.pushPrompt = function (p) {
  // The bridge supplies an absolute deadline (epoch ms); fall back to timeout.
  p.deadline = p.deadline_ms || (Date.now() + (p.timeout > 0 ? p.timeout * 1000 : 30000));
  // Replace an existing entry with the same id (replay/resend).
  CK.prompts = CK.prompts.filter(function (x) { return x.prompt_id_uuid7 !== p.prompt_id_uuid7; });
  CK.prompts.push(p);
  CK.emit("prompts");
};
CK.removePrompt = function (id) {
  CK.prompts = CK.prompts.filter(function (p) { return p.prompt_id_uuid7 !== id; });
  CK.emit("prompts");
};

// Simple publish/subscribe: views register a re-render callback under their key.
CK._listeners = {};
CK.on = function (key, fn) {
  if (!CK._listeners[key]) CK._listeners[key] = [];
  CK._listeners[key].push(fn);
};
CK.emit = function (key) {
  (CK._listeners[key] || []).forEach(function (fn) { fn(); });
};

// Merge one query result into the state. `blob` is the JSON payload string.
CK.merge = function (queryId, success, error, blob) {
  // While a profile write is in flight, poll responses may describe the old
  // membership. Ignore them until the write's own answer arrives; the fresh
  // follow-up queries were serialized after the write and land afterwards.
  if (CK.state.pendingProfileMutations > 0 &&
      (queryId === "module_list" || queryId === "profile_list")) {
    return null;
  }

  var v = null;
  if (success && blob) {
    try { v = JSON.parse(blob); } catch (e) { v = null; }
  }

  if (queryId === "db_status") {
    if (success && v) {
      CK.state.timelineBackup = !!v.timeline_backup;
      CK.state.userdbBackup = !!v.userdb_backup;
      if (typeof v.pipeline_paused === "boolean") CK.state.pipelinePaused = v.pipeline_paused;
      CK.state.blockedReason = (v.blocked_reason != null) ? String(v.blocked_reason) : null;
      CK.state.resumeWhenUnblocked = !!v.resume_when_unblocked;
      if (typeof v.timeline_db_size_bytes === "number") CK.state.dbSizeMb = v.timeline_db_size_bytes / 1048576;
      if (typeof v.timeline_db_target_mb === "number") CK.state.dbTargetMb = v.timeline_db_target_mb;
    }
    return "all";
  }

  if (queryId === "stream_live") {
    if (success && v) {
      if (typeof v.live === "boolean") CK.state.streamLive = v.live;
      CK.state.streamManualOverride = (typeof v.manual_override === "boolean") ? v.manual_override : null;
    }
    return "all";
  }

  if (queryId === "stream_set_live") {
    if (success && v) {
      // The write echoes the new manual override (bool or null). Adopt it
      // immediately so a double-toggle does not send the same value twice.
      CK.state.streamManualOverride = (typeof v.manual_override === "boolean") ? v.manual_override : null;
      if (typeof v.manual_override === "boolean") CK.state.streamLive = v.manual_override;
    }
    return "all";
  }

  if (queryId === "engine_info") {
    if (success && v) {
      CK.state.engineVersion = v.version || "";
      CK.state.engineGitCommit = v.git_commit || "";
      if (Array.isArray(v.authority_tiers) && v.authority_tiers.length) {
        CK.state.authorityTiers = v.authority_tiers.map(function (t) {
          return { name: t.name || "", value: t.value || 0 };
        });
      }
    }
    return "all";
  }

  if (queryId === "pipeline_set_paused") {
    if (success && v) {
      if (typeof v.paused === "boolean") CK.state.pipelinePaused = v.paused;
      CK.state.blockedReason = (v.blocked_reason != null) ? String(v.blocked_reason) : CK.state.blockedReason;
      CK.state.resumeWhenUnblocked = !!v.resume_when_unblocked;
    }
    return "all";
  }

  if (queryId.indexOf("userdb_") === 0) {
    if (!success) {
      CK.state.userLastError = error || ("userdb " + queryId + " failed");
      return "users";
    }
    if (v && v.success === false) {
      CK.state.userLastError = v.error || ("userdb " + queryId + " failed");
      return "users";
    }
    CK.state.userLastError = null;
    if (v) {
      if (queryId === "userdb_list_users") {
        CK.state.users = Array.isArray(v.users) ? v.users : [];
      }
      // A returned user object refreshes that user in the local list.
      if (v.user) {
        var idx = -1;
        for (var i = 0; i < CK.state.users.length; i++) {
          if (CK.state.users[i].uuid7 === v.user.uuid7) { idx = i; break; }
        }
        if (idx >= 0) CK.state.users[idx] = v.user; else CK.state.users.push(v.user);
      }
    }
    return "users";
  }

  if (queryId === "stream_leaderboard") {
    if (success && v) CK.state.leaderboard = Array.isArray(v.entries) ? v.entries : [];
    return "users";
  }

  if (queryId === "stream_schedule" || queryId === "stream_control") {
    if (success && v) CK.state.streamSchedule = v;
    return "streamManager";
  }

  // Config editor. `config_targets`/`config_read` carry data; `config_write`
  // is a mutation whose result is {ok:true} or an error. Values in an env
  // read are secrets and are never returned, so only the key list is stored.
  if (queryId === "config_targets") {
    if (success && Array.isArray(v)) CK.state.configTargets = v;
    else if (!success) CK.state.configError = error || "config_targets failed";
    return "config";
  }

  if (queryId === "config_read") {
    if (!success) {
      CK.state.configError = error || "config_read failed";
    } else if (v && v.target != null && v.source) {
      var ck = v.target + "|" + v.source;
      CK.state.configData[ck] = {
        target: v.target,
        source: v.source,
        text: (typeof v.text === "string") ? v.text : "",
        keys: Array.isArray(v.keys) ? v.keys : [],
        rev: ++CK.state.configRev
      };
    }
    return "config";
  }

  if (queryId === "config_write") {
    CK.state.configWriteSeq++;
    if (success && v && v.ok) {
      CK.state.configWriteOk = true;
      CK.state.configError = null;
      CK.state.configOk = "saved";
    } else {
      CK.state.configWriteOk = false;
      CK.state.configOk = null;
      CK.state.configError = error || (v && v.error ? String(v.error) : "config_write failed");
    }
    return "config";
  }

  if (queryId === "audit_list") {
    if (success) {
      CK.state.auditEntries = Array.isArray(v) ? v : [];
      CK.state.auditError = null;
    } else {
      CK.state.auditError = error || "audit_list failed";
    }
    return "audit";
  }

  if (queryId === "user_activity") {
    if (success && v) CK.state.activity = v;
    return "userManagement";
  }

  if (queryId === "timeline_list") {
    if (success && v) {
      CK.state.timelineEvents = Array.isArray(v.events) ? v.events : [];
      CK.state.timelineCounts = v.counts || {};
    }
    return "timeline";
  }

  if (queryId === "timeline_cleanup") {
    if (success && v) CK.state.cleanupResult = v;
    return "timeline";
  }

  if (queryId === "timeline_delete_audit") {
    if (success && v) CK.state.deleteAudit = Array.isArray(v) ? v : [];
    return "timeline";
  }

  if (queryId === "stats") {
    if (success && v) {
      CK.state.totalMessages = v.total_messages || 0;
      CK.state.totalUsers = v.total_users || 0;
      CK.state.totalCommands = v.total_commands || 0;
      CK.state.platformCounts = {};
      (v.platform_counts || []).forEach(function (r) { CK.state.platformCounts[r.platform] = r.n || 0; });
      CK.state.platformErrors = {};
      (v.platform_errors || []).forEach(function (r) { CK.state.platformErrors[r.platform] = r.n || 0; });
      CK.state.auditRejections = {};
      (v.audit_rejections || []).forEach(function (r) { CK.state.auditRejections[r.platform] = r.n || 0; });
      if (typeof v.chart_start_ms === "number") CK.state.chartStartMs = v.chart_start_ms;
      if (typeof v.chart_end_ms === "number") CK.state.chartEndMs = v.chart_end_ms;
      if (typeof v.chart_bucket_ms === "number") CK.state.chartBucketMs = v.chart_bucket_ms;
      CK.state.chartData = [];
      if (Array.isArray(v.chart_data)) {
        var byTs = {};
        v.chart_data.forEach(function (r) {
          if (!byTs[r.bucket]) byTs[r.bucket] = { timestamp: r.bucket, counts: {} };
          byTs[r.bucket].counts[r.platform] = r.n || 0;
        });
        CK.state.chartData = Object.keys(byTs).map(Number).sort(function (a, b) { return a - b; })
          .map(function (ts) { return byTs[ts]; });
      }
    }
    return "graph";
  }

  // Metrics graph. `stats_metrics` lists the metric names (with source/sample
  // counts); `stats_chart` is a bucketed time series for the current selection.
  if (queryId === "stats_metrics") {
    if (success && Array.isArray(v)) {
      CK.state.metricsList = v;
      CK.state.metricsError = null;
      CK.state.metricsLoaded = true;
    } else {
      CK.state.metricsError = error || "stats_metrics failed";
    }
    return ["graph", "metrics"];
  }

  if (queryId === "stats_chart") {
    if (success && v) {
      CK.state.metricsChart = v;
      var mkey = v.metric + "|" + (v.source || "") + "|" + v.window_secs + "|" + v.buckets;
      CK.state.metricsCharts[mkey] = v;
      CK.state.metricsChartError = null;
    } else {
      CK.state.metricsChartError = error || "stats_chart failed";
    }
    return ["graph", "metrics"];
  }

  // Database manager. `db_info` lists targets+sizes; cleanup preview/execute
  // are mutations. Errors can arrive as a success=false frame or a blob error.
  if (queryId === "db_info") {
    if (success && v && Array.isArray(v.targets)) {
      CK.state.dbTargets = v.targets;
      CK.state.dbInfoError = null;
    } else {
      CK.state.dbInfoError = error || "db_info failed";
    }
    return "dbManager";
  }

  if (queryId === "db_cleanup_preview") {
    if (success && v) {
      CK.state.dbCleanupPreview = v;
      CK.state.dbCleanupError = null;
    } else {
      CK.state.dbCleanupError = error || (v && v.error ? String(v.error) : "preview failed");
    }
    return "dbManager";
  }

  if (queryId === "db_cleanup") {
    CK.state.dbCleanupSeq++;
    if (success && v && v.ok) {
      CK.state.dbCleanupResult = v;
      CK.state.dbCleanupError = null;
      CK.state.dbCleanupPreview = null;
    } else {
      CK.state.dbCleanupResult = null;
      CK.state.dbCleanupError = error || (v && v.error ? String(v.error) : "cleanup failed");
    }
    return "dbManager";
  }

  // Profiles. `profile_list` carries the full set; every other `profile_*`
  // query is a mutation whose result is `{ok:true}` or an error string.
  if (queryId.indexOf("profile_") === 0) {
    if (queryId === "profile_list") {
      if (success && v && typeof v === "object") {
        CK.state.profileList = {
          active: v.active || "auto",
          effectiveActive: v.effective_active || v.active || "auto",
          profiles: Array.isArray(v.profiles) ? v.profiles.map(function (p) {
            var nm = p.name || "";
            return {
              name: nm,
              reserved: !!p.reserved,
              abbr: (typeof p.abbr === "string" && p.abbr) ? p.abbr : nm.slice(0, 3),
              color: (typeof p.color === "string" && p.color) ? p.color : "#888888",
              modules: Array.isArray(p.modules) ? p.modules : []
            };
          }) : []
        };
      } else if (!success) {
        CK.state.profileError = error || "profile_list failed";
      }
    } else {
      var perr = null;
      if (!success) perr = error || (queryId + " failed");
      else if (typeof v === "string") perr = v;
      else if (v && v.error) perr = String(v.error);
      else if (v && v.ok === false) perr = "profile update failed";
      CK.state.profileError = perr;
      if (CK.state.pendingProfileMutations > 0) CK.state.pendingProfileMutations--;
    }
    return "profiles";
  }

  // Remote nodes. `node_list` is the polled snapshot; `node_connect` returns
  // the dialed node plus its inventory (`modules`/`available_modules`); every
  // other `node_*` write echoes {ok:true} or an error string.
  if (queryId === "node_list") {
    if (success && v && typeof v === "object") {
      var nlNodes = Array.isArray(v.nodes) ? v.nodes : [];
      CK.state.nodeList = {
        nodes: nlNodes,
        pending: Array.isArray(v.pending) ? v.pending : []
      };
      CK.state.nodeListError = null;
      nlNodes.forEach(function (n) {
        if (!n || typeof n !== "object") return;
        var nid = n.node_id || n.id || n.node_id_uuid7 || "";
        if (!nid) return;
        var mods = CK.nodeModulesFromObject(n);
        if (mods.length) {
          CK.state.nodeModulesByNode[nid] = CK.mergeNodeModuleLists(
            CK.state.nodeModulesByNode[nid] || [], mods);
        }
        var cl = CK.state.nodeChecklist;
        if (cl && cl.node_id === nid) {
          if (mods.length) cl.modules = CK.state.nodeModulesByNode[nid];
          if (n.name) cl.system_name = n.name;
        }
      });
    } else {
      CK.state.nodeListError = error || "node_list failed";
    }
    return "nodes";
  }

  if (queryId === "node_connect") {
    CK.state.nodeConnectPending = false;
    if (!success) {
      CK.state.nodeConnectError = error || "node_connect failed";
      CK.state.nodeConnectResult = null;
    } else if (v && (v.error || v.accepted === false)) {
      CK.state.nodeConnectError = String((v && v.error) || "node was not accepted");
      CK.state.nodeConnectResult = null;
    } else {
      var cr = v || {};
      CK.state.nodeConnectResult = cr;
      CK.state.nodeConnectError = null;
      var cnid = cr.node_id || cr.id || cr.node_id_uuid7 || "";
      if (cnid) {
        CK.setNodeChecklist(cnid, cr.name || cr.system_name || "",
          CK.nodeModulesFromObject(cr));
      }
    }
    return "nodes";
  }

  if (queryId === "node_add_modules") {
    var naerr = null;
    if (!success) naerr = error || "node_add_modules failed";
    else if (typeof v === "string") naerr = v;
    else if (v && v.error) naerr = String(v.error);
    else if (v && v.ok === false) naerr = "node_add_modules failed";
    CK.state.nodeModuleAddPending = false;
    CK.state.nodeActionPending = null;
    CK.state.nodeActionError = naerr;
    CK.state.nodeActionOk = naerr ? null : queryId;
    CK.state.nodeActionSeq++;
    if (!naerr) {
      CK.state.nodeChecklist = null;
      if (typeof CK.query === "function") {
        CK.query("node_list", {});
        CK.query("module_list", {});
      }
    }
    return "nodes";
  }

  if (queryId.indexOf("node_") === 0) {
    var nerr = null;
    if (!success) nerr = error || (queryId + " failed");
    else if (typeof v === "string") nerr = v;
    else if (v && v.error) nerr = String(v.error);
    else if (v && v.ok === false) nerr = queryId + " failed";
    CK.state.nodeActionPending = null;
    CK.state.nodeActionError = nerr;
    CK.state.nodeActionOk = nerr ? null : queryId;
    CK.state.nodeActionSeq++;
    return "nodes";
  }

  // Module mutations. Their result is {ok...} or an error; keep the last error
  // visible in the modules toolbar until a later mutation succeeds or the user
  // retries. The modules view re-queries module_list right after each write.
  if (queryId === "module_update_manifest" || queryId === "module_clear_config" ||
      queryId === "module_delete" || queryId === "module_set_autostart" ||
      queryId === "module_duplicate" || queryId === "module_start" ||
      queryId === "module_stop" || queryId === "module_restart" ||
      queryId === "test_run") {
    var merr = null;
    if (!success) merr = error || (queryId + " failed");
    else if (v && v.error) merr = String(v.error);
    CK.state.moduleActionError = merr;
    return "modules";
  }

  // module_list is a row array with aggregate summary fields on the first row.
  if (queryId === "module_list") {
    if (success && Array.isArray(v)) {
      CK.state.moduleListSeen = true;
      var summary = v[0] || {};
      CK.state.modulesConfigured = summary.modules_configured || 0;
      CK.state.modulesLive = summary.modules_live || 0;
      CK.state.modulesReady = typeof summary.modules_ready === "boolean"
        ? summary.modules_ready
        : (CK.state.modulesLive >= CK.state.modulesConfigured);
      if (CK.state.modulesReady) CK.state.modulesEverReady = true;
      CK.state.moduleEntries = v.filter(function (r) { return r.name; }).map(function (r) {
        var status;
        if (r.building && r.connected_at == null) status = "building";
        else if (r.connected_at == null) status = "offline";
        else if (r.shutdown_at != null) status = "disconnected";
        else status = "connected";
        var buildPercent = null;
        if (typeof r.build_percent === "number" && isFinite(r.build_percent)) {
          buildPercent = Math.max(0, Math.min(100, Math.floor(r.build_percent)));
        }
        return {
          name: r.name,
          description: r.description || "",
          status: status,
          position: r.position || "unknown",
          alive: typeof r.alive === "boolean" ? r.alive : true,
          avgMs: (typeof r.avg_ms === "number") ? r.avg_ms : null,
          ramBytes: (typeof r.ram_bytes === "number") ? r.ram_bytes : null,
          autostart: !!r.autostart,
          liveOnly: !!r.live_only,
          building: !!r.building,
          buildPercent: buildPercent,
          version: r.version || "",
          gitCommit: r.git_commit || "",
          setupUrl: r.setup_url || "",
          authority: (typeof r.authority === "number") ? r.authority : 2,
          price: r.price || 0,
          minRank: (typeof r.min_rank === "number") ? r.min_rank : 0,
          color: r.color || "",
          configComplete: typeof r.config_complete === "boolean" ? r.config_complete : false,
          credentials: r.credentials || [],
          lastSeen: (typeof r.last_seen === "number") ? r.last_seen : null,
          profiles: Array.isArray(r.profiles) ? r.profiles : [],
          profileStyles: r.profile_styles || {},
          activeProfile: r.active_profile || "auto",
          inActiveProfile: !!r.in_active_profile,
          isAdapter: !!r.is_adapter,
          isControl: !!r.is_control,
          isLocked: !!r.profile_locked
        };
      });
    }
    return "modules";
  }

  return null;
};
