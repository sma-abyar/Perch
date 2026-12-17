# Perch

A floating Rune window plugin for **OpenCode Desktop 2.6.0 on Windows** (plugin contract 1.21). Watch five local sessions in one corner of the screen, follow their activity, and review single-use permission requests without losing your place.

**Status:** implemented (`0.1.0`). Installable Psychoscript GUI plugin with `plugin.toml`, `init.js`, `domain.js`, `transport.js`, `view.js` and `mode.js`. No legacy Electron `.cjs` bundle, native binary, standalone app or external server is used.

![Perch overview with simulated data](docs/screenshots/overview-demo.png)

> All screenshots use the explicit **SIMULATED** demo dataset. They were captured from the real OpenCode Desktop 2.6.0 host in an isolated `RUNE_DIRS_ROOT` profile at Windows 125% scaling using a temporary auto-open test copy of the plugin; the shipped plugin never opens automatically and never substitutes demo data for real data.

## What it does

- Shows pending permission/form requests, running and retrying runs first, then up to five pinned sessions, then recent terminal/open sessions in a scrollable list. Historical idle and archived rows are excluded by default.
- Child sessions are grouped under their parent row with a child label; a pending request always replies to its actual owner session and never double-counts the parent.
- Pins up to five sessions with a searchable, cursor-paginated picker. Pinned details are refreshed even when they fall outside a session page.
- Shows verified turn outcomes: green success only after a fresh session detail read confirms `outcome = succeeded`; idle alone stays idle, and a finished tool call does not mark a turn complete.
- Soft motion: opening a project/review/picker fades and slides the content in over 180 ms (frame-driven with `opacity`/`offset`), rows and buttons use a subtle press bounce and hover transition, running/retrying glyphs spin gently, and layout changes animate with `layout`. All of it is suppressed automatically when the host reports reduced motion.
- The window height fits the visible content: one row opens at 124 logical px, grows with rows up to 320, compact stays 44, and detail/review/picker screens use 320 with internal scroll. Resizing only happens when opening, on explicit compact/nav changes, or while the window is focused, so it never steals focus from the editor.
- Review bubbles: shows the full tool, target/command, message, source, scope patterns and metadata in a scrollable plain-text view. Ambiguous scope disables the decision and directs the user to OpenCode.
- Replies use only single-use **Allow once** (`decision: "once"`) or **Deny** (`decision: "reject"`). Each review is bound to connection generation, location, owner session, request ID and a digest of the displayed payload. It is locked on click, re-fetched and verified field by field, then submitted at most once. Never persists allow rules; never automatically retries a timeout.
- Forms are separate: safe question summary plus a verified OpenCode hand-off (or Copy session ID when no link can be opened). Perch never submits form answers.
- Notifications: once per pending key (aggregated for simultaneous prompts) and once per verified terminal transition; initial history is silent; reconnect resnapshots do not repeat; quiet mode keeps the badge but suppresses notifications and announcements. Notifications never submit decisions.
- Explicit **SIMULATED** demo via the command palette, isolated from all host writes. Demo never appears automatically.
- Single monitor owner across multiple Desktop windows via an in-memory lease with hand-over on close.

## Install

### From the archive (normal reply-enabled build)

1. Unpack `dist/perch-0.1.0.zip` into the OpenCode Desktop plugin folder for your channel. On Windows stable builds this is:

   ```text
   %APPDATA%\rune-opencode.stable\plugins\perch\
   ```

   It must contain `plugin.toml`, `init.js`, `domain.js`, `transport.js`, `view.js` and `mode.js` at its root. (The pinned guide writes `%APPDATA%\rune-opencode`; the 2.6.0 source uses the channel-specific `rune-opencode.stable` folder on stable builds.)

2. Start/restart OpenCode Desktop. On first run the host asks **Enable plugin "Perch"?** and lists source provenance and the two requested capabilities:
   - `windows` — register and control the floating Rune windows;
   - `server-write` — send guarded permission replies to the local OpenCode server.
3. Open the command palette and run **Perch: Show / Hide Perch** (or **Perch: Pin sessions…**).
4. Verify loading from a terminal with:

   ```powershell
   opencode-desktop --plugin-index
   ```

   The index should list `perch 0.1.0 (contract 1.21, ...)` and its commands.

### Development / isolated launch

```powershell
opencode-desktop --plugin-dir .\plugin
```

`--plugin-dir` runs the folder without asking. For a disposable profile, set `RUNE_DIRS_ROOT` to a temporary directory for that process. Do not test writes against the live user profile; the fake host suite and the explicit demo are safe alternatives.

### Monitor-only build

`dist/perch-0.1.0-monitor-only.zip` omits `server-write`, sets `mode.js` to `{ monitorOnly: true }`, and disables Allow/Deny in the UI while keeping monitoring, notifications, forms hand-off and history. See [docs/monitoring-only.md](docs/monitoring-only.md).

## Use

- **Show / Hide Perch** (`perch.toggle`) toggles the window. The default window is a framed movable window (376 logical points wide, content-sized height, OS title bar you can drag anywhere on screen). A frameless transparent overlay is available as the alternative mode.
- **Toggle framed movable window** (`perch.movable`) switches between the default framed movable window and the frameless floating overlay (also in Perch settings). The contract does not expose work-area geometry, so the framed window's title bar is how you choose a position manually; the frameless overlay is host-placed and cannot be dragged.
- **Pin sessions…** (`perch.pin`) opens the searchable picker (pins are limited to five).
- **Toggle quiet mode** (`perch.quiet`) keeps the badge and suppresses notifications/announcements.
- **Connection status** (`perch.status`) reports local connection state, last sync and degraded coverage.
- **Toggle simulated demo** (`perch.demo`) toggles the labelled synthetic demo (no host reads or writes while active).
- **Settings › Plugins › Perch** has Quiet mode, Compact overview, Framed movable window and connection status/Retry.
- Click a pending row or the header's `N needs review` link to open review. Back or `Escape` returns. `Next` explicitly cycles the pending queue; resolved items never transfer focus to another approval.

## Privacy and security

- Requested capabilities: `windows`, `server-write`. No `network`, `process`, `terminal`, `workspace-write`, `secrets` or `servers` capability.
- Talks only to the local server (`{ server: "local" }`), never follows a tab switch to a remote server, never reads credentials, never spawns the CLI at runtime, and does not create a second server.
- Only preferences and up to five pinned identifiers are stored via declared plugin stores (`preferences`, `pinned`). No secrets, raw event logs, telemetry or captured traffic.
- Replies require a live local destination, a healthy/ready local server entry, matching connection generation, `Server.CanWrite()` and a guard re-check immediately before the request. Routes are allowlisted and IDs are percent-encoded.
- Timeout/5xx delivery is reported as unknown delivery and never replayed automatically. A fresh review is required if the request is still pending.
- All display strings are rendered as Rune plain text; control and bidirectional characters are escaped, whitespace is preserved in review, and no HTML/markdown nodes are used for untrusted input.

## Compatibility and limitations

Evidence, pinned upstream source links and wire mappings are in [docs/compatibility.md](docs/compatibility.md).

Verified on the real OpenCode Desktop 2.6.0 host in an isolated profile: the real **Enable plugin "Perch"?** trust prompt, Settings › Extensions › Plugins Reload and Disable, and a live isolated permission round-trip where real **Allow once** / **Deny** clicks each sent exactly one guarded reply POST (`{"decision":"once"}` / `{"decision":"reject"}`, HTTP 204) and cleared the pending request without saving allow rules. The user's live service/sessions were not used for the write test.

Known limits on contract 1.21 / Desktop 2.6.0:

- No contract method exposes work-area/monitor geometry and only a framed window can be moved by the user. The default is therefore a framed movable window whose title bar can be dragged; **Perch: Toggle framed movable window** (`perch.movable`, or Settings › Plugins › Perch) switches to the frameless host-placed overlay. The card is 376 logical px wide, sizes its height to the visible rows (124 to 320; detail screens 320; compact 44) and scrolls internally when needed.
- The host `ServerEvent` exposes only `type`, `data` and `serverId` (no top-level event ID/created/directory). Perch uses `eventID`/`executionEventID`/`eventCreated` when the host adds them, a bounded fingerprint for immediate duplicates, and resnapshot reconciliation.
- Host event delivery is scoped to the active server; reads and writes for Perch always explicitly target `{ server: "local" }`, and polling/30 s reconciliation keeps local data accurate if the active tab switches to a remote server.
- No ordered plan/step metadata is available from verified session/event fields, so the selected run shows a spinner for unknown progress instead of fabricated percentages/segments. Verified changed-file counts are not fetched; omit rather than fabricate.
- Forms are answered in OpenCode only. There is no bulk approval, remote-server support or monitoring after the host exits.
- The host app theme can be light; Perch's card uses the fixed dark palette from DESIGN.md and its own explicit-contrast buttons so it remains legible regardless of host theme.

## Screenshots

Synthetic **SIMULATED** demo captures from an earlier frameless card build (real OpenCode Desktop 2.6.0 host, isolated profile, 125% scaling; 470×400 physical = 376×320 logical). The current default is a framed movable window with content-sized height:

- [Overview](docs/screenshots/overview-demo.png)
- [Compact](docs/screenshots/compact-demo.png)
- [Active run](docs/screenshots/active-run-demo.png)
- [Failed run](docs/screenshots/failed-run-demo.png)
- [Permission review](docs/screenshots/review-demo.png)
- [Resolved once](docs/screenshots/resolved-demo.png)

See [docs/screenshots/README.md](docs/screenshots/README.md).

## Build, test and package

Requires Node.js for development tests only (the plugin does not use Node at runtime) and PowerShell for packaging.

```powershell
node --test
node scripts/validate.mjs
node scripts/measure.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/package.ps1
```

- `node --test` runs 62 pure-JS, fake-host and view tests (`tests/`), including reduced-motion suppression, frame-driven screen transitions, content-sized window height, preference migration and the framed movable window toggle.
- `node scripts/validate.mjs` validates `plugin/plugin.toml` against the pinned contract 1.21 schema in `schemas/plugin.schema.json`.
- `scripts/package.ps1` validates manifests, rejects forbidden files (`.cjs`, native binaries, Node runtime files, tests, credentials), builds `dist/perch-0.1.0.zip` and `dist/perch-0.1.0-monitor-only.zip`, and writes `.sha256` files.
- CI (`.github/workflows/ci.yml`) runs tests, schema validation, synthetic measurement and packaging on Windows; it does not publish a release.

## Uninstall

1. Disable Perch in **Settings › Extensions › Plugins** (or run `opencode-desktop --plugin-index` to confirm its state).
2. Delete the plugin folder:

   ```powershell
   Remove-Item -Recurse -Force "$env:APPDATA\rune-opencode.stable\plugins\perch"
   ```

3. Restart OpenCode Desktop if it is running. Host-managed plugin store values (preferences and pinned identifiers) may remain in the app database; Perch stores no credentials, secrets or session/event logs.

## Documentation

- [PLAN.md](PLAN.md) — milestones and acceptance tests
- [DESIGN.md](DESIGN.md) — visual/interaction design
- [docs/compatibility.md](docs/compatibility.md) — probe results, pinned source links, host contract findings, real-host verification and untested gaps
- [docs/monitoring-only.md](docs/monitoring-only.md) — windows-only monitoring build
- [PROGRESS.md](PROGRESS.md) — milestone-by-milestone commands, results, risks and next steps

Inspired by OpenCode Island and Eli Akuratli's agent run status card shared by Marked. Independent project; no affiliation with OpenCode or the designers.
