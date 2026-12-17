# Perch implementation plan

## Target and evidence

Ship an installable Psychoscript GUI plugin for OpenCode Desktop 2.6.0 on Windows. One floating Rune window shows five or more sessions while the editor has focus. Support per-request decisions on the local server. Remote servers, bulk approvals and running after the host exits are out of scope.

The [2.6 migration](https://github.com/anomalyco/opencode/releases/tag/v2.6.0) retires the Electron GUI bundle used by [Island](https://github.com/hamzasoussi53/opencode-island). Follow the [tagged plugin guide](https://github.com/anomalyco/opencode/blob/v2.6.0/packages/desktop/crates/opencode-plugin-spec/docs/writing-a-plugin.md) and [contract 1.21](https://github.com/anomalyco/opencode/blob/v2.6.0/packages/desktop/crates/opencode-plugin-spec/docs/api.md). Use plain CommonJS .js source and Rune UI nodes. No Electron, .cjs, browser DOM, native plugin binary, Tauri companion or private host APIs. Rust is a host implementation detail. Revisit a separate app only if a documented blocker prevents core functionality and the product scope is reconsidered.

Use the [server reference](https://opencode.ai/docs/server/) for discovery and [tagged source](https://github.com/anomalyco/opencode/tree/v2.6.0) for exact wire semantics. Recheck on upgrades. On the baseline installation the bundled CLI reported 2.6.0, service status returned a loopback URL, unauthenticated HTTP returned 401 and the CLI successfully read these collections.

| Operation | Baseline or required proof |
| --- | --- |
| GET /api/session?limit=1 | data array, cursor. A sample had id, projectID, location, model, title, outcome and time including busy and idle. Fields may be absent. |
| GET /api/session/{sessionID} | data object. Refresh a pinned session missing from a page. |
| GET /api/session/{sessionID}/permission and /api/session/{sessionID}/form | data arrays. Validate nonempty item schemas during M0. Never infer pending requests from a session's permissions configuration. |
| GET /api/permission/request | Location-scoped pending list. Verify location[directory] encoding and coverage before using as an optimization. |
| GET /api/event | Volatile event stream. Verify transport, framing, version and scope. No guaranteed replay. |
| POST /api/session/{sessionID}/permission/{requestID}/reply | Documented success is 204. Verify exact decision body, rejection semantics and host response behavior in isolation. |

## M0 · Prove compatibility first

1. As a diagnostic only, run the probe with PowerShell 7. Prefer the bundled CLI, then a user-selected trusted absolute executable. Check its own version. Record the version, upstream commit, relevant source links and sanitized field types in docs/compatibility.md. Avoid npm latest and v1 examples.
2. In a disposable project compare a known Desktop session with the CLI list by ID. Verify a second directory. Confirm service identity after restart. Never start a second server as a shortcut. Make unsupported versions and isolated standalone sessions explicit.
3. Inspect tagged route decoders, service client and event definitions. Map pending, reply, form, tool, busy, retry, interruption and terminal states. Confirm which fields identify the session, child, turn, request and location. Validate with synthetic data or a disposable session. Document every assumption. A tool execution ending does not prove a turn finished.
4. Build a minimal loadable plugin first. Start with this manifest in plugin/plugin.toml and plugin/init.js as its sibling. Omit server-write until M3. Validate against the [versioned schema](https://github.com/anomalyco/opencode/blob/v2.6.0/packages/desktop/plugins/plugin.schema.json).

```toml
id = "perch"
name = "Perch"
version = "0.1.0"
contract = "1.21"
entry = "init.js"
capabilities = ["windows"]
```

5. Export plugin.defineWindow from init.js following the tagged sample. Register ctx.AddWindow with a unique id, title, logical width and height, alwaysOnTop, frameless, transparent, clickThrough false and a render callback. Use ctx.services.Windows.Open from an explicit command. Verify a clickable Rune control over another app, minimize Desktop, switch tabs and close the overlay. Check focus, transparency and cleanup. Record actual behavior and capability gaps. Confirm install works from a clean profile before polishing visuals.

## M1 · Build a vertical slice

Use plain Psychoscript-compatible JS. Keep a single installable folder. Consult the guide for supported local imports and globals. Use Node only for development tests outside the plugin.

| Path | Responsibility |
| --- | --- |
| plugin/init.js | Window registration, commands, settings and lifecycle cleanup |
| plugin/transport.js | Host server reads, event normalization, guarded replies |
| plugin/domain.js | Pure reducer, keyed decisions, sorting, notification policy |
| plugin/view.js | Rune nodes, keyboard and pointer handlers, accessible labels |
| tests/ | Mock host signals, fake clock, synthetic wire fixtures and assertions |

Read ctx.services.Sessions.List and Open for immediate context. Reconcile using Server.RequestAsync with explicit local server and directory as supported. Subscribe via Server.OnEvent for session, permission and form prefixes with server set to local. Observe Server.Connected and Sessions.Changed. Keep async work outside render. Verify how paths, response bodies and event envelopes are represented in this host. Never spawn the CLI at runtime or read credentials. Provide a fake-host demo isolated from all writes.

## M2 · Keep five sessions accurate

- Key by service identity plus location and session ID. Keep parent links. A child waiting for approval makes its parent visible with a child label. Reply using the actual owner. Group children without double counting. Keep distinct projects even with identical titles.
- Let users pin five sessions via searchable paginated picker, unpin and follow new runs automatically. Default to pending, running, pinned, then recent. Exclude archived and historical idle rows by default. Allow scrolling beyond five. Always expose all pending items, including unpinned sessions. Preserve stable order within each group. Freeze row positions during interaction.
- Bootstrap by subscribing and buffering, then load pages, pinned details, pending permissions and forms across tracked locations. Follow cursor.next, guard repeated cursors. Use event IDs for deduplication. Reconcile dirty keys after the snapshot, especially when event ordering is ambiguous. Discard old generations after reconnect. Treat malformed or unknown events as a reason to refresh affected data.
- Validate session.status, session.idle, session.tool.called, session.tool.success, session.tool.failed, permission.asked, permission.replied, form.created, form.replied and form.cancelled against the pinned schema. Ignore token deltas. Cap activity at 50 summaries per session in memory. Emit at most 10 UI updates per second, immediately for pending decisions.
- Model connection separately from activity. Pending permission or form takes visual priority over running, then retrying, failed, interrupted, completed, idle and unknown. Keep all pending IDs. Only show success for a verified successful turn. Idle alone means idle. Use server times where proven, monotonic elapsed time otherwise. Never reset a running timer on repaint.
- Stream disconnect or overflow marks state stale and disables writes. Let the host own reconnection. On reconnect or wake, resnapshot before enabling actions. Reconcile every 30 seconds even when streaming. In polling mode refresh tracked activity and pending requests every 3 seconds, idle every 10 seconds, inventory every 30 seconds. Bound concurrency to two, skip overlapping cycles, time out individual reads at 5 seconds and ignore obsolete completions. Measure host request cost and batch by location where supported. Surface degraded coverage if a page or location fails.

## M3 · Review requests safely

1. Show project, session, child owner, tool, full target or command and scope in a scrollable review. Preserve whitespace, escape control and bidirectional characters, render as plain text. If scope is ambiguous or incomplete, direct the user to OpenCode. No default affirmative action.
2. Bind review to an immutable tuple of connection generation, location, owner, request ID and displayed payload digest. On click lock that key, re-fetch pending state and verify every field. If changed, resolved elsewhere, offline or stale, invalidate the review. No submission on keyboard shortcut, hover, notification click or dismissal.
3. Submit exactly once using the verified single-use allow or deny variant. Never persist an allow rule. Distinguish accepted, conflict, unavailable and unknown delivery. After 204 or a matching event reconcile the list. On timeout never automatically retry a write. Require fresh review if still pending. Never transfer focus to a new approval when the old one disappears.
4. Forms are separate. Notify and show a safe question summary. Hand off answering to OpenCode. Use a verified session link when available, otherwise offer Copy session ID and explain how to locate it. Never fabricate a deep link.
5. Add server-write alongside windows in the manifest for replies. Explain its scope to users. Require host consent, live local destination, a matching connection generation and Server.CanWrite before posting with Server.RequestAsync. Never inherit a newly selected remote target. If consent is refused, respect the host's disabled state. Document a windows-only build for monitoring. Allowlist routes, encode IDs, and store only preferences and pinned identifiers via declared plugin stores. No secrets, network, process, terminal or workspace-write capabilities. No telemetry or raw event logs.

## M4 · Window and notifications

Implement DESIGN.md with Rune. Offer Show/Hide Perch, Pin sessions, Quiet mode and connection status via plugin commands and settings. Use Windows.IsOpen before opening. Windows.Open can focus the overlay, so update content through Rune state instead of reopening it on events. Use WindowOpenOptions x/y for verified coordinates only. Provide manual placement when work-area geometry is unavailable. Test a framed movable fallback. Ensure only one window context owns the monitor when several Desktop windows exist. Verify the supported app/window coordination mechanism and tear down signals on reload or close.

Use Notifications.Notify according to host policy once per pending key and once per verified terminal transition for a watched run. Initial history stays silent. Aggregate simultaneous prompts, suppress repeats after reconnect and retain the badge in quiet mode. A toast must never submit a decision. Verify behavior while Desktop is minimized. Document any host lifecycle limits.

## M5 · Prove the behavior

Use node --test for pure JS, a fake ctx for signals and host calls, then test in real Desktop. Verify no decision routes to a remote server after a tab switch, no duplicate windows after reload and no writes in monitor-only mode.

| Scenario | Required observation |
| --- | --- |
| Two running, one pending, one failed, one idle | Five distinct rows. Header shows two running and one review. |
| Same title and request-like IDs in two projects, child blocked | Only exact owner receives the response. Parent count stays correct. |
| Two requests in one session, double click, another client resolves first | At most one write per decision, zero for already resolved. Other request remains. |
| Reply times out after server accepted | No replay, fresh snapshot removes request. |
| Late snapshot, duplicate event, lost stream, resume | No rollback, duplicate toast or actionable stale data. |
| More than 50 sessions, pinned old run, sixth pending | Paging preserves pins and pending remains reachable. |
| No service, 401, empty account, malformed payload | Four distinct recoverable states. Demo never appears automatically. |
| Persian title, long path, multiline command, malicious markup | Readable, isolated text. No execution or hidden approval scope. |
| Quiet mode and restart | Badge persists from fresh data. No historical completion flood. |

Measure five-session latency over 20 synthetic changes. Target p95 under 1 second for streaming and 5 seconds during active polling. Report actual results, CPU at idle, memory and process count after 30 minutes. Test focus while typing elsewhere, Windows scaling 100/150/200%, negative monitor coordinates, unplug, sleep and restart. Record untested hardware explicitly.

## M6 · Deliver

Run node --test and schema validation in CI. Check the distributable contains plugin.toml and init.js at its root, valid local dependencies, no .cjs, native binaries, credentials, development fixtures or Node runtime dependencies. Produce a versioned plugin archive and checksum. Verify the actual installation method against the tagged guide and installed CLI help. Test install, capability prompts, reload, disable and removal with an isolated Windows profile. Confirm the legacy bundle error is absent and that the overlay tracks five real sessions.

Document setup, compatibility, screenshots with synthetic data, limitations, privacy and uninstall steps. A demo, schema check or CLI probe alone cannot establish plugin compatibility. Report any missing live approval round trip or host verification as incomplete.
