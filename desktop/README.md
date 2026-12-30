# Perch for Windows 0.5.1

The standalone widget runs independently of OpenCode. It needs Windows 10/11 and the WebView2 runtime. Only one instance runs at a time. Launch the executable again to show a hidden widget.

## Use

- Click any compact row to expand. **Collapse** shows one row per active session. **Icons** shows only the logos. Blue rings indicate work in progress and amber rings indicate review. At the top and bottom the strip runs horizontally. At the sides it stacks vertically. Scroll to reach additional sessions. Hover over icon mode to preview labels and move away to restore the icons. Perch remembers the last compact choice. A session that just finished stays in the strip for three minutes with a small green tick at the corner of its icon, then leaves on its own.
- Click the timer or label to expand. Five rows fit at once. Scroll for more, select a row for details and use Escape to go back.
- Drag the icon at the left. Release within 32 logical pixels of a monitor work area edge to attach. The strip opens inward and respects the taskbar. Windows reduced motion disables the spring.
- Choose **Active only** to filter out earlier sessions. **Hide** keeps monitoring in the tray. Left-click the tray icon to toggle visibility or right-click for **Reset position** and **Quit Perch**.
- An amber **?** means a question is pending. **!** marks a permission or plan review. Hover over an icon to see the session name. When active sessions in the same agent share a name, a short ID helps identify the one awaiting input. Click the icon or row to see the prompt, project and options.
- For OpenCode forms with predefined choices, boolean and multiselect fields, select answers and click **Send answer**. Each request has its own controls. For an OpenCode permission, review the resource, select **Allow once** or **Deny** and confirm. Perch never saves permission rules. Selection alone sends nothing. A change to the request invalidates the selection, even if only the underlying option values changed. Perch rechecks the request through the local CLI before submitting. Use OpenCode for custom text, conditional fields and unsupported requests.
- For Codex Desktop, **Answer in Codex** and **Review in Codex** open the matching thread through the registered Windows codex protocol. The OpenCode and Claude buttons bring their existing desktop windows forward without switching sessions. Answer terminal requests in the original terminal.
- The queue bar in the expanded view counts every pending request (a multi-field form is one request; two requests in one session are two), oldest first. **Next** opens the following request; when a request is answered or cancelled in its source app, focus stays where it is until you press Next.
- The header timer on a pending request shows how long that request has waited, separately from session runtime. When the source gives no registration time, the wait is observed locally and shown with a `≥` (at least) prefix.
- Fresh requests raise one aggregated Windows toast naming only the agent, project and request type — never prompt text or commands. Requests already pending at startup stay silent, and near-simultaneous requests batch into a single toast. The tray menu can mute notifications (the widget indicator still shows) and toggle toast sound. Clicking a toast opens that request in Perch; a toast never submits a decision.
- The global shortcut (Ctrl+Alt+P by default) shows Perch and opens the oldest pending request, or the overview when the queue is empty — even while Perch is hidden. Change it from the tray menu (three presets, saved between runs); if a chord is already in use elsewhere, Perch reports it and keeps the previous shortcut. The shortcut is released on quit.
- **Start with Windows** is enabled by default on first run and launches Perch hidden in the tray; toggle it from the tray menu. The NSIS uninstaller removes the startup entry, and quitting Perch never stops your agent tools.
- A small color mark next to each project name (derived from its full path, so similar names in different folders differ) helps tell projects apart; the blue and amber status rings are unchanged. Clicking a mark cycles that project's color (auto, palette, off), and the tray menu toggles colors globally. Title and short ID still identify sessions when colors are off.
- Perch recognizes Codex `request_user_input`, `request_user_input_async`, `request_permissions` and recorded command or patch approvals, Claude Code `AskUserQuestion` and `ExitPlanMode`, and OpenCode forms and permissions. Dialogs absent from the local feeds, including many Claude tool permissions, can be missed. Perch does not infer prompts from chat text. Pending text and choices appear on the always-on-top widget and are not written to disk by Perch.
- Use the source app to pause, stop or decide permissions outside OpenCode. The separate legacy OpenCode plugin still offers single-use permission decisions.

## Event hooks

OpenCode connects automatically. For Codex or Claude Code, put the executable in a stable folder first. Right-click the Perch tray icon and select **Install / update Codex hooks** or **Install / update Claude Code hooks**. Check the path in the confirmation dialog. In Codex, review the commands in `/hooks` and trust the Perch entries you want to run. Start a new session in each enabled agent. Use **Remove** in the tray before deleting or relocating Perch, or update the hooks after moving it.

The installer merges command handlers into `$CODEX_HOME/hooks.json` and `$CLAUDE_CONFIG_DIR/settings.json` (default folders `~/.codex` and `~/.claude`). It preserves unrelated settings and refuses malformed JSON. A helper process receives the provider's hook payload, forwards only IDs, event kind and time over a local Windows named pipe, then exits without returning a decision. When the widget is closed it discards the event. Hook execution depends on the host, trust settings and whether the host can run a Windows executable.

| Source | How events are used |
| --- | --- |
| [Codex hooks](https://developers.openai.com/codex/hooks/) | Submission, permission, tool, stop, interrupt and session-end hooks supplement structured rollout entries. The widget does not take over the App Server client. An async submission receipt leaves the question open. A matching answer or end of turn clears it. |
| [Claude Code hooks](https://code.claude.com/docs/en/hooks) | Observe questions, plans, permission requests, permission notifications, MCP elicitation, tool outcomes and turn/session boundaries. Claude Code 2.1.276 rejects the Interrupt hook, so Perch uses explicit transcript and Desktop stop records. |
| [OpenCode events](https://opencode.ai/docs/build/api) | The local CLI subscribes to `GET /api/event`. Permission, form and execution events trigger a fresh read of the authoritative API. Periodic reads and a fresh snapshot on reconnect cover missed events. |

**Check** is a session-level advisory. Some hooks lack a request ID or run before the host makes a decision. Perch cannot identify an individual answer in that case. A check may remain until the next explicit turn boundary. Perch never uses a similarly named tool, chat text or inactivity to decide that a particular request was answered.

## Usage and limits

The header shows one ring per service. The upper arc shows the percentage of the five-hour allowance remaining, the lower arc shows the weekly percentage remaining. One available window fills the whole ring. Codex readings come from recent local sessions. OpenCode Go readings come from the default signed-in workspace through the CLI’s /api/experimental/usage/limits endpoint once per minute, even with no recent chat. A failed refresh keeps the last readings until they reset (hover a ring to see when they were checked). Expired readings are hidden. Unsupported sources have no estimated quota. A reported quota failure is marked **Limit reached**, and the session detail includes recent blocked attempts when available in the log tail. No message is automatically retried.

## What the widget can see

| Source | Data and limits |
| --- | --- |
| Codex Desktop, including Codex in ChatGPT Desktop, and Codex CLI | Local rollout events in `$CODEX_HOME/sessions` or `~/.codex/sessions`. The originator field identifies Desktop. Internal reviews and subagents are excluded. Separate user threads can share a project. Cloud-only threads without local logs are unavailable. |
| Claude Code | Desktop VM transcripts linked from local-agent-mode-sessions under Claude-3p or Claude app data, plus top-level JSONL transcripts under `$CLAUDE_CONFIG_DIR/projects` or `~/.claude/projects`. Perch reads transcript interruption markers and matches Desktop stop events in the local logs/main.log to the corresponding session. Late retries cannot reactivate a stopped session. Disabled logging or unfamiliar schemas can hide activity. |
| OpenCode Desktop | The stable Windows CLI reads pages of 50 local sessions until it reaches older activity, checks busy sessions for pending permissions and forms, and excludes archived and child rows. Requires a working local service. |
| ChatGPT Desktop and Web | Windows UI Automation checks for visible generation and send buttons. Chrome, Edge, Firefox and Brave must expose a document URL on chatgpt.com or chat.openai.com. Only the selected tab in each accessible window is inspected. ChatGPT web conversations with an observed conversation ID remain in memory for two hours after leaving the tab, marked Recent. Background tabs, translated labels, hidden controls or browser accessibility restrictions can prevent detection. Open means presence only. Generation time starts when Perch sees an enabled stop button. When it disappears or becomes disabled, the chat returns to Ready or Open. The controls do not distinguish cancellation from completion. |

Local log monitoring reads a bounded tail and then new lines. It tracks recently modified logs and also notices file growth while Windows holds the modification time constant. Earlier sessions age out after two hours, except pending reviews and recent limit notices. Perch retains pending reviews through a missed poll and checks the live OpenCode request again before sending a decision. After 15 minutes without a new event an apparently running log is shown as idle. When a start event is outside the tail the timer can start at first observed activity. Times for tool calls measure the interval between logged call and output events. Only session details with explicit step statuses show a segmented bar. Green means completed, blue means in progress and grey means pending. Sources include Codex update_plan events, Claude Code TodoWrite lists and inline OpenCode todos when available. A run without steps has no progress bar.

Logs contain private data. Perch parses records in memory, shows available chat titles, project basenames and status metadata, and keeps up to five generic tool labels and timings per tracked log. It does not display raw transcripts, commands or tool results. No remote endpoint, extension or account setup is required. Compact mode is saved in WebView2 local storage. The position is stored in `%LOCALAPPDATA%\app.perch.island\dock.json`. Quit and remove the portable executable and this file to uninstall.

## Build from the repository root

Use a recent stable Rust MSVC toolchain and Visual Studio C++ build tools.

```powershell
cargo test --manifest-path desktop/Cargo.toml --locked
cargo build --manifest-path desktop/Cargo.toml --release --locked
New-Item -ItemType Directory -Force dist
Copy-Item desktop/target/release/perch.exe dist/Perch.exe
```

To build the NSIS installer (`Perch_<version>_x64-setup.exe` under `desktop/target/release/bundle/nsis/`), install the Tauri CLI (`npm install -g @tauri-apps/cli@^2`) and run `tauri build --bundles nsis --ci` from `desktop/`. The installer is per-user, embeds the WebView2 bootstrapper, and its uninstall hook removes the Start-with-Windows entry.

For a live read-only smoke test, run `cargo test --manifest-path desktop/Cargo.toml --locked -- --ignored local_sources --nocapture` during a local Codex Desktop turn. To replay completed requests, set `PERCH_REPLAY` to a Codex rollout containing an answered async question and `PERCH_CLAUDE_TRANSCRIPT` to a Claude transcript with an answered question or plan review. Run the same command with `replay_async_question replay_claude_requests` in place of `local_sources`. These tests print only source names, states and counts.


## Assets

The pigeon app icon is drawn in `ui/brands/perch.svg`. The bundled Inter and Vazirmatn font subsets have their licenses in `ui/fonts`. The Codex glyph uses a transparent background. The four bundled brand marks come from [Lobe Icons](https://github.com/lobehub/lobe-icons), package @lobehub/icons-static-svg 1.107.0. See [license](LICENSE-icons.txt).
