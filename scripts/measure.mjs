import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";

const require = createRequire(import.meta.url);
const D = require("../plugin/domain.js");

const NOW = 1_800_000_000_000;
const dirs = ["C:\\ProjectA", "C:\\ProjectB", "C:\\ProjectC", "C:\\ProjectD", "C:\\ProjectE"];
let state = D.reduce(D.createInitialState(NOW), { type: "SET_DEMO", enabled: true, now: NOW });
state = D.reduce(state, { type: "SET_DEMO", enabled: false, now: NOW });
state = D.reduce(state, { type: "SNAPSHOT_BEGIN", generation: 1, seq: 1, now: NOW });

const sessions = dirs.map((dir, i) => ({
    id: "s" + i,
    projectID: "p" + i,
    title: "Session " + i,
    model: { providerID: "demo", id: "model-x" },
    location: { directory: dir },
    time: { created: NOW - 100000, updated: NOW, busy: i < 2 ? NOW - (9000 + i * 72000) : undefined, idle: i >= 2 ? NOW - 12000 : undefined },
    outcome: i === 3 ? "failed" : undefined,
}));

state = D.reduce(state, {
    type: "SNAPSHOT_APPLY",
    seq: 1,
    now: NOW,
    sessions,
    permissions: [{ id: "r1", sessionID: "s2", action: "shell", resources: ["npm test"], location: { directory: dirs[2] } }],
    forms: [],
    openKeys: [D.sessionKey("local", dirs[4], "s4")],
    degraded: [],
});
state = D.reduce(state, { type: "SNAPSHOT_DONE", seq: 1, now: NOW, streamUp: true, degraded: [] });

const timings = [];
const changes = [];
for (let i = 0; i < 20; i += 1) {
    const sid = "s" + (i % 5);
    const dir = dirs[i % 5];
    if (i % 3 === 0) {
        changes.push({ type: "EVENT", now: NOW + i * 100, event: { type: "session.tool.called", serverId: "local", data: { sessionID: sid, assistantMessageID: "m", id: "call" + i, input: { command: "echo " + i }, executed: true, eventLocation: { directory: dir } } } });
    } else if (i % 3 === 1) {
        changes.push({ type: "EVENT", now: NOW + i * 100, event: { type: "session.tool.success", serverId: "local", data: { sessionID: sid, assistantMessageID: "m", id: "call" + (i - 1), content: [], executed: true, eventLocation: { directory: dir } } } });
    } else {
        changes.push({ type: "EVENT", now: NOW + i * 100, event: { type: "permission.asked", serverId: "local", data: { id: "r" + i, sessionID: sid, action: "edit", resources: ["src/file.ts"], eventLocation: { directory: dir } } } });
    }
    const started = performance.now();
    state = D.reduce(state, changes[changes.length - 1]);
    const rows = D.selectRows(state);
    const header = D.selectHeader(state);
    const detail = D.selectRunDetail(state, rows[0] ? rows[0].key : null);
    void header;
    void detail;
    timings.push(performance.now() - started);
}

const sorted = timings.slice().sort((a, b) => a - b);
const p50 = sorted[Math.floor(sorted.length * 0.5)];
const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
const max = sorted[sorted.length - 1];
const round = (n) => Math.round(n * 1000) / 1000;
console.log(
    JSON.stringify(
        {
            changes: timings.length,
            p50Ms: round(p50),
            p95Ms: round(p95),
            maxMs: round(max),
            note: "Synthetic in-process reducer/selector latency (Node), not end-to-end Desktop host frame latency. Streaming target p95 < 1000 ms and polling target p95 < 5000 ms are not measured by this script.",
        },
        null,
        2
    )
);
