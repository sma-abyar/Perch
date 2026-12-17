# Compatibility record

Baseline: OpenCode Desktop 2.6.0 on Windows, contract 1.21, plugin manifest schema pinned at tag `v2.6.0` (commit [`9399e28ed575268f8fedd04d790b7c32c0352b54`](https://github.com/anomalyco/opencode/tree/9399e28ed575268f8fedd04d790b7c32c0352b54), 2026-12-17T07:44:48Z).

## Local diagnostics

- [x] `scripts/probe.ps1` run with PowerShell 7 (`pwsh` 7 downloaded to a temporary folder because it is not installed system-wide):
  `OpenCode 2.6.0` / `Session list OK` / `permission list OK` / `form list OK`, exit 0.
- [x] Bundled CLI `opencode-cli.exe --version` reports `opencode v2.6.0`; `service status` reports a loopback URL (`http://127.0.0.1:28894`). No service restart was performed: stopping the user's live service is prohibited by the brief. Service identity after a restart therefore remains **unverified**.
- [x] Unauthenticated `GET /api/session?limit=1` to the loopback URL returns HTTP 401.
- [x] Read-only CLI collection reads succeeded. Sanitized response shapes:
  - `GET /api/session?limit=1` → `{ data: SessionInfo[], cursor: { previous: string, next: string } }`.
  - `SessionInfo` observed fields: `id:string`, `projectID:string`, `agent?:string`, `model?:{id:string,providerID:string,variant?:string}`, `cost:number`, `tokens:{input:number,output:number,reasoning:number,cache:{read:number,write:number}}`, `time:{created:number,updated:number,busy?:number,idle?:number,viewed?:number,archived?:number}`, `title?:string`, `permissions?:Array<{action,resource,effect}>`, `location:{directory:string}`. Optional `parentID`, `outcome`, `subpath`, `metadata`, `revert` are present in the pinned schema but absent from this sample.
  - `GET /api/session/{id}` → `{ data: SessionInfo }`.
  - `GET /api/session/{id}/permission` and `/form` → `{ data: [] }` (no live pending items were present; item shapes are from the pinned schema and synthetic fixtures).
  - `GET /api/permission/request?location[directory]=<encoded>` → `{ location:{directory}, data: [] }`; the returned directory matched a disposable temp directory. `GET /api/form?location[directory]=...` behaved the same.
- [x] A session created by the running Desktop window appeared in the CLI list by ID and directory (values redacted). A second disposable directory was verified for location queries; no second session was created because writing to the user's live server is disallowed.
- [x] Probe script does not call replies and no writes were sent to the live service.

## Pinned upstream references

- [Plugin guide](https://github.com/anomalyco/opencode/blob/9399e28ed575268f8fedd04d790b7c32c0352b54/packages/desktop/crates/opencode-plugin-spec/docs/writing-a-plugin.md)
- [Contract 1.21 API](https://github.com/anomalyco/opencode/blob/9399e28ed575268f8fedd04d790b7c32c0352b54/packages/desktop/crates/opencode-plugin-spec/docs/api.md)
- [Manifest schema](https://github.com/anomalyco/opencode/blob/9399e28ed575268f8fedd04d790b7c32c0352b54/packages/desktop/plugins/plugin.schema.json)
- [Permission HTTP handler](https://github.com/anomalyco/opencode/blob/9399e28ed575268f8fedd04d790b7c32c0352b54/packages/server/src/handlers/permission.ts)
- [Form HTTP handler](https://github.com/anomalyco/opencode/blob/9399e28ed575268f8fedd04d790b7c32c0352b54/packages/server/src/handlers/form.ts)
- [Location middleware](https://github.com/anomalyco/opencode/blob/9399e28ed575268f8fedd04d790b7c32c0352b54/packages/server/src/location.ts)
- [API wire types](https://github.com/anomalyco/opencode/blob/9399e28ed575268f8fedd04d790b7c32c0352b54/packages/cli-rs/crates/api-types/src/types.rs)
- [Plugin client operations](https://github.com/anomalyco/opencode/blob/9399e28ed575268f8fedd04d790b7c32c0352b54/packages/cli-rs/crates/plugin/src/operations.json)
- [Host request dispatch / location scope](https://github.com/anomalyco/opencode/blob/9399e28ed575268f8fedd04d790b7c32c0352b54/packages/desktop/crates/opencode-kit/src/integration.rs)
- [Host event delivery](https://github.com/anomalyco/opencode/blob/9399e28ed575268f8fedd04d790b7c32c0352b54/packages/desktop/apps/desktop/src/plugin_host/runtime/lifecycle/signals.rs)
- [Host auxiliary windows](https://github.com/anomalyco/opencode/blob/9399e28ed575268f8fedd04d790b7c32c0352b54/packages/desktop/apps/desktop/src/plugin_host/aux_windows/machine.rs)

## Wire mapping and assumptions

| Concept | Pinned wire fields | Notes |
| --- | --- | --- |
| Service | `ServerInfo.key = "local"`, `Servers.Endpoint("local")` | Perch only talks to `{ server: "local" }`; a tab switch to a remote server never changes the target. `Server.RequestAsync` non-GET requires host `server-write` consent. |
| Session | `SessionInfo.id`, `location.directory`, `projectID` | Key = service + location + session ID. Distinct projects with identical titles remain distinct. |
| Child/owner | `SessionInfo.parentID`; permission/form `sessionID` | A subagent child is grouped under its root session for rows; replies use the actual request `sessionID` owner. |
| Pending permission | `PermissionRequest { id, sessionID, action, resources[], save?, metadata?, source?, message? }` | `GET /api/session/{id}/permission`, `GET /api/session/{id}/permission/{requestID}`, location-scoped `GET /api/permission/request?location[directory]=...`. Session `permissions` config rules are **never** treated as pending requests. |
| Pending form | `FormInfo { id, sessionID, title, fields, metadata? }` | Location-scoped `GET /api/form?location[directory]=...` plus `GET /api/session/{id}/form`. Forms are answer-only in OpenCode; Perch never replies to forms. |
| Reply | `POST /api/session/{sessionID}/permission/{requestID}/reply` with `{ decision: "once" \| "reject" }` (schema also allows `"always"`, never used) | Success is 204. Declared errors: 400, 401, 404. Missing/already-resolved request returns 404 (`PermissionNotFoundError`); wrong owner returns 404. Perch classifies 404 as "resolved elsewhere/conflict", 400/401/403/409/503 as unavailable, transport/timeout/5xx as unknown delivery and never retries automatically. |
| Form reply | `POST /api/session/{id}/form/{formID}/reply` | Not called by Perch. |
| Location scope | `?location[directory]=<encoded>` and `x-opencode-directory: <encoded>` header; `Server.RequestAsync(..., { directory })` appends both | Verified in `location.ts` and `integration.rs`. Location query requests default to the server process cwd when omitted, so Perch always sends tracked locations explicitly. |
| Busy/running | `session.status` `{ sessionID, status: { type: "busy" } }`; `SessionInfo.time.busy > time.idle` | Tool completion does not prove a turn finished. |
| Retry | `session.status` `{ sessionID, status: { type: "retry", attempt, message, next, action? } }` | `next` is a timestamp in ms. |
| Idle | `session.idle` `{ sessionID }`; `session.status` `{ status: { type: "idle" } }` | Idle alone means idle, not success. |
| Terminal | `SessionInfo.outcome` (`succeeded`/`failed`/`interrupted`) refreshed via `GET /api/session/{id}`; `session.execution.*` events carry outcome in host enrichment | Perch only shows green success after a fresh detail read confirms `outcome === "succeeded"`. |
| Tool activity | `session.tool.called { sessionID, assistantMessageID, id, input, executed }`; `.success { ..., content, metadata?, executed }`; `.failed { ..., error, content?, metadata?, executed }`; `session.tool.input.started { sessionID, assistantMessageID, id, name }` maps call id → tool name | `id` is the tool call ID; `assistantMessageID` identifies the assistant message/turn context. Activity list is capped at 50 in memory per session. |
| Events | `session.`, `permission.`, `form.` prefixes with `{ server: "local" }`; validated types: `session.status`, `session.idle`, `session.tool.called`, `session.tool.success`, `session.tool.failed`, `permission.asked`, `permission.replied`, `form.created`, `form.replied`, `form.cancelled`; unknown/malformed events trigger a refresh | Token deltas (`session.text.delta`, `session.reasoning.delta`, etc.) are ignored. |
| Event identity | **Host limitation:** contract 1.21 `ServerEvent` exposes only `type`, `data`, `serverId` (and optional `directory`, not populated by the current host builder). The host strips top-level SSE `id` and `created`; it adds `eventCreated` to some `data` payloads (`permission.*`, `form.created`, `session.execution.*`, session lifecycle) and moves top-level `location` to `data.eventLocation`. | Perch deduplicates with `eventID`/`executionEventID`/`eventCreated` when present, otherwise a bounded fingerprint of type + identity fields, and reconciles by resnapshot. This is the host-observable equivalent of event-ID deduplication. |

## Host capability notes

- Window registration: `ctx.AddWindow(WindowSpec)` requires capability `windows` (enforced by host bridge `ContributionKind::Window`). `Windows.Open`/`Close`/`IsOpen` are available in the window half; `Windows.Open` on an open window updates attributes and focuses it, so Perch updates content through Rune signals and never reopens it on events.
- No contract 1.21 method exposes work-area/monitor geometry. `WindowOpenOptions.x/y` are only safe with verified coordinates, so Perch omits them and lets the OS/host place the window; the default is now a framed movable window with an OS title bar for manual placement, with the frameless overlay as the host-placed alternative. `Windows.Open` on an open window can update width/height (used for content-sized height) but ignores x/y, so a frameless window cannot be drag-moved through the plugin API.
- `Notifications.Notify` follows host notification policy and supports an `id` deduplication key (`since 1.15`). `App.SetBadge`/header badge retains the review count in quiet mode.
- `Tabs.Open({ server: "local", sessionId })` is the only verified session link; when it returns null the UI offers Copy session ID and explains how to find the session in OpenCode.
- Host `ServerEvent` delivery is scoped to the window's active server by the host event bus; explicit `{ server: "local" }` filters correctly, and periodic `RequestAsync({ server: "local" })` reconciliation keeps local data accurate even if a tab switches to a remote server.

## Final host verification (M6)

- `node --test` → **62 tests pass** (reducer/domain, transport, view, fake-host controller and manifest schema tests), including reduced-motion suppression, frame-driven screen transitions, content-sized window height, preference migration and the framed movable window toggle.
- Real host motion check (without `--reduced-motion`): overview/review/run views rendered with `enter`/`exit`, `layout`, `hoverTransition`, `pressScale`, `bounce` and `loop` props with no plugin stderr errors. The host validates `loop` durations strictly: `"spin:2.4s"` fails with `"2.4s" is not a number`; numeric seconds `"spin:2.4"` is the accepted form (fixed).
- Real host framing/size/motion check (after the default-window follow-up): opening the demo shows the default framed movable `Perch` window at 488×392 physical (376×276 logical content at 125% scaling, five demo rows + titlebar). A real Win32 mouse drag on its title bar moved it exactly `-80,+60` px; clicking a running row resized the window to 488×447 physical (320 logical detail height) and captured mid-animation frames showed the new view fading/sliding in over 180 ms before settling; returning to the overview shrank it back to the content height. The frameless overlay (optional mode) is host-placed and cannot be dragged; presence `enter`/`exit` props on swapped root keys did not replay across aux-window renders, so screen entrances are frame-driven with `opacity`/`offset` instead (row/button hover/press bounce and spinner `loop` props remain host-driven).
- `node scripts/validate.mjs` → `manifest OK: perch 0.1.0 (contract 1.21)`; the monitor-only manifest also validates.
- `node scripts/measure.mjs` → synthetic in-process Node reducer/selector over 20 changes: p50 **0.895 ms**, p95 **2.559 ms**, max **6.579 ms**. This is not an end-to-end Desktop frame latency measurement.
- Real host `--plugin-index --plugin-dir .\plugin --snap ... --reduced-motion --no-local-server` with isolated `RUNE_DIRS_ROOT`:
  `plugin index: plugin: perch 0.1.0 (contract 1.21, Dev, On)` and commands `perch.toggle`, `perch.pin`, `perch.quiet`, `perch.status`, `perch.movable`, `perch.demo`; exit 0; no plugin error in stderr.
- Real isolated overlay window (temporary test copy auto-opening the explicit SIMULATED demo): window title `Perch`, visible, logical 376×320 (physical 470×400 at Windows 125% scaling), topmost frameless transparent overlay; minimizing the isolated Desktop main window kept Perch visible; a real Win32 mouse click on the pending row opened review and a real click on `Allow once` produced the `Allowed once` state; `WM_CLOSE` closed the window while the process stayed alive. Demo made zero host reads/writes.
- Screenshots captured from that real host run (cropped to the Perch window only): `docs/screenshots/*-demo.png`.
- Clean-profile install check: copying the plugin to `<RUNE_DIRS_ROOT>\data\rune-opencode\plugins\perch` and running `--plugin-index` printed `plugin: perch 0.1.0 (contract 1.21, Installed, Waiting for your OK)` with no commands contributed (trust gate). Deleting that folder and rerunning removed the `perch` line.
- Packaging: `scripts/package.ps1` built `dist/perch-0.1.0.zip` and `dist/perch-0.1.0-monitor-only.zip` with root `plugin.toml`/`init.js`/`mode.js`/`domain.js`/`transport.js`/`view.js`, no `.cjs`, native binary, Node runtime, credentials, tests or fixtures; `.sha256` files written.

## Live isolated permission round-trip and trust lifecycle (follow-up verification)

All of this ran against a disposable isolated `RUNE_DIRS_ROOT` + isolated `opencode serve` (own XDG dirs, Basic password, 2.6.0); the user's live service, real profile and existing sessions were not touched.

- **Real pending permission → Allow once:** created a disposable session with `permissions:[{action:"bash",resource:"*",effect:"ask"}]`, then a real pending request via `POST /api/session/:id/permission?location[directory]=<disposable project>` (`effect:"ask"`). Perch displayed `1 needs review` / `Review bash` in a real `Perch` window. A real mouse click on the row opened the permission screen (Tool `bash`, Target/command `echo perch-live-test`, Source `tool · msg_live · call_live`, Metadata). A real mouse click on **Allow once** showed `Allowed once`; the server pending list became empty and `/api/permission/saved` stayed empty. A local logging proxy in front of the isolated server recorded exactly **one** `POST /api/session/<id>/permission/<id>/reply?location[directory]=<project>` with body `{"decision":"once"}`, response **204**.
- **Real pending permission → Deny:** created a second pending request (`echo perch-deny-test`). Real clicks on the row and **Deny** showed `Denied`; pending became empty and saved stayed empty. The proxy recorded exactly **one** POST with body `{"decision":"reject"}`, response **204**.
- **Real trust prompt:** installed a copy of the plugin (only an auto-open injection added for this test) at `<RUNE_DIRS_ROOT>\data\rune-opencode\plugins\perch` and launched Desktop without `--plugin-dir`. The real dialog **Enable plugin "Perch"?** (badge `Installed`, source path, `server-write` and `windows` capabilities) appeared. A real click on **Enable** saved `plugins: record saving: perch enabled=true trusted=<hash>` / `record saved` and opened the Perch window.
- **Settings › Extensions › Plugins lifecycle:** the real settings page showed `Perch 0.1.0`, `Installed · On`, capabilities `server-write, windows`, Reload and the on switch. A real click on **Reload** logged `plugin perch: reloaded: compile 15.898 ms off the UI thread, swap 7.562 ms on it` and the Perch window reopened. A real click on the switch saved `perch enabled=false trusted=none`, closed the Perch window and showed `Installed · Off`.

## Known unverified items

- The live approval round-trip used a disposable isolated server and a real pending permission created through the host API; it did not exercise a model-initiated tool approval against the user's live service. Form hand-off (`Answer in OpenCode` / Copy session ID) is still covered only by fake-host/domain/view tests and the explicit simulated demo.
- Service identity across a restart was not checked (would require stopping the user's live service).
- Real Desktop frame latency, 30-minute idle CPU/memory/process count, focus while typing elsewhere, scaling 150%/200%, negative monitor coordinates, unplug/sleep/restart and notification behavior while minimized were not measured on real hardware; automated tests cover the state logic, polling/reconnect, stale/wake resnapshot and notification policy.
- Host contract 1.21 lacks top-level event IDs/directory on `ServerEvent`, work-area geometry and a direct resize/move API for a frameless window; the framed default window is movable, content height is applied through `Windows.Open` on open or focused changes, and the frameless overlay is host-placed and not draggable. These limits are documented above and in README.
- Absence of legacy Electron `.cjs` bundle errors is based on clean isolated stderr/log evidence; no live legacy-plugin migration test was run.
