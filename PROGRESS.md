# Perch progress

Resume here after context loss. Plan: `PLAN.md`; design: `DESIGN.md`; compatibility evidence: `docs/compatibility.md`.

## Current state

- Branch: `perch-implementation` (created from `main` at `3899a1d`; work is never committed to main by this run).
- Baseline host: OpenCode Desktop 2.6.0 on Windows, contract 1.21, bundled CLI `opencode v2.6.0`.
- M0 in progress: compatibility record written, minimal plugin manifest/init created.

## Milestones

- [ ] M0 · Prove compatibility first
  - [x] Probe run with PowerShell 7: `OpenCode 2.6.0`, `Session list OK`, `permission list OK`, `form list OK`, exit 0.
  - [x] Sanitized wire shapes and pinned source mapping recorded in `docs/compatibility.md`.
  - [x] Copy pinned `plugin.schema.json` to `schemas/plugin.schema.json`.
  - [ ] Minimal plugin schema validation + real host load check (isolated profile).
  - [ ] Window open/close/click-through/cleanup check (isolated profile).
- [ ] M1 · Build a vertical slice
- [ ] M2 · Keep five sessions accurate
- [ ] M3 · Review requests safely
- [ ] M4 · Window and notifications
- [ ] M5 · Prove the behavior
- [ ] M6 · Deliver

## Commands and evidence

- `pwsh -NoProfile -File ./scripts/probe.ps1` (temporary PowerShell 7.4.6) → exit 0, see above.
- `opencode-cli.exe --version` → `opencode v2.6.0`; `service status` → loopback URL.
- `opencode-cli.exe api GET '/api/session?limit=1'` → data array + cursor; unauthenticated HTTP → 401.
- `GET /api/permission/request?location[directory]=<encoded temp dir>` and `/api/form?...` → returned matching location with empty data.

## Risks / gaps

- Host `ServerEvent` does not expose top-level event id/created or populated `directory`; dedup uses host-observable fields + resnapshot (documented in `docs/compatibility.md`).
- Service restart identity not tested (stopping live service is prohibited).
- Real permission/form pending payload was not present read-only; validated against pinned schema and will be tested with synthetic fixtures + isolated environment.

## Next step

Validate minimal plugin manifest against pinned schema, then run `--plugin-index` in an isolated `RUNE_DIRS_ROOT` profile to confirm the plugin loads and contributes its window/command; then continue M1.
