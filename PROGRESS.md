# Perch progress

Resume here after context loss. Plan: `PLAN.md`; design: `DESIGN.md`; compatibility evidence: `docs/compatibility.md`.

## Current state

- Branch: `perch-implementation` (created from `main` at `3899a1d`).
- Plugin version: `0.1.0`, contract `1.21`, capabilities `["windows", "server-write"]`, stores `preferences`, `pinned`.
- All milestones M0–M6 have implementation and automated evidence; gaps are listed below and in `docs/compatibility.md`.

## Milestones

### M0 · Prove compatibility first — complete (with recorded gaps)

- [x] Ran `scripts/probe.ps1` with PowerShell 7 (temporary 7.4.6 copy; pwsh not installed system-wide): `OpenCode 2.6.0`, `Session list OK`, `permission list OK`, `form list OK`, exit 0.
- [x] Sanitized live wire shapes (session list/detail, permission/form empty lists, location-scoped permission/form query with disposable temp directory, unauthenticated 401) recorded in `docs/compatibility.md`.
- [x] Inspected pinned v2.6.0 source (commit `9399e28ed575268f8fedd04d790b7c32c0352b54`): route handlers, location middleware, API wire types, plugin client operations, host integration/request/event/window code; mapped pending/reply/form/tool/busy/retry/idle/terminal fields and assumptions.
- [x] Pinned `plugin.schema.json` at `schemas/plugin.schema.json`; manifest validates in `tests/manifest.test.mjs` and `node scripts/validate.mjs`.
- [x] Real host load with final manifest (`opencode-desktop --plugin-index --plugin-dir .\plugin --snap ... --no-local-server` with isolated `RUNE_DIRS_ROOT`): `plugin: perch 0.1.0 (contract 1.21, Dev, On)`, five commands listed, exit 0.
- [x] Real overlay window in isolated real Desktop: title `Perch`, logical 376×320 (470×400 physical at 125%), visible, always-on-top frameless transparent overlay; minimize isolated Desktop main window kept Perch visible; real mouse click opened pending review and a second real click on Allow once changed the demo to `Allowed once`; `WM_CLOSE` closed the overlay while the process stayed alive.
- [x] Clean-profile install probe: copied plugin to `<isolated-root>\data\rune-opencode\plugins\perch`; `--plugin-index` printed `Installed, Waiting for your OK` (first-run capability/trust gate) and no commands (not run before OK); deleting the folder and rerunning removed the `perch` line.
- [x] Confirmed no legacy Electron `.cjs` error and no legacy `.cjs` file exists in the distributable.

Gaps recorded for M0: no live pending permission/form existed read-only; real reply round-trip was exercised only in fake-host tests and demo-simulated UI; service identity across restart was not tested because stopping the user's live service is prohibited; UI acceptance of the trust prompt/reload/disable switch was not automated (install state and removal were verified; `--plugin-dir` runs trusted without prompt).

### M1 · Build a vertical slice — complete

- `plugin/domain.js`: pure reducer, keyed sessions/pending IDs, event schema validation, dedup, ordering, activity summaries, review binding/digest, notifications, demo.
- `plugin/transport.js`: allowlisted local-only reads, paginated sessions, location-scoped permission/form reads, guarded single-use reply classification, event subscription helper, concurrency limit.
- `plugin/view.js`: Rune UI for overview/compact/run/review/form/picker/empty/error states with explicit dark palette controls, accessibility labels, plain-text escaping, stationary footers and scrollable content.
- `plugin/init.js`: window registration (primary + framed fallback), commands, settings page, stores, ownership lease, bootstrap subscribe-and-buffer, cursor paging, pinned/open detail refresh, pending reads across locations, dirty reconcile, polling/reconcile scheduling, notifications, review lock/verify/reply flow, picker paging/search, lifecycle cleanup.
- `plugin/mode.js`: monitor-only packaging switch.
- Fake-host demo is isolated from writes, explicitly labelled SIMULATED and never automatic.

### M2 · Keep five sessions accurate — complete (automated + real demo)

- Pinned max five, searchable cursor paging with repeated-cursor guard, pinned details refreshed outside pages, sixth pending reachable, all pending exposed even unpinned.
- Child grouping with actual owner reply, same-title/different-project distinction, stable ordering/freeze during interaction, archived/historical idle excluded.
- Buffered event bootstrap + dirty-key reconcile; token deltas ignored; malformed/unknown events trigger refresh; duplicate events deduped; generation/snapshot sequence discards obsolete completions.
- Status priority pending > running > retrying > failed > interrupted > completed > idle > unknown; verified outcome only from fresh detail; idle alone stays idle; running timer never reset on repaint.
- Stream disconnect marks stale/disabled; reconnect and visibility wake resnapshot before enabling actions; 30 s reconciliation; polling mode 3 s active / 10 s idle / 30 s inventory; bounded concurrency 2; 5 s request timeout; skip overlapping cycles; degraded coverage surfaced.
- Idle CPU improvement: when no window is open or no running timer, ticks update state without redrawing.

### M3 · Review requests safely — complete (automated + real demo)

- Full scrollable plain-text review with tool/target/command/message/source/scope/metadata; control/bidi escaping; ambiguous scope hides decisions.
- Binding tuple generation/location/owner/requestId/payload digest; lock on click; fresh pending read + full digest/field verification; changed/resolved/offline/stale invalidates review.
- Exactly once POST with `{ decision: "once" }` or `{ decision: "reject" }`; never `"always"`; never persists allow rules; no automatic retry on timeout/unknown; conflict/resolved reconciles; focus stays on resolved item and never jumps to another approval.
- Forms separate summary/hand-off, verified Tabs.Open fallback to Copy session ID, no form replies.
- `server-write` capability, local/live/ready/health/CanWrite/generation prechecks, explicit `{server:"local"}` options, allowlisted routes, encoded IDs; monitor-only build disables replies.

### M4 · Window and notifications — complete (automated + real demo)

- Primary/framed window contributions, `Windows.IsOpen` before Open, commands and settings (including `perch.movable` / **Toggle framed movable window**), compact/framed/quiet preferences via stores, ownership lease, lifecycle timer/signal cleanup. The framed movable window is now the default (migrating old stored preferences once with `windowRevision: 2`); the frameless overlay is the alternative mode.
- Animations: host-driven `layout`, `hoverTransition`, `pressScale`, `bounce`, `loop` props (validated in real host, including numeric-seconds `loop: "spin:2.4"`), plus a frame-driven 180 ms fade/slide (`opacity`/`offset`) for screen changes because presence `enter`/`exit` on swapped root keys did not replay in aux-window renders (host memoizes the body subtree). All are suppressed when `view.reducedMotion` is true.
- Content-sized window height: overview = 44 header + rows (38 each) + footer/chrome capped at 320 (one row 124, up to 7 rows 320; compact 44; detail/review/picker 320; empty/message 220). Applied on open and explicit/focused changes via `Windows.Open(width, height)`; unfocused state updates never call Open, so focus is not stolen from the editor.
- Notifications aggregate simultaneous pending, once per pending key, once per verified terminal transition, initial history silent, reconnect suppress repeats, quiet suppresses notifications/announcements while badge/App.SetBadge persists; notification click never submits.
- Real minimize isolated Desktop still left overlay visible; real click interaction, close overlay verified.
- Work-area geometry unavailable in contract 1.21: framed movable default + host-placed frameless alternative; stable scrollable height with content-sized windows. Real host follow-up check: default framed `Perch` window opened at 488×392 physical (376×276 logical at 125% for five demo rows), a real title-bar drag moved it `-80,+60` px exactly, clicking a running row grew it to 488×447 physical (320 logical detail) with a captured mid-animation frame showing fade+slide, and Back shrank it to content height. The frameless alternative remains host-placed and not draggable (Windows.Open on an open window ignores x/y).

### M5 · Prove the behavior — automated complete, hardware gaps recorded

- `node --test`: 62 tests pass (domain, transport, view, fake-host init scenarios, manifest), including reduced-motion suppression, frame-driven screen transition timing/settling, content-sized height + focused-only resizing, legacy preference migration and the framed movable default/toggle.
- Scenarios covered: five-row overview counts; same-title projects + child blocked exact owner reply; double click/two requests/other client resolves first (at most one POST); timeout after server accepted (one POST, no replay, fresh snapshot removes); late snapshot/duplicate event/lost stream/resume; >50 sessions paging + pinned old run; no-service/401/empty/malformed distinct and recoverable; Persian/safe text + multiline/malicious plain text; quiet/restart-style badge freshness/no historical flood; forms no writes; demo isolated; monitor-only disabled; polling/reconnect/wake; compact toggle persists after host Store.Changed with no payload.
- `node scripts/measure.mjs` (synthetic in-process Node reducer/selector over 20 changes): p50 0.895 ms, p95 2.559 ms, max 6.579 ms. This is **not** end-to-end Desktop frame latency; streaming/polling host targets are not measured on real hardware.
- Real host screenshots captured with synthetic demo data in isolated profile at 125% scaling; see `docs/screenshots/`.
- Live isolated end-to-end test (own `RUNE_DIRS_ROOT` + isolated `opencode serve`, user's live service untouched): real pending permission created via `POST /api/session/:id/permission?location[directory]=...` with a session `bash: ask` rule; Perch showed `1 needs review`/`Review bash`; real mouse clicks opened review and **Allow once** produced `Allowed once`, pending empty, saved empty. A local logging proxy recorded exactly one POST to `/api/session/<id>/permission/<id>/reply?location[...]` with body `{"decision":"once"}` → 204. The same flow for a second request with **Deny** produced `Denied`, pending/saved empty, and exactly one POST with body `{"decision":"reject"}` → 204.
- Real trust/settings lifecycle in an isolated installed profile (no `--plugin-dir`): real **Enable plugin "Perch"?** dialog showed Installed v0.1.0, source path and `server-write` + `windows`; real click **Enable** saved `enabled=true trusted=<hash>` and opened Perch. Settings › Extensions › Plugins showed `Installed · On`; real click **Reload** logged `plugin perch: reloaded...` and reopened Perch; real click switch saved `enabled=false trusted=none`, closed Perch and showed `Installed · Off`.

Untested hardware/host: 30-minute CPU/memory/process-count idle measurement, focus while typing in another application, Windows scaling 150%/200%, negative monitor coordinates, monitor unplug, sleep/restart, minimized Desktop notification policy behavior beyond window visibility, live form hand-off against a real server, and service identity across restart. The live permission test did not run a model-initiated tool approval on the user's real service.

### M6 · Deliver — complete (with release separation and gaps)

- [x] `node --test`, manifest schema validation and packaging script pass.
- [x] CI workflow `.github/workflows/ci.yml` runs tests, validation, synthetic measurement and package checks on Windows (no release publication).
- [x] `scripts/package.ps1` builds `dist/perch-0.1.0.zip` and `dist/perch-0.1.0-monitor-only.zip` with root `plugin.toml`/`init.js`, local modules only, no `.cjs`, native binaries, credentials, fixtures or Node runtime files; writes `.sha256` checksums; validates both manifests against pinned schema.
- [x] Final checksums recorded after final package build (see `dist/*.sha256`; values printed in final report):
  - `dist/perch-0.1.0.zip` → `da1cde5abfbf77bbee346bd305655ad5acc71cccf9bb9fc25b0c547e59ee8061`
  - `dist/perch-0.1.0-monitor-only.zip` → `a607dc92f05ca674b98a2b62e7caf6696eb9bc849d85a4ea18d68bace3d2620b`
- [x] Real isolated install state (`Waiting for your OK`) and removal verified; dev `--plugin-dir` load/commands verified.
- [x] Live permission round-trip verified in an isolated disposable profile (real pending permission → real Allow once and Deny clicks; exactly one POST each with `{"decision":"once"}` / `{"decision":"reject"}`, 204; pending empty; saved empty).
- [x] Real trust prompt Enable, Settings › Extensions › Plugins Reload and Disable switch verified in the isolated installed profile.
- [x] Setup, compatibility, screenshots, limitations, privacy, monitoring-only and uninstall documented in README/docs.
- [x] The user's real live service/sessions were not modified; model-initiated live approval and live form hand-off remain untested and are documented as gaps.

## Key commands and evidence

```text
pwsh -NoProfile -File ./scripts/probe.ps1                 -> OpenCode 2.6.0, lists OK, exit 0
node --test                                                -> 62 pass, 0 fail
node scripts/validate.mjs                                  -> manifest OK: perch 0.1.0 (contract 1.21)
node scripts/measure.mjs                                   -> p50 0.895 ms, p95 2.559 ms, max 6.579 ms (synthetic)
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/package.ps1 -> both archives + checksums
opencode-desktop --plugin-index --plugin-dir .\plugin ...   -> perch 0.1.0 (contract 1.21, Dev, On), 6 commands
opencode-desktop --plugin-index (isolated installed folder) -> Installed, Waiting for your OK
live isolated round-trip                                   -> Allow once/Deny: one POST each, 204, pending empty, saved empty
real trust/settings lifecycle                              -> Enable prompt, Reload, Disable switch verified
```

## Risks / gaps

- Live permission reply round-trip is verified only on an isolated disposable server with a real pending permission created via the host API; a model-initiated tool approval and live form hand-off against the user's real service remain untested (fake-host/guarded-transport tests and the explicit simulated UI cover forms).
- Host real window frame latency, idle CPU/memory over 30 minutes, multi-monitor scaling/negative coordinates/unplug/sleep and notification behavior while minimized/quiet on real Desktop remain unmeasured/unverified.
- Service identity across a restart was not tested (would require stopping the user's live service).
- Host contract 1.21 lacks event IDs/directory on `ServerEvent`, work-area geometry and a move/resize API for frameless windows; the framed movable window is now default, content height is applied through `Windows.Open` on open/focused changes, and the frameless overlay remains host-placed/non-draggable.
