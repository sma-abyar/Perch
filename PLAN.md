# Perch implementation plan

## Target and evidence

Ship a local, single-instance Windows 11 x64 tray application. Follow sessions from the same background service used by OpenCode Desktop 2.6. A user working in an editor can spot which of five runs needs attention and allow one specific action or deny it. Keep working when the Desktop window is minimized. Remote hosts, automatic approval, bulk actions, a chat client and cross-platform packaging are outside v1.

[OpenCode 2.6.0 release notes](https://github.com/anomalyco/opencode/releases/tag/v2.6.0) describe Rune and the experimental Psychoscript GUI runtime. [Island](https://github.com/hamzasoussi53/opencode-island) depends on Electron window APIs. Use an independent Tauri 2 window with Rust, React, strict TypeScript and Vite. This keeps placement and focus independent of GUI plugin capabilities. Build original code and artwork.

Use the [server reference](https://opencode.ai/docs/server/) for discovery and [tagged source](https://github.com/anomalyco/opencode/tree/v2.6.0) for exact wire semantics. Recheck on upgrades. On the baseline installation the bundled CLI reported 2.6.0, service status returned a loopback URL, unauthenticated HTTP returned 401 and the CLI successfully read these collections.

| Operation | Baseline or required proof |
| --- | --- |
| GET /api/session?limit=1 | data array, cursor. A sample had id, projectID, location, model, title, outcome and time including busy and idle. Fields may be absent. |
| GET /api/session/{sessionID} | data object. Refresh a pinned session missing from a page. |
| GET /api/session/{sessionID}/permission and /api/session/{sessionID}/form | data arrays. Validate nonempty item schemas during M0. Never infer pending requests from a session's permissions configuration. |
| GET /api/permission/request | Location-scoped pending list. Verify location[directory] encoding and coverage before using as an optimization. |
| GET /api/event | Volatile event stream. Verify transport, framing, version and scope. No guaranteed replay. |
| POST /api/session/{sessionID}/permission/{requestID}/reply | Documented success is 204. Verify exact decision body, rejection semantics and CLI empty response behavior in isolation. |

## M0 · Prove compatibility first

1. Run the probe with PowerShell 7. Prefer the bundled CLI, then a user-selected trusted absolute executable. Check its own version. Record the version, upstream commit, relevant source links and sanitized field types in docs/compatibility.md. Avoid npm latest and v1 examples.
2. In a disposable project compare a known Desktop session with the CLI list by ID. Verify a second directory. Confirm service identity after restart. Never start a second server as a shortcut. Make unsupported versions and isolated standalone sessions explicit.
3. Inspect tagged route decoders, service client and event definitions. Map pending, reply, form, tool, busy, retry, interruption and terminal states. Confirm which fields identify the session, child, turn, request and location. Validate with synthetic data or a disposable session. Document every assumption. A tool execution ending does not prove a turn finished.
4. Prefer a supported authenticated local client streaming events. Test whether CLI api GET /api/event flushes incrementally before relying on it. If streaming is unavailable, ship the CLI snapshot path with a visible polling indicator. Never scrape process arguments, extract private tokens, read SQLite or disable authentication. For writes prefer authenticated native requests. If using the CLI, pass only validated IDs and fixed decision JSON in separate arguments. Never pass user content or secrets on the command line.
5. Exit with a capability matrix for listing, live updates, activity, forms, reply and navigation. Include a repeatable read-only smoke check and synthetic wire fixtures. Continue the demo and tests independently of missing capabilities.

## M1 · Build a vertical slice

Use npm, stable Rust, checked-in lockfiles and a Windows build with WebView2. Keep the existing docs. Create these boundaries.

| Path | Responsibility |
| --- | --- |
| src-tauri/src/opencode/ | Transport trait, DTOs, CLI process lifecycle, optional event client, version checks |
| src-tauri/src/domain/ | Pure reducer, keyed requests, ordering, timers, notification policy |
| src-tauri/src/runtime/ | Reconciliation, tray, positioning, persistence and notifications |
| src-tauri/src/lib.rs | Narrow commands and sanitized view updates |
| src/ | React components, keyboard interaction, CSS tokens, typed IPC |
| tests/fixtures/ | Handwritten synthetic snapshots, events and expected states |

Define Transport methods list_page, get_session, pending_permissions, pending_forms, subscribe and reply. Inject a fake clock and transport. All IO lives in Rust. Deliver a read-only list and one live row before polishing the UI. Provide npm run dev for the desktop, npm run demo for a clearly labeled offline simulation and npm run build for frontend assets. Demo must never access the service or native replies.

## M2 · Keep five sessions accurate

- Key by service identity plus location and session ID. Keep parent links. A child waiting for approval makes its parent visible with a child label. Reply using the actual owner. Group children without double counting. Keep distinct projects even with identical titles.
- Let users pin five sessions via searchable paginated picker, unpin and follow new runs automatically. Default to pending, running, pinned, then recent. Exclude archived and historical idle rows by default. Allow scrolling beyond five. Always expose all pending items, including unpinned sessions. Preserve stable order within each group. Freeze row positions during interaction.
- Bootstrap by subscribing and buffering, then load pages, pinned details, pending permissions and forms across tracked locations. Follow cursor.next, guard repeated cursors. Use event IDs for deduplication. Reconcile dirty keys after the snapshot, especially when event ordering is ambiguous. Discard old generations after reconnect. Treat malformed or unknown events as a reason to refresh affected data.
- Validate session.status, session.idle, session.tool.called, session.tool.success, session.tool.failed, permission.asked, permission.replied, form.created, form.replied and form.cancelled against the pinned schema. Ignore token deltas. Cap activity at 50 summaries per session in memory. Emit at most 10 UI updates per second, immediately for pending decisions.
- Model connection separately from activity. Pending permission or form takes visual priority over running, then retrying, failed, interrupted, completed, idle and unknown. Keep all pending IDs. Only show success for a verified successful turn. Idle alone means idle. Use server times where proven, monotonic elapsed time otherwise. Never reset a running timer on repaint.
- Stream disconnect or overflow marks state stale and disables writes. Retry with jitter at 1, 2, 4, 8, 16, then 30 seconds. On reconnect or wake, resnapshot before enabling actions. Reconcile every 30 seconds even when streaming. In polling mode refresh tracked activity and pending requests every 3 seconds, idle every 10 seconds, inventory every 30 seconds. Bound concurrency to two, skip overlapping cycles, time out individual reads at 5 seconds and reap children. Measure CLI cost and batch by location where supported. Surface degraded coverage if a page or location fails.

## M3 · Review requests safely

1. Show project, session, child owner, tool, full target or command and scope in a scrollable review. Preserve whitespace, escape control and bidirectional characters, render as plain text. If scope is ambiguous or incomplete, direct the user to OpenCode. No default affirmative action.
2. Bind review to an immutable tuple of connection generation, location, owner, request ID and displayed payload digest. On click lock that key, re-fetch pending state and verify every field. If changed, resolved elsewhere, offline or stale, invalidate the review. No submission on keyboard shortcut, hover, notification click or dismissal.
3. Submit exactly once using the verified single-use allow or deny variant. Never persist an allow rule. Distinguish accepted, conflict, unavailable and unknown delivery. After 204 or a matching event reconcile the list. On timeout never automatically retry a write. Require fresh review if still pending. Never transfer focus to a new approval when the old one disappears.
4. Forms are separate. Notify and show a safe question summary. Hand off answering to OpenCode. Use a verified session link when available, otherwise offer Copy session ID and explain how to locate it. Never fabricate a deep link.
5. IPC exposes get_view, set_preferences, pin_session, inspect_request, submit_decision and navigation only. Validate inputs and caller window in Rust. No arbitrary URLs, paths, shell or raw HTTP bridge. Disable remote content, use restrictive CSP, minimal capabilities and no telemetry. Persist only preferences and pinned identifiers under app data. Redact logs, keep notifications generic by default and clear sensitive detail on lock.

## M4 · Window and notifications

Implement DESIGN.md. Tray offers Show/hide, Pin sessions, Corner, Monitor, Quiet mode, Connection, Launch at login (opt-in) and Quit. Hide on close, terminate workers on Quit. Recover from missing displays and invalid settings. Never take focus on automatic changes. Use native Windows notifications once per pending key and once per verified terminal transition for a watched run. Initial history stays silent. Aggregate simultaneous prompts, suppress repeats after reconnect and retain the badge in quiet mode. A toast opens review only. If OS notifications fail keep the in-app indicator working.

## M5 · Prove the behavior

Use cargo test for reducer, transport and concurrency. Use Vitest and Testing Library for UI, Playwright for browser demo screenshots and keyboard flows, then exercise the packaged Windows app. Implement these cases as named tests wherever automation permits.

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

Add npm scripts for lint, typecheck, test, test:e2e and tauri. Run npm ci, npm run lint, npm run typecheck, npm test, npm run test:e2e, npm run build, cargo fmt --manifest-path src-tauri/Cargo.toml --check, cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings, cargo test --manifest-path src-tauri/Cargo.toml and npm run tauri -- build. Mirror checks on windows-latest. Build an NSIS installer and SHA-256 checksum. Test install, start, tray quit and uninstall in a clean Windows profile. Disclose unsigned status where applicable.

Update README with compatibility, installation, connecting to the existing service, permission scope, known limitations, privacy, troubleshooting and demo screenshots using fake data. Include a release checklist. A demo-only build, a missing approval round trip or an untested Windows installer is incomplete. Report remaining blockers honestly.
