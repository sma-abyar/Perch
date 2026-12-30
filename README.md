# Perch

**English** | [فارسی](README.fa.md)

## What is Perch?

Perch is a small, always-on-top Windows widget that watches your local AI coding-agent sessions from one slim strip at the edge of your screen — a desktop companion for developers using Codex, Claude Code, OpenCode or ChatGPT, so you can see what is running, what is waiting for your answer, and what has finished, without switching back to each agent app.

It comes in two forms:

| Form | Version | Needs OpenCode Desktop? | How to get it |
| --- | --- | --- | --- |
| Standalone desktop widget | 0.5.1 | No | Installer `Perch-0.5.1-windows-x64-setup.exe` (or portable exe) from [GitHub Releases](https://github.com/sma-abyar/Perch/releases), or [build from source](desktop/README.md#build-from-the-repository-root) |
| OpenCode (Rune) plugin | 0.2.1 | Yes | `perch-0.2.1.zip` (see [Install](#calibrated-installation-from-the-checkout-windows-powershell-7) below) |

## What it does

- **Watches your agents:** Codex (including Codex inside ChatGPT Desktop) and Codex CLI, Claude Code, OpenCode Desktop, and visible ChatGPT windows. Each session shows as a compact row or status ring — running, waiting for a review, finished, or limit reached.
- **Identify pending requests** by hovering over an icon to see the session name. A short ID distinguishes same-name sessions awaiting input. An amber **?** marks a question and **!** marks a permission or plan review. Requests only appear if the local source reports them.
- **Answer supported OpenCode forms** and confirm a one-time approval or denial in Perch. Changes to a request invalidate earlier selections. Perch never saves permission rules. Codex Desktop opens the matching thread. Claude and OpenCode bring the app forward without switching sessions. Answer terminal requests in the original terminal.
- **Shows usage limits:** the header rings show remaining OpenCode Go / Codex allowance (five-hour and weekly windows) where the source reports it.
- **Docks out of the way:** drag the strip to any screen edge to dock it flush, collapse it to rows or icons-only, hide it to the tray, and reset or quit from the tray menu. Your position and compact choice are remembered.
- **Private by design:** Perch reads local logs and local services on your machine only. It shows chat titles, project names and status metadata — never raw transcripts, commands or tool results — and sends nothing to a remote endpoint.

## Get it and run it

- **Standalone widget:** download `Perch-0.5.1-windows-x64-setup.exe` from the [v0.5.1 release](https://github.com/sma-abyar/Perch/releases/tag/v0.5.1) and run it. It installs per-user with Start Menu and desktop shortcuts and an uninstall entry, and enables Start with Windows on first run (launching hidden in the tray; toggle it in the tray menu) — no need to run a downloaded `.exe` by hand. A portable `Perch-0.5.1-windows-x64.exe` (no installer, no autostart registration) is published alongside it. Runs on Windows 10/11 with WebView2. OpenCode events connect automatically when its local service is available. For Codex and Claude Code use the tray menu to install [optional event hooks](desktop/README.md#event-hooks). Review Perch commands in Codex with `/hooks`.
- **OpenCode plugin:** unpack `perch-0.2.1.zip` into the OpenCode Desktop plugin folder and restart OpenCode Desktop — full steps under [Install](#install) below. The plugin starts hidden; open it with **Perch: Show / Hide Perch** from the command palette.

## Remove the standalone app

Uninstall Perch from Windows Settings → Apps (this removes the shortcuts, the Start-with-Windows entry and the installed files). If you installed Codex or Claude Code hooks, remove them from the tray menu first. For a portable copy, quit Perch, remove any hooks, then delete the `.exe` and `%LOCALAPPDATA%\app.perch.island`. Plugin removal is covered under [Uninstall](#uninstall) below.

## Standalone Windows widget · 0.5.1

Run **dist/Perch.exe** or [build it from source](desktop/README.md). Click the slim strip at the top of the screen to see agent sessions. Use **Collapse** for compact rows or **Icons** for status rings alone. Drag a logo to dock. Use the tray menu to reset, hide or quit.

This Rust and Tauri 2 build monitors Codex (including local Codex sessions inside ChatGPT Desktop), Claude Code, OpenCode and visible ChatGPT windows. ChatGPT status depends on accessible controls. See [source coverage and limits](desktop/README.md). For supported OpenCode forms, choose an option and click Send answer to submit it. OpenCode permissions support one-time approval or denial after confirmation. Other permission decisions stay in the source app.

## Previous OpenCode plugin · 0.2.1

A floating Rune window plugin for **OpenCode Desktop 2.6.0-2.6.1 on Windows** (plugin contract 1.21). Watch five local sessions in one corner of the screen, follow their activity, and review single-use permission requests without losing your place.

**Status:** implemented (`0.2.1`). Installable Psychoscript GUI plugin with `plugin.toml`, `init.js`, `domain.js`, `transport.js`, `view.js`, `placement.js`, `display.js` and `mode.js`. No legacy Electron `.cjs` bundle, native binary, standalone app or external server is used.

![Perch overview with simulated data](docs/screenshots/overview-demo.png)

> Screenshots show the earlier 0.1.0 layout. All screenshots use the explicit **SIMULATED** demo dataset. They were captured from the real OpenCode Desktop 2.6.0 host in an isolated `RUNE_DIRS_ROOT` profile at Windows 125% scaling using a temporary test copy that auto-opened the demo; the current plugin starts hidden.

## What it does

- Shows pending permission/form requests, running and retrying runs first, then up to five pinned sessions, then sessions active within the last two hours. A recorded run end takes precedence over metadata updates. Historical idle and archived rows are excluded by default.
- Child sessions are grouped under their parent row with a child label; a pending request always replies to its actual owner session and never double-counts the parent.
- Pins up to five sessions with a searchable, cursor-paginated picker. Pinned details are refreshed even when they fall outside a session page.
- Shows verified turn outcomes: green success only after a fresh session detail read confirms `outcome = succeeded`; idle alone stays idle, and a finished tool call does not mark a turn complete.
- Opening the strip reveals the card from its actual screen position over 260 ms after the native resize. Rune handles layout, hover and activity indicators. Reduced motion disables these effects.
- The compact strip is 36 logical points tall. Hover over a mark for the project and state, click it to open details or review. The overview shows elapsed time for running work and age for finished work.
- Review bubbles: shows the full tool, target/command, message, source, scope patterns and metadata in a scrollable plain-text view. Ambiguous scope disables the decision and directs the user to OpenCode.
- Replies use only single-use **Allow once** (`decision: "once"`) or **Deny** (`decision: "reject"`). Each review is bound to connection generation, location, owner session, request ID and a digest of the displayed payload. It is locked on click, re-fetched and verified field by field, then submitted at most once. Never persists allow rules; never automatically retries a timeout.
- Forms are separate: safe question summary plus a verified OpenCode hand-off (or Copy session ID when no link can be opened). Perch never submits form answers.
- Notifications: once per pending key (aggregated for simultaneous prompts) and once per verified terminal transition; initial history is silent; reconnect resnapshots do not repeat; quiet mode keeps the badge but suppresses notifications and announcements. Notifications never submit decisions.
- Explicit **SIMULATED** demo via the command palette, isolated from all host writes. Demo never appears automatically.
- Single monitor owner across multiple Desktop windows via an in-memory lease with hand-over on close.

## Install

### Calibrated installation from the checkout (Windows PowerShell 7)

Run `pwsh -NoProfile -File ./scripts/install.ps1` from the repository root. It backs up an existing reply-enabled installation under `%LOCALAPPDATA%\Perch\backups` and writes the primary display work area into the installed display.js. Restart Desktop when convenient and review its plugin trust prompt. Repeat after changing the primary display, scale or taskbar layout.

Drag the dotted grip on the overview or compact strip. Release within 32 logical points of an edge to snap flush. The attached corners flatten, the arrow faces the opening direction and the free side rebounds briefly. Use **Perch: Move to top-right** or the other three corners for exact placement. **Perch: Reset position** returns to the default corner. The plugin stores the last position separately from pins.

### From the archive (normal reply-enabled build)

1. Unpack `dist/perch-0.2.1.zip` into the OpenCode Desktop plugin folder for your channel. On Windows stable builds this is:

   ```text
   %APPDATA%\rune-opencode.stable\plugins\perch\
   ```

   It must contain `plugin.toml`, `init.js`, `domain.js`, `transport.js`, `view.js`, `placement.js`, `display.js` and `mode.js` at its root. (The pinned guide writes `%APPDATA%\rune-opencode`; the 2.6.0 source uses the channel-specific `rune-opencode.stable` folder on stable builds.)

2. Start/restart OpenCode Desktop. On first run the host asks **Enable plugin "Perch"?** and lists source provenance and the two requested capabilities:
   - `windows` — register and control the floating Rune windows;
   - `server-write` — send guarded permission replies to the local OpenCode server.
3. Perch starts hidden. Run **Perch: Show / Hide Perch** from the command palette to open the overlay.
4. Verify loading from a terminal with:

   ```powershell
   opencode-desktop --plugin-index
   ```

   The index should list `perch 0.2.1 (contract 1.21, ...)` and its commands.

### Development / isolated launch

```powershell
opencode-desktop --plugin-dir .\plugin
```

`--plugin-dir` runs the folder without asking. For a disposable profile, set `RUNE_DIRS_ROOT` to a temporary directory for that process. Do not test writes against the live user profile; the fake host suite and the explicit demo are safe alternatives.

### Monitor-only build

`dist/perch-0.2.1-monitor-only.zip` omits `server-write`, sets `mode.js` to `{ monitorOnly: true }`, and disables Allow/Deny in the UI while keeping monitoring, notifications, forms hand-off and history. See [docs/monitoring-only.md](docs/monitoring-only.md).

## Use

- **Show / Hide Perch** (`perch.toggle`) reopens the frameless overlay at its saved position.
- **Pin sessions…** (`perch.pin`) opens the searchable picker (pins are limited to five).
- **Toggle quiet mode** (`perch.quiet`) keeps the badge and suppresses notifications/announcements.
- **Connection status** (`perch.status`) reports local connection state, last sync and degraded coverage.
- **Toggle simulated demo** (`perch.demo`) toggles the labelled synthetic demo (no host reads or writes while active).
- **Settings > Plugins > Perch** has Quiet mode, Compact overview and connection status/Retry.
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

Verified on the real OpenCode Desktop host in isolated profiles (2.6.0 and 2.6.1): the real **Enable plugin "Perch"?** trust prompt, Settings > Extensions > Plugins Reload and Disable, earlier builds’ automatic frameless window opening on start (2.6.1: 470x275 physical at 125%, non-client 0x0), and a live isolated permission round-trip where real **Allow once** / **Deny** clicks each sent exactly one guarded reply POST (`{"decision":"once"}` / `{"decision":"reject"}`, HTTP 204) and cleared the pending request without saving allow rules. The user's live service/sessions were not used for the write test.

Known limits on contract 1.21 / Desktop 2.6.0-2.6.1:

- Contract 1.21 does not provide monitor work areas. The installer calibrates one primary display. A plain archive defaults to the upper left with only left and top snapping. Drag uses Rune pointer events and position updates via Windows.Open. Drag samples are coalesced before moving the window. A 96 ms slide precedes a 272 ms rebound. Reduced motion skips both. Native resize timing still depends on the host.
- The host `ServerEvent` exposes only `type`, `data` and `serverId` (no top-level event ID/created/directory). Perch uses `eventID`/`executionEventID`/`eventCreated` when the host adds them, a bounded fingerprint for immediate duplicates, and resnapshot reconciliation.
- Host event delivery is scoped to the active server; reads and writes for Perch always explicitly target `{ server: "local" }`, and polling/30 s reconciliation keeps local data accurate if the active tab switches to a remote server.
- No ordered plan/step metadata is available from verified session/event fields, so the selected run shows a spinner for unknown progress instead of fabricated percentages/segments. Verified changed-file counts are not fetched; omit rather than fabricate.
- Forms are answered in OpenCode only. There is no bulk approval, remote-server support or monitoring after the host exits.
- The host app theme can be light; Perch's card uses the fixed dark palette from DESIGN.md and its own explicit-contrast buttons so it remains legible regardless of host theme.

## Screenshots

Synthetic **SIMULATED** demo captures from the real OpenCode Desktop 2.6.0 host (isolated profile, 125% scaling; 470x400 physical = 376x320 logical, taken before the content-sized height polish). The card remains frameless; the current build sizes its height to the visible rows:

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

- `node --test` runs pure-JS, fake-host and view tests (`tests/`), including reduced-motion suppression, native transition keys, placement, two-hour expiry, content-sized window height and command-only window opening.
- `node scripts/validate.mjs` validates `plugin/plugin.toml` against the pinned contract 1.21 schema in `schemas/plugin.schema.json`.
- `scripts/package.ps1` validates manifests, rejects forbidden files (`.cjs`, native binaries, Node runtime files, tests, credentials), builds `dist/perch-0.2.1.zip` and `dist/perch-0.2.1-monitor-only.zip`, and writes `.sha256` files.
- CI (`.github/workflows/ci.yml`) runs tests, schema validation, synthetic measurement and packaging on Windows; it does not publish a release.
- Releases (`.github/workflows/release.yml`) publish on a `v*` tag push (or manual dispatch with that tag, e.g. `git tag v0.4.2 && git push origin v0.4.2`; the tag must match `desktop/Cargo.toml`): `Perch-<app>-windows-x64.exe`, `perch-plugin-<plugin>.zip`, `perch-plugin-<plugin>-monitor-only.zip` and matching `.sha256` files. The standalone desktop app is Windows-only; on Linux the cross-platform plugin archives are the supported install.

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
