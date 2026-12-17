# Monitoring-only build

`dist/perch-0.1.0-monitor-only.zip` is the windows-only variant for monitoring without any write capability.

What changes from the normal archive:

- `plugin.toml` declares `capabilities = ["windows"]` only (no `server-write`).
- `mode.js` sets `{ monitorOnly: true }`, so the UI shows the read-only reason on review screens and never enables Allow once / Deny.
- Monitoring, session rows, pinning, notifications, quiet badge, compact mode, animations, frameless auto-open window, demo, forms hand-off and 30 s reconciliation all still work.
- `transport.js` still guards every non-GET request with the allowlist, decision allowlist (`once`/`reject` only), local target/ready/health checks and `Server.CanWrite()`. If a manual build removes `server-write` without setting `mode.js`, the host refuses the capability before dispatch and the failure is surfaced as unavailable; Perch still never retries automatically.

Build both archives with:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/package.ps1
```

The normal build is the default reply-enabled archive. Keep release publication separate from building these local archives.
