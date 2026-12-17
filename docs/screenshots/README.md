# Screenshots

These captures show a frameless-card build of Perch rendered by OpenCode Desktop 2.6.0 inside an isolated `RUNE_DIRS_ROOT` profile at Windows 125% scaling (physical 470x400 = 376x320 logical points; compact 470x55 = 376x44 logical). The card is still frameless; the current build sizes its height to the visible rows and opens automatically when the plugin starts.

- They use the explicit **SIMULATED** demo dataset only (triggered by the test harness copy, not automatically by the shipped plugin).
- The temporary test copy only added an automatic `toggleDemo()` + `Windows.Open` after startup to make the capture repeatable; the shipped plugin opens its window on start but never shows demo data automatically or fabricates data.
- Only the Perch window region was cropped; no user desktop, other applications, credentials, session IDs or captured traffic are included.
- `overview-demo.png` — five synthetic rows: two running, one needs review, one failed, one idle.
- `compact-demo.png` — compact header with counts, five status marks and Expand control.
- `active-run-demo.png` — selected running run with last activities and Copy session ID fallback (no verified link in the synthetic demo).
- `failed-run-demo.png` — failed run state.
- `review-demo.png` — permission review with full command/scope and stationary Deny / Allow once footer.
- `resolved-demo.png` — simulated single-use allow result with All sessions / Copy session ID footer.

The real click interaction on Allow once in the demo was verified with a Win32 mouse click; the resolved screenshot is the resulting UI state. No host reply was sent by the demo.
