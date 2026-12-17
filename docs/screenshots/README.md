# Screenshots

These captures show an earlier frameless-card build of Perch rendered by OpenCode Desktop 2.6.0 inside an isolated `RUNE_DIRS_ROOT` profile at Windows 125% scaling (physical 470×400 = 376×320 logical points; compact 470×55 = 376×44 logical). The current default window is framed/movable and content-sized, so the shipped UI now includes an OS title bar and fits its height to the rows.

- They use the explicit **SIMULATED** demo dataset only (triggered by the test harness copy, not automatically by the shipped plugin).
- The temporary test copy only added an automatic `toggleDemo()` + `Windows.Open` after startup to make the capture repeatable; no shipped plugin file auto-opens a window or fabricates data.
- Only the Perch window region was cropped; no user desktop, other applications, credentials, session IDs or captured traffic are included.
- `overview-demo.png` — five synthetic rows: two running, one needs review, one failed, one idle.
- `compact-demo.png` — compact header with counts, five status marks and Expand control.
- `active-run-demo.png` — selected running run with last activities and Copy session ID fallback (no verified link in the synthetic demo).
- `failed-run-demo.png` — failed run state.
- `review-demo.png` — permission review with full command/scope and stationary Deny / Allow once footer.
- `resolved-demo.png` — simulated single-use allow result with All sessions / Copy session ID footer.

The real click interaction on Allow once in the demo was verified with a Win32 mouse click; the resolved screenshot is the resulting UI state. No host reply was sent by the demo.
