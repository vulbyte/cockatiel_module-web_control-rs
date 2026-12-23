// user_management view: user list with fuzzy filter + per-user actions
// (demerit / merit / adjust score / rename / delete / roles / channels /
// link-merge), mirroring the TUI user-management menu.

window.CK = window.CK || {};

CK.umFilter = "";
CK.umCursor = 0;
CK._umListModal = null;

function umFiltered() {
  var q = (CK.umFilter || "").trim().toLowerCase();
  var users = CK.state.users || [];
  if (!q) return users.slice();
  return users.filter(function (u) {
    if ((u.username || "").toLowerCase().indexOf(q) >= 0) return true;
    var ch = Array.isArray(u.channels) ? u.channels : [];
    for (var i = 0; i < ch.length; i++) {
      var c = ch[i];
      var s = typeof c === "string" ? c : ((c.platform || "") + ":" + (c.channel_id || "") + " " + (c.handle || ""));
      if (s.toLowerCase().indexOf(q) >= 0) return true;
    }
    return false;
  });
}

function umSelected() {
  var list = umFiltered();
  if (CK.umCursor >= list.length) CK.umCursor = Math.max(0, list.length - 1);
  if (CK.umCursor < 0) CK.umCursor = 0;
  return list[CK.umCursor] || null;
}

function umRefreshUsers() {
  CK.query("userdb_list_users", { limit: 500 });
}

function umChannelLabel(c) {
  if (typeof c === "string") return c;
  return (c.platform || "") + ":" + (c.handle || c.channel_id || "") +
    (c.channel_id ? " (" + c.channel_id + ")" : "");
}

function umChannelParts(c) {
  if (typeof c === "string") {
    var m = /^([^:]*):([^ ]*)\s*(?:\((.*)\))?$/.exec(c) || [];
    return { platform: m[1] || "", channel_id: m[2] || "", handle: m[3] || "" };
  }
  return { platform: c.platform || "", channel_id: c.channel_id || "", handle: c.handle || "" };
}

function umRoles(u) {
  var out = [];
  if (u.is_owner) out.push("owner");
  if (u.is_admin) out.push("admin");
  if (u.is_moderator) out.push("mod");
  if (u.is_sponsor) out.push("sponsor");
  return out;
}

function umCloseListModal() {
  if (CK._umListModal) {
    if (CK._umListModal.ov && CK._umListModal.ov.parentNode) CK._umListModal.ov.remove();
    CK._umListModal = null;
  }
}

CK.showUmListModal = function (opts) {
  umCloseListModal();
  var ov = document.createElement("div");
  ov.className = "modal-overlay";
  ov.id = opts.id || "um-list-modal";
  ov.addEventListener("click", function (e) { if (e.target === ov) umCloseListModal(); });
  var box = document.createElement("div");
  box.className = "modal-box";
  var h = document.createElement("h2");
  h.textContent = opts.title;
  box.appendChild(h);
  if (opts.note) {
    var note = document.createElement("div");
    note.className = "muted";
    note.textContent = opts.note;
    box.appendChild(note);
  }
  var list = document.createElement("div");
  list.className = "profiles-list";
  box.appendChild(list);
  var items = opts.items || [];
  var selected = 0;
  function render() {
    list.innerHTML = "";
    if (!items.length) {
      var none = document.createElement("div");
      none.className = "muted";
      none.textContent = opts.emptyText || "no options";
      list.appendChild(none);
    }
    items.forEach(function (it, idx) {
      var row = document.createElement("div");
      row.className = "profiles-item" + (idx === selected ? " sel" : "");
      row.textContent = (idx === selected ? ">" : " ") + " " + it.label;
      row.addEventListener("click", function () { selected = idx; render(); });
      row.addEventListener("dblclick", function () { pick(idx); });
      list.appendChild(row);
    });
  }
  function pick(idx) {
    var it = items[idx];
    if (!it) return;
    umCloseListModal();
    it.action();
  }
  render();
  var row = document.createElement("div");
  row.className = "modal-row";
  var hint = document.createElement("span");
  hint.className = "hint";
  hint.textContent = "j/k: select · Enter: choose · Esc: cancel";
  row.appendChild(hint);
  var ok = document.createElement("button");
  ok.className = "btn";
  ok.textContent = "choose";
  ok.addEventListener("click", function () { pick(selected); });
  var cancel = document.createElement("button");
  cancel.className = "btn";
  cancel.textContent = "cancel";
  cancel.addEventListener("click", umCloseListModal);
  row.appendChild(ok);
  row.appendChild(cancel);
  box.appendChild(row);
  ov.appendChild(box);
  document.getElementById("overlay-root").appendChild(ov);
  if (opts.modalId) ov.id = opts.modalId;
  CK._umListModal = {
    ov: ov,
    items: items,
    getSelected: function () { return selected; },
    setSelected: function (i) {
      if (!items.length) return;
      selected = Math.max(0, Math.min(items.length - 1, i));
      render();
    },
    pick: pick
  };
};

CK.umAdjustScore = function (u) {
  if (!u) return;
  CK.showModuleInputModal({
    id: "um-score-modal",
    title: "adjust score — " + u.username,
    label: "Signed delta (points):",
    value: "",
    placeholder: "e.g. 10 or -5",
    hint: "Enter to save · Esc to cancel · raw delta, no multiplier",
    validate: function (raw) {
      var t = String(raw || "").trim();
      if (!/^-?\d+$/.test(t)) return { ok: false, error: "delta must be a signed integer" };
      var n = parseInt(t, 10);
      if (!isFinite(n) || n < -2147483648 || n > 2147483647) {
        return { ok: false, error: "delta is outside the 32-bit range" };
      }
      return { ok: true, value: n };
    },
    onSave: function (delta) {
      CK.query("userdb_adjust_score", {
        uuid7: u.uuid7, delta: delta, reason: "manual", multiplier: false
      });
      umRefreshUsers();
    }
  });
};

CK.umRename = function (u) {
  if (!u) return;
  CK.showModuleInputModal({
    id: "um-rename-modal",
    title: "rename — " + u.username,
    label: "New username:",
    value: u.username || "",
    placeholder: "new username",
    hint: "Enter to save · Esc to cancel",
    validate: function (raw) {
      var t = String(raw || "").trim();
      if (!t) return { ok: false, error: "username cannot be empty" };
      if (t.length > 64) return { ok: false, error: "username is too long (max 64)" };
      return { ok: true, value: t };
    },
    onSave: function (name) {
      CK.query("userdb_rename_user", { uuid7: u.uuid7, username: name });
      umRefreshUsers();
    }
  });
};

CK.umDelete = function (u) {
  if (!u) return;
  CK.showConfirmModal(
    "um-delete-modal",
    "Delete " + u.username + "?",
    "This permanently deletes this user from the user database.",
    "Yes — delete user",
    function () {
      CK.query("userdb_delete_user", {
        uuid7: u.uuid7,
        actor_uuid7: "cockatiel-web-control",
        actor_role: "owner"
      });
      umRefreshUsers();
    }
  );
};

CK.umRoles = function (u) {
  if (!u) return;
  CK.showUmListModal({
    modalId: "um-roles-modal",
    title: "roles — " + u.username,
    note: "sponsor/owner are preserved; choose moderator/admin/demote.",
    items: [
      {
        label: "promote to moderator",
        action: function () {
          CK.query("userdb_set_roles", {
            uuid7: u.uuid7,
            actor_uuid7: "cockatiel-web-control",
            actor_role: "owner",
            is_sponsor: !!u.is_sponsor,
            is_moderator: true,
            is_admin: false,
            is_owner: !!u.is_owner
          });
          umRefreshUsers();
        }
      },
      {
        label: "promote to admin",
        action: function () {
          CK.query("userdb_set_roles", {
            uuid7: u.uuid7,
            actor_uuid7: "cockatiel-web-control",
            actor_role: "owner",
            is_sponsor: !!u.is_sponsor,
            is_moderator: false,
            is_admin: true,
            is_owner: !!u.is_owner
          });
          umRefreshUsers();
        }
      },
      {
        label: "demote (clear mod + admin)",
        action: function () {
          CK.query("userdb_set_roles", {
            uuid7: u.uuid7,
            actor_uuid7: "cockatiel-web-control",
            actor_role: "owner",
            is_sponsor: !!u.is_sponsor,
            is_moderator: false,
            is_admin: false,
            is_owner: !!u.is_owner
          });
          umRefreshUsers();
        }
      }
    ]
  });
};

CK.umChannels = function (u) {
  if (!u) return;
  var channels = Array.isArray(u.channels) ? u.channels : [];
  if (!channels.length) {
    if (typeof showNotice === "function") showNotice("this user has no linked channels.");
    return;
  }
  var items = [];
  channels.forEach(function (c) {
    var p = umChannelParts(c);
    var label = umChannelLabel(c);
    items.push({
      label: "remove  " + label,
      action: function () {
        CK.query("userdb_remove_channel", {
          uuid7: u.uuid7, platform: p.platform, channel_id: p.channel_id
        });
        umRefreshUsers();
      }
    });
    items.push({
      label: "split   " + label + "  (new account)",
      action: function () {
        CK.query("userdb_split_channel", {
          uuid7: u.uuid7, platform: p.platform, channel_id: p.channel_id, handle: p.handle
        });
        umRefreshUsers();
      }
    });
  });
  CK.showUmListModal({
    modalId: "um-channels-modal",
    title: "channels — " + u.username,
    items: items
  });
};

CK.umMerge = function (u) {
  if (!u) return;
  var candidates = (CK.state.users || []).filter(function (x) { return x.uuid7 !== u.uuid7; });
  if (!candidates.length) {
    if (typeof showNotice === "function") showNotice("no other users to link with.");
    return;
  }
  CK.showUmListModal({
    modalId: "um-merge-modal",
    title: "link " + u.username + " with…",
    note: "the selected user survives as primary; the chosen account is merged into it.",
    items: candidates.map(function (c) {
      return {
        label: (c.username || c.uuid7) + "  (score " + (c.score || 0) +
          (c.channels && c.channels.length > 1 ? ", already merged" : "") + ")",
        action: function () {
          CK.query("userdb_merge_users", {
            primary_uuid7: u.uuid7,
            secondary_uuid7: c.uuid7,
            username: u.username || "",
            roles_from_secondary: false
          });
          umRefreshUsers();
        }
      };
    })
  });
};

CK.registerView("userManagement", "user management", function (body) {
  var el = document.createElement("div");
  el.className = "view";

  var bar = document.createElement("div");
  bar.className = "chart-toolbar";
  var f = document.createElement("input");
  f.className = "prompt-input";
  f.placeholder = "/ fuzzy filter";
  f.value = CK.umFilter;
  f.addEventListener("input", function () {
    CK.umFilter = f.value;
    CK.umCursor = 0;
    renderList();
  });
  bar.appendChild(f);

  function chip(label, fn, title) {
    var b = document.createElement("span");
    b.className = "chip";
    b.textContent = label;
    if (title) b.title = title;
    b.addEventListener("click", function () { fn(umSelected()); });
    bar.appendChild(b);
  }
  chip("demerit", function (u) {
    if (!u) return;
    CK.query("userdb_rate_user", { uuid7: u.uuid7, kind: "demerit", reason: "" });
    umRefreshUsers();
  }, "record a demerit");
  chip("merit", function (u) {
    if (!u) return;
    CK.query("userdb_rate_user", { uuid7: u.uuid7, kind: "merit", reason: "" });
    umRefreshUsers();
  }, "record a merit");
  chip("score", CK.umAdjustScore, "adjust score by a signed integer");
  chip("rename", CK.umRename, "rename username");
  chip("roles", CK.umRoles, "promote/demote moderator/admin");
  chip("channels", CK.umChannels, "remove or split a linked channel");
  chip("link", CK.umMerge, "merge another account into this one");
  chip("delete", CK.umDelete, "delete user");
  if (CK.state.userLastError) {
    var err = document.createElement("span");
    err.className = "error";
    err.textContent = CK.state.userLastError;
    bar.appendChild(err);
  }
  el.appendChild(bar);

  var scroll = document.createElement("div");
  scroll.className = "view-scroll";
  scroll.style.padding = "0";
  el.appendChild(scroll);

  function renderList() {
    var users = umFiltered();
    if (CK.umCursor >= users.length) CK.umCursor = Math.max(0, users.length - 1);
    if (CK.umCursor < 0) CK.umCursor = 0;
    if (!users.length) {
      scroll.textContent = CK.umFilter ? "no users match filter" : "no users";
      scroll.style.color = "#7a7a82";
      scroll.style.padding = "0.25rem";
      return;
    }
    scroll.style.padding = "0";
    var tbl = document.createElement("table");
    tbl.className = "list";
    tbl.innerHTML = "<thead><tr><th>#</th><th>user</th><th>score</th><th>rank</th><th>roles</th><th>channels</th></tr></thead>";
    var tbody = document.createElement("tbody");
    users.forEach(function (u, i) {
      var tr = document.createElement("tr");
      if (i === CK.umCursor) tr.className = "cursor";
      var roles = umRoles(u).join(", ");
      var chans = (Array.isArray(u.channels) ? u.channels : []).map(umChannelLabel).join(", ");
      tr.innerHTML =
        "<td>" + (i + 1) + "</td>" +
        '<td style="color:' + CK.rankColor(u.rank || 0) + '">' + CK.escapeHtml(u.username || "") + "</td>" +
        '<td style="color:' + ((u.score || 0) >= 0 ? "var(--green)" : "var(--red)") + '">' + (u.score || 0) + "</td>" +
        "<td>" + CK.escapeHtml(CK.rankTier(u.rank || 0)) + "</td>" +
        "<td class='muted'>" + CK.escapeHtml(roles) + "</td>" +
        "<td class='muted'>" + CK.escapeHtml(chans) + "</td>";
      tr.addEventListener("click", function () {
        CK.umCursor = i;
        renderList();
      });
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    scroll.replaceChildren(tbl);
  }

  renderList();
  body.replaceChildren(el);
});

CK.on("users", function () {
  var a = document.activeElement;
  if (a && a.tagName === "INPUT" && a.closest && a.closest(".pane-body")) return;
  CK.refreshView("userManagement");
});

CK.keys.bind(function (e) {
  var lm = CK._umListModal;
  if (lm && document.body.contains(lm.ov)) {
    if (e.key === "Escape") { umCloseListModal(); return true; }
    if (e.key === "j" || e.key === "s" || e.key === "ArrowDown") {
      lm.setSelected(lm.getSelected() + 1); return true;
    }
    if (e.key === "k" || e.key === "w" || e.key === "ArrowUp") {
      lm.setSelected(lm.getSelected() - 1); return true;
    }
    if (e.key === "Enter") { lm.pick(lm.getSelected()); return true; }
    return false;
  }
  if (document.querySelector(".modal-overlay:not(.hidden)")) return false;
  if (!CK.isViewFocused("userManagement")) return false;
  var users = umFiltered();
  var len = users.length;
  if (e.key === "j" || e.key === "s" || e.key === "ArrowDown") {
    if (len) CK.umCursor = Math.min(len - 1, CK.umCursor + 1);
    CK.refreshView("userManagement"); return true;
  }
  if (e.key === "k" || e.key === "w" || e.key === "ArrowUp") {
    CK.umCursor = Math.max(0, CK.umCursor - 1);
    CK.refreshView("userManagement"); return true;
  }
  if (e.key === "g") { CK.umCursor = 0; CK.refreshView("userManagement"); return true; }
  if (e.key === "G") { CK.umCursor = Math.max(0, len - 1); CK.refreshView("userManagement"); return true; }
  if (e.key === "PageDown") { CK.umCursor = Math.min(Math.max(0, len - 1), CK.umCursor + 10); CK.refreshView("userManagement"); return true; }
  if (e.key === "PageUp") { CK.umCursor = Math.max(0, CK.umCursor - 10); CK.refreshView("userManagement"); return true; }
  if (e.key === "/") {
    var activePane = document.querySelector(".pane.active .prompt-input");
    if (activePane) { activePane.focus(); activePane.select(); }
    return true;
  }
  return false;
});
