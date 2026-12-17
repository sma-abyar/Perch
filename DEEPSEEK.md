# Implementation prompt

Paste the following into a coding agent with this repository open.

> Build Perch as a native OpenCode Desktop 2.6.0 Psychoscript GUI plugin. Use plugin.toml, init.js, contract 1.21, ctx.AddWindow, Rune nodes and host Server services. No legacy Electron .cjs, Rust binary, standalone app or external server. Read README.md, PLAN.md and DESIGN.md first. You own implementation, verification, plugin packaging and documentation. Do not stop after scaffolding or the demo. Use the actual installed OpenCode 2.6 service and the version-matched upstream schema. Start with scripts/probe.ps1. Do not change OpenCode settings, stop its service, send prompts to existing sessions or approve real user requests during tests. Use an isolated disposable test environment for writes, or the fake transport if unavailable.
>
> Follow milestones M0–M6 in order. At each milestone run the specified checks, fix failures, and record commands, results, remaining risks and the next step in PROGRESS.md. Keep this file sufficient to resume after context loss. Make small local commits. Continue through all independent work if a host capability is missing. Preserve unrelated edits. Never publish credentials, user data or captured traffic. Keep release publication separate from building a local installer.
>
> Only enable actions backed by a verified contract. Do not guess payloads, fabricate progress or silently substitute demo data. For unavailable features explain the exact limitation in the UI and docs. Treat an unverified core feature as unfinished. Deliver a concise Persian report with the plugin archive path, installation and removal instructions, test evidence, observed compatibility and any gaps. DeepSeek is the coding agent. Perch needs no LLM account or inference calls.
