# A single card for five sessions

[Marked reference](https://x.com/trymarked/status/2124218082876858752) · Agent run status card by Eli Akuratli. Preserve the visual rhythm of the clip. A live action and clock sit above model metadata, segmented blue progress, an activity list with durations and a quiet footer. The card grows as work arrives and settles into a green completion state.

## Overview

Use Rune UI nodes and host-supported animation and accessibility properties throughout. Treat dimensions as logical points. Where placement is supported, default to the upper-right work area, 16 logical pixels from both edges. Keep that corner stationary as the card changes height. If host geometry controls are unavailable, use manual placement and scroll within a stable window. Never reopen the window to resize on each event. Mirror expansion for other corners. The overview replaces five competing floating cards with five aligned rows. The most urgent action is legible even when the editor has focus.

```text
╭──────────────────────────────────────────╮
│ ◉  2 running       1 needs review     ▾  │
│                                          │
│ !  Billing API     Review command    ›   │
│ ◌  Search          Running tests   0:09  │
│ ◌  Dashboard       Editing styles  1:21  │
│ ×  Importer        Build failed    0:12  │
│ ·  Docs            Idle                  │
╰──────────────────────────────────────────╯
```

- Width 376 logical px, min 320 where space permits. Header 44, rows 38, side inset 14. Compact mode collapses to the header with five small status marks and an accessible summary. An incoming request changes the count and highlights its mark without opening the window.
- Put a tool or state glyph in a 20 px column, project or pinned alias in 104 px, activity in the flexible middle and tabular elapsed time at right. Truncate in overview only. Show full session name on focus and in details. Use direction auto for names and isolate code left-to-right.
- Clicking a row drills into the same surface. Back or Escape returns to the previous level. Pinning a session keeps it available after completion. A pending queue link cycles through all requests with an explicit Next control.

## Selected run

```text
╭──────────────────────────────────────────╮
│ ‹  ◌  Running tests 5 of 12        0:09  │
│    Billing API                           │
│    Model name                Step 5 of 6 │
│    ━━━━━ ━━━━━ ━━━━━ ━━━━━ ━━┄┄┄ ┄┄┄┄┄ │
│    ⌕  Read 12 files                1.9s  │
│    ⌕  Found 4 call sites           1.5s  │
│    ✎  Edited invoice.ts            2.5s  │
│    ✎  Updated 5 test files         1.9s  │
│    ◌  Running tests                1.0s  │
│                                          │
│    All sessions              Open run ↗  │
╰──────────────────────────────────────────╯
```

Use the actual model label. Example counts above are synthetic. Show segments only for a trustworthy ordered plan with a known total. Fill completed steps, animate a short highlight on the active segment and leave future steps dim. Unknown total uses a small rotating arc by the title with no percentage or step count. Show the last five real activities, newest at bottom. Stop auto-scrolling when reading older items. Omit unknown durations. On success use a green outlined check, final elapsed time and verified file count if available. Keep failed and interrupted visually distinct. Omit pause and stop in v1. Use Copy session ID when Open run cannot be verified.

## Review

```text
╭──────────────────────────────────────────╮
│ ‹  !  Permission needed           1 of 2 │
│    Billing API / Tax rounding            │
│    Agent  Test runner                    │
│    Run command in billing/               │
│    npm test -- invoice                   │
│                                          │
│    [ Deny ]               [ Allow once ] │
╰──────────────────────────────────────────╯
```

Keep full review content scrollable and footer stationary. Never crop the scope or preselect Allow once. Show Sending, Checking status or Resolved elsewhere in place of actions as appropriate. For a form show Answer in OpenCode. Offline uses a muted connection icon, last sync time and Retry. Empty state offers Choose sessions. Clearly label simulated data.

## Visual and motion specification

- Surface #191919, outline #303030, main text #F3F3F3, secondary #ABABAB, progress #86ACFF, success #65DC86. Reserve amber #FFC266 for review and coral #FF8984 for failure. Pair color with text and different glyphs.
- Segoe UI Variable, 14 px medium title, 13 px rows, 12 px metadata, tabular digits, Cascadia Mono for commands only. Use consistent 16 px line icons. No nested row cards. Outer radius 20 px, 1 px outline, subtle shadow. Footer buttons use thin pill outlines and 34 px height.
- Expand detail to 400 px wide, max height 70% of available work area. Animate content over 160 ms with ease-out. Match the window to visible bounds where supported. Avoid invisible click-blocking regions. When native resizing jitters, snap bounds and fade the contents. Respect reduced motion. No transparent screen-sized input layer.
- Tab order follows the reading order. Show a 2 px focus ring. Announce state transitions politely, never every clock tick. Provide accessible names for icons. Capture overview, compact, active with and without a plan, review, success, failure and offline at normal and high DPI. Compare the selected run against the clip for spacing, legibility and movement.
