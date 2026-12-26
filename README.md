# web-control

A browser control panel for Cockatiel. A lightweight Rust bridge connects to the
engine as a control-surface connection (position 4 — it never sits in the message
pipeline), then serves a framework-free HTML/JS UI over HTTP and relays the
engine's query surface as JSON over a local WebSocket.

The bridge stays up independently of any browser tab: it keeps a warm engine
connection with its own reconnect loop, caches the latest query results, and a
browser connects/disconnects freely — open `http://localhost:<http_port>/`
whenever you want. Heavy per-window queries only poll while a client has that
view open, so an idle bridge is near-idle.

Both listeners are bound at startup, so the UI is served (showing
`reconnecting`) even while the engine is down, and a second instance that can't
bind exits immediately instead of lingering as a headless duplicate.

## Command

`cargo run --release` (launched by the engine supervisor; manifest
`capabilities: control`, `autostart: false` — the streamer opts in).

## Config (`web_control_config.json`)

| Key | Default | Meaning |
|-----|---------|---------|
| `ws_bind` / `ws_port` | `127.0.0.1` / `9737` | local WebSocket listener the browser connects to |
| `http_bind` / `http_port` | `127.0.0.1` / `9738` | local HTTP listener serving the web UI |
| `remote_access` | `false` | bind `0.0.0.0` AND require the token (a real gate for remote use) |
| `token` | generated | shared secret; **only enforced when `remote_access` is on** |
| `data_dir` | `~/.cockatiel` | where the shared `layout.json` / `hotkey_config.json` live (same as the TUI) |
| `poll_ms` | `2000` | engine poll cadence (ms) |
| `audit_limit` | `100` | row cap for the `audit_list` poll |
| `refresh_while_unfocused` | `true` | keep recomputing module "last contact" elapsed times while the tab/window is unfocused; `false` shows `…` until focus returns (ticks are still received) |

**Token model:** on loopback the bridge is token-free (like every other module
UI) and injects a token into the served page so it auto-connects with zero
operator input. Only `remote_access` enforces the token; when it is on, the
token is *not* injected and the page prompts for it.

## Shared files (same as the TUI)

| File | Purpose |
|------|---------|
| `<data_dir>/layout.json` | pane layout — the web UI and the TUI read/write the **same** file (the web serializes the TUI's `LayoutSnapshot` format) |
| `<data_dir>/hotkey_config.json` | global keymap, overlaid on the TUI's defaults |
| `rank_chart.json` | tier ladder + UI palette, served at `/rank_chart.json`; resolved from `COCKATIEL_RANK_CHART`, else `<data_dir>/rank_chart.json`, else the repo root (walking up from CWD) |
| `web-control.json` | engine connection config (ip/port/module_name/position) |
| `web_control_config.json` | runtime config (above) |
| `web/` | the browser UI (static HTML/CSS/JS, served as-is) |

## Layouts

A bottom-left **layouts** button (web status bar; TUI status bar / `F2`) opens a
picker of whole-window presets: default 5-pane, single-pane focus, two columns,
triptych, and chat+control. Selecting one replaces the pane tree and persists it.

## Wire protocol (browser ⇄ bridge)

JSON frames with a `"type"` discriminator. Bridge → browser: `hello`, `status`,
`query_result {query_id, success, error, blob}`, `log`, `prompt`. Browser →
bridge: `auth {token}`, `set_views {views}`, `query {query_id, sql}`,
`prompt_response`, `module_control`. The client merges `query_result` frames the
same way the TUI does (a port of `db.rs::update_stats_from_query`).

## Remote nodes

The **remote nodes** view (pane dropdown, or `?view=nodes`) manages engine
nodes over the control-surface `node_*` queries, using the same generic
`query`/`query_result` WebSocket channel as every other view:

- `node_list` is polled while the view is open (`set_views: ["nodes"]`, 2s cadence) and renders nodes with online/pending/offline status, address, placements, and instances, plus pending approvals with Approve/Deny (`node_approve`/`node_deny`).
- Add Remote Node form takes only host/IP, port, and optional name, then posts `node_connect` `{host, port, name?}`. On success it reads the node's inventory from the result (`modules`/`available_modules`) or the matching `node_list` entry and shows a native checkbox checklist of its modules.
- **Confirm** posts `node_add_modules` `{node_id, system_name, modules: [...selected], start: true}` and then refreshes `node_list`/`module_list`. The engine registers the selected modules as normal module-manager aliases `<system_name>-<module>` (place/edit them in the modules view; this view has no separate placement step). Existing nodes with a known inventory also expose **add modules** to reopen the checklist.
- Checklist selections are kept in state across polling refreshes.
- Per node: listen bind/port/enabled (`node_set_listen`), unplace modules (`node_unplace`), and remove (`node_remove`).
- No credential material is displayed.

## Module manager parity

The browser modules view mirrors the TUI's 60%-keyboard scheme:
`w`/`s` + arrows move rows (skipping group headers), `a`/`d` + left/right select
columns at any scroll, and `Enter` edits/toggles the highlighted cell: MODULE
opens config (or credentials via the chip tab), STATUS starts/stops the module,
LIVE toggles live-only, AUTO toggles autostart, ROLE opens authority, RANK opens
rank, COST opens the price editor, and profile columns toggle membership (mouse
click still works). Shifted actions are limited to `C` copy, `T` test, `P`
profiles, and `Shift+Backspace` delete; `N` shows a hint that the add-module
chooser is TUI-only while pointing at the Remote Nodes view. Old single-letter
start/stop/autostart/live-only/rank/authority/credentials/config/clear/database
hotkeys are removed (the toolbar chips remain). Manifest edits
(`module_update_manifest`) and `module_clear_config`/`module_duplicate` are
engine queries restricted to the control surface; the web UI sends them,
re-queries `module_list`, and confirms delete/clear actions. Cost/rank/authority
use modal editors driven by `engine_info.authority_tiers`.

The profiles modal mirrors the TUI keyboard flow (`j`/`k`/arrows select,
`Enter`/`a`/`Space` activates — reserved profiles map to `auto`, `m`/right opens
membership), and `P` opens it from the modules view.

The config editor uses the engine's control-surface `config_io` targets:
`engine`, every discovered module (`module:<name>`), `user-db`, and `tui` (the
shared data-dir config). Selecting a module row's config action opens that
module's target; credentials open the module's `.env` tab.

Browser-owned shortcuts stay native: `Ctrl+W` closes the tab, `Ctrl+T` opens a
new tab, and `Ctrl+C` copies. Pop-out panes are TUI-only (`Ctrl+T` in the TUI);
use browser tabs or `?view=<name>` here.

Other views include straightforward TUI actions mapped to existing engine
queries: user management (demerit/merit, signed score adjust, rename, delete,
roles promote/demote, channel remove/split, account link/merge), audit
(approve/reject/refresh buttons + `w`/`s`/arrow navigation), timeline
(events/delete-audit trail, cleanup form, navigation), prompts (y/n/Enter plus
text/form submit), and the stream-manager form (dirty-edit preservation, local
`YYYY-MM-DD HH:MM` schedule validation, clear/Enter submit).

## Remaining native-only / TUI-only limits

- **Engine/user-db/engine-supervisor lifecycle:** the bridge does not launch,
  kill, restart, or crash-ladder the engine or user-db itself, nor run cargo
  builds. (The engine owns module child processes, so module start/stop/restart/
  duplicate work from the web.) Removing/restarting the engine, the add-module
  chooser/folder browser/adopt flow (`N` in the TUI), and pop-out panes (`Ctrl+T`
  in the TUI — use browser tabs or `?view=<name>` here) stay in the TUI.
- **Engine RSS sampling** (`ps`-based) stays in the TUI; the web shows the
  engine's own and module-reported RAM via `module_list`.
- **Module-manager columns:** column resize (`Shift+A/D` or `Shift+Left/Right`)
  and `Shift+W/S` stage moves rewrite host config/state in the TUI and are not
  exposed as engine queries; the web uses fixed column widths and shows
  positions from `module_list`.
- **Duplicated modules:** a duplicate is an engine alias sharing the source
  directory/manifest, survives discovery rescans while the engine runs, and is
  registered auto-approved; like the TUI duplicate it is not re-created from the
  manifest after a full engine restart.
- **User management leftovers:** global block/unblock is not offered in the web
  UI because the engine requires a verified mod/admin/owner *actor* identity
  (the control surface cannot impersonate a chat user), and the per-user
  `user_activity` drill-down is not rendered; the corresponding engine queries
  remain available to the TUI.
- **Stream manager:** thumbnail drag-and-drop from the desktop is TUI-only; the
  web accepts a typed/pasted path. The stream-control fields and adapter apply
  statuses are otherwise in parity.
- **Config editor:** `.env` values are write-only/masked (the engine never sends
  secrets), and `config.json` is edited as validated raw JSON text.
