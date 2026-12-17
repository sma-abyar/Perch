import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const D = require("../plugin/domain.js");

const NOW = 1_800_000_000_000;

function session(id, directory, extra = {}) {
    return {
        id,
        projectID: extra.projectID || "proj_" + directory,
        parentID: extra.parentID,
        agent: extra.agent || "build",
        model: extra.model || { providerID: "opencode-go", id: "model-x", variant: "high" },
        title: extra.title || id,
        outcome: extra.outcome,
        location: { directory },
        time: { created: NOW - 1000, updated: NOW, busy: extra.busy, idle: extra.idle, archived: extra.archived },
        ...extra,
    };
}

function permission(id, sid, directory, resources = ["echo hi"], extra = {}) {
    return {
        id,
        sessionID: sid,
        action: extra.action || "shell",
        resources,
        save: extra.save,
        metadata: extra.metadata,
        source: extra.source,
        message: extra.message,
        location: { directory },
    };
}

function form(id, sid, directory, extra = {}) {
    return {
        id,
        sessionID: sid,
        title: extra.title || "Which option?",
        fields: extra.fields || [{ key: "choice", type: "string" }],
        location: { directory },
    };
}

function hostEvent(type, data, directory = "C:\\proj") {
    return { type, data: { ...data, eventLocation: directory ? { directory } : undefined, eventCreated: data.eventCreated }, serverId: "local" };
}

function begin(state, { generation = 1, seq = 1, now = NOW, reconnect = false } = {}) {
    return D.reduce(state, { type: "SNAPSHOT_BEGIN", generation, seq, now, reconnect });
}

function snapshot(state, { sessions = [], permissions = [], forms = [], openKeys = [], degraded = [], seq = 1, now = NOW, generation = 1, streamUp = true } = {}) {
    let next = D.reduce(state, {
        type: "SNAPSHOT_APPLY",
        seq,
        generation,
        now,
        sessions,
        permissions,
        forms,
        openKeys,
        degraded,
    });
    next = D.reduce(next, { type: "SNAPSHOT_DONE", seq, now, streamUp, degraded });
    return next;
}

function liveState(overrides = {}) {
    const base = D.createInitialState(NOW);
    const begun = begin(base, { generation: 1, seq: 1 });
    return snapshot(begun, overrides);
}

test("five distinct rows, two running and one review; pending/running/pinned/recent order", () => {
    let s = liveState({
        sessions: [
            session("run1", "C:\\A", { title: "Billing", busy: NOW - 9000 }),
            session("run2", "C:\\B", { title: "Search", busy: NOW - 81000 }),
            session("fail", "C:\\C", { title: "Importer", outcome: "failed", idle: NOW - 12000, busy: NOW - 24000 }),
            session("idle", "C:\\D", { title: "Docs" }),
        ],
        permissions: [permission("req1", "pend", "C:\\E")],
        openKeys: [D.sessionKey("local", "C:\\D", "idle")],
    });
    s = D.reduce(s, {
        type: "EVENT",
        now: NOW,
        event: hostEvent("permission.asked", permission("req1", "pend", "C:\\E")),
    });
    // unknown owner session for the pending permission gets a row too = 5 rows total
    s = D.reduce(s, { type: "SESSION_UPSERT", generation: 1, now: NOW, session: session("pend", "C:\\E", { title: "Review row" }) });
    const rows = D.selectRows(s);
    assert.equal(rows.length, 5);
    assert.equal(rows.filter((r) => r.state === "pending").length, 1);
    assert.equal(rows.filter((r) => r.state === "running").length, 2);
    assert.equal(rows.filter((r) => r.state === "failed").length, 1);
    assert.equal(rows.filter((r) => r.state === "idle").length, 1);
    const header = D.selectHeader(s);
    assert.equal(header.running, 2);
    assert.equal(header.review, 1);
    assert.deepEqual(rows.map((r) => r.state), ["pending", "running", "running", "idle", "failed"]);
});

test("historical idle rows are excluded unless pinned or open, archived always excluded", () => {
    const s = liveState({
        sessions: [
            session("old", "C:\\A", { title: "Old idle" }),
            session("open", "C:\\A", { title: "Open idle" }),
            session("arch", "C:\\A", { title: "Archived", archived: NOW - 1 }),
        ],
        openKeys: [D.sessionKey("local", "C:\\A", "open")],
    });
    assert.deepEqual(D.selectRows(s).map((r) => r.sessionId), ["open"]);
});

test("distinct projects with identical titles stay distinct; pin limit five preserves order", () => {
    const sessions = [];
    for (let i = 0; i < 6; i += 1) {
        sessions.push(session("s" + i, "C:\\p" + i, { title: "Same title", outcome: "succeeded", idle: NOW - i }));
    }
    let s = liveState({ sessions });
    const pins = [0, 1, 2, 3, 4].map((i) => ({ server: "local", directory: "C:\\p" + i, sessionId: "s" + i }));
    s = D.reduce(s, { type: "PIN_SET", pins });
    assert.equal(s.pins.length, 5);
    s = D.reduce(s, { type: "PIN_SET", pins: [...pins, { server: "local", directory: "C:\\p5", sessionId: "s5" }] });
    assert.equal(s.pins.length, 5);
    const rows = D.selectRows(s);
    assert.equal(new Set(rows.map((r) => r.key)).size, rows.length);
    rows.forEach((r) => assert.equal(r.key, D.sessionKey("local", r.directory, r.sessionId)));
    assert.equal(rows[0].sessionId, "s0");
    assert.equal(rows[4].sessionId, "s4");
    assert.ok(rows.every((r) => r.title === "Same title"));
});

test("child pending groups under parent, uses actual owner for reply, no double count", () => {
    let s = liveState({
        sessions: [
            session("parent", "C:\\A", { title: "Parent run", busy: NOW - 5000 }),
            session("child", "C:\\A", { title: "Child agent", parentID: "parent", busy: NOW - 4000 }),
        ],
    });
    const p = permission("req_child", "child", "C:\\A");
    s = D.reduce(s, { type: "EVENT", now: NOW, event: hostEvent("permission.asked", p) });
    const rows = D.selectRows(s);
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row.sessionId, "parent");
    assert.equal(row.state, "pending");
    assert.equal(row.childLabel, "Child agent");
    assert.equal(row.pending[0].sessionId, "child");
    assert.equal(row.pending[0].requestId, "req_child");
    const review = D.reduce(s, { type: "REVIEW_OPEN", key: row.pending[0].key, now: NOW });
    assert.equal(review.ui.review.binding.owner, "child");
    assert.equal(review.ui.review.binding.location, "C:\\A");
});

test("event validation: malformed and unknown events request refresh; duplicate deduped; token deltas ignored", () => {
    const s = liveState({ sessions: [session("s1", "C:\\A", { busy: NOW - 1000 })] });
    const malformed = D.reduce(s, { type: "EVENT", now: NOW, event: hostEvent("permission.asked", { id: 42, sessionID: "s1" }) });
    assert.ok(Object.keys(malformed.refresh.locations).length >= 1 || malformed.refresh.inventory);
    const delta = D.reduce(s, { type: "EVENT", now: NOW, event: hostEvent("session.text.delta", { sessionID: "s1", delta: "x" }) });
    assert.equal(delta, s);
    const statusEvent = hostEvent("session.status", { sessionID: "s1", status: { type: "busy" } });
    const once = D.reduce(s, { type: "EVENT", now: NOW, event: statusEvent });
    const twice = D.reduce(once, { type: "EVENT", now: NOW, event: statusEvent });
    assert.equal(twice, once);
    const unknown = D.reduce(s, { type: "EVENT", now: NOW, event: hostEvent("session.mystery", { sessionID: "s1" }) });
    assert.ok(Object.keys(unknown.refresh.sessions).length > 0 || unknown.refresh.inventory);
});

test("busy, retry, idle and verified terminal outcome transitions", () => {
    let s = liveState({ sessions: [session("s1", "C:\\A", { busy: NOW - 2000 })] });
    s = D.reduce(s, { type: "EVENT", now: NOW, event: hostEvent("session.status", { sessionID: "s1", status: { type: "retry", attempt: 2, message: "rate limited", next: NOW + 5000 } }) });
    let row = D.selectRows(s)[0];
    assert.equal(row.state, "retrying");
    assert.match(row.statusText, /Retry 2/);
    s = D.reduce(s, { type: "EVENT", now: NOW, event: hostEvent("session.idle", { sessionID: "s1" }) });
    row = D.selectRows(s)[0];
    assert.equal(row.state, "idle");
    assert.equal(D.selectHeader(s).completed, 0);
    // tool completion does not prove turn end
    s = D.reduce(s, { type: "EVENT", now: NOW + 100, event: hostEvent("session.tool.called", { sessionID: "s1", assistantMessageID: "m1", id: "c1", input: { command: "npm test" }, executed: true }) });
    s = D.reduce(s, { type: "EVENT", now: NOW + 200, event: hostEvent("session.tool.success", { sessionID: "s1", assistantMessageID: "m1", id: "c1", content: [], executed: true }) });
    row = D.selectRows(s)[0];
    assert.equal(row.state, "idle");
    // fresh detail confirms success -> completed + terminal notification once
    s = D.reduce(s, { type: "SESSION_UPSERT", generation: 1, now: NOW + 300, session: session("s1", "C:\\A", { outcome: "succeeded", busy: NOW - 2000, idle: NOW + 250 }) });
    row = D.selectRows(s)[0];
    assert.equal(row.state, "completed");
    const notes = s.outbox.filter((o) => o.kind === "notify");
    assert.equal(notes.length, 1);
    assert.match(notes[0].title, /succeeded/i);
    // repeat detail does not notify again; tick does not reset timer or announce
    const beforeTimer = row.runningSince;
    const noRepeat = D.reduce(s, { type: "SESSION_UPSERT", generation: 1, now: NOW + 400, session: session("s1", "C:\\A", { outcome: "succeeded", busy: NOW - 2000, idle: NOW + 250 }) });
    assert.equal(noRepeat.outbox.filter((o) => o.kind === "notify").length, notes.length);
    const ticked = D.reduce(noRepeat, { type: "TICK", now: NOW + 1500 });
    assert.equal(ticked.outbox.filter((o) => o.kind === "announce").length, noRepeat.outbox.filter((o) => o.kind === "announce").length);
    assert.equal(D.selectRows(ticked)[0].runningSince === undefined || D.selectRows(ticked)[0].runningSince !== NOW + 1500, true);
    void beforeTimer;
});

test("running timer never resets across repaint ticks and repaint-safe elapsed", () => {
    let s = liveState({ sessions: [session("s1", "C:\\A", { busy: NOW - 5000 })] });
    const started = D.selectRows(s)[0].runningSince;
    s = D.reduce(s, { type: "TICK", now: NOW + 1000 });
    s = D.reduce(s, { type: "SNAPSHOT_APPLY", seq: s.snapshotSeq, generation: 1, now: NOW + 2000, sessions: [session("s1", "C:\\A", { busy: NOW - 5000 })], permissions: [], forms: [], openKeys: [], degraded: [] });
    assert.equal(D.selectRows(s)[0].runningSince, started);
    assert.equal(D.formatElapsed(D.selectRows(s)[0].elapsedMs), "0:07");
});

test("late snapshot from old generation is ignored; reconnect marks stale and disables writes", () => {
    let s = liveState({ sessions: [session("s1", "C:\\A", { busy: NOW - 1000 })] });
    assert.equal(D.canWrite(s), true);
    s = D.reduce(s, { type: "SNAPSHOT_BEGIN", generation: 2, seq: 2, now: NOW + 10, reconnect: true });
    assert.equal(D.canWrite(s), false);
    assert.equal(s.connection.state, "stale");
    const old = D.reduce(s, { type: "SNAPSHOT_APPLY", seq: 1, generation: 1, now: NOW + 20, sessions: [], permissions: [], forms: [], openKeys: [], degraded: [] });
    assert.equal(old, s);
    s = snapshot(s, { seq: 2, generation: 2, now: NOW + 30, sessions: [session("s1", "C:\\A", { busy: NOW - 1000 })] });
    assert.equal(D.canWrite(s), true);
    s = D.reduce(s, { type: "STREAM_DOWN", now: NOW + 40 });
    assert.equal(s.connection.state, "stale");
    assert.equal(D.canWrite(s), false);
    assert.equal(D.selectRows(s).length, 1);
});

test("initial history is silent; new pending keys aggregate; quiet keeps badge and suppresses notifications", () => {
    let s = liveState({
        sessions: [session("s1", "C:\\A")],
        permissions: [permission("old", "s1", "C:\\A")],
    });
    assert.equal(s.outbox.length, 0);
    assert.equal(D.selectBadge(s), 1);
    const p2 = permission("p2", "s1", "C:\\A");
    const p3 = permission("p3", "s1", "C:\\A");
    s = D.reduce(s, { type: "EVENT", now: NOW + 1, event: hostEvent("permission.asked", p2) });
    s = D.reduce(s, { type: "EVENT", now: NOW + 2, event: hostEvent("permission.asked", p3) });
    assert.equal(s.outbox.filter((o) => o.kind === "notify").length, 0);
    s = D.reduce(s, { type: "FLUSH_NOTIFICATIONS", now: NOW + 200 });
    const notes = s.outbox.filter((o) => o.kind === "notify");
    assert.equal(notes.length, 1);
    assert.match(notes[0].title, /2 requests need review/);
    s = D.reduce(s, { type: "OUTBOX_CLEAR", count: s.outbox.length });
    // reconnect resnapshot must not repeat pending toast
    s = D.reduce(s, { type: "SNAPSHOT_BEGIN", generation: 2, seq: 2, now: NOW + 500, reconnect: true });
    s = D.reduce(s, { type: "SNAPSHOT_APPLY", seq: 2, generation: 2, now: NOW + 510, sessions: [session("s1", "C:\\A")], permissions: [permission("old", "s1", "C:\\A"), p2, p3], forms: [], openKeys: [], degraded: [] });
    s = D.reduce(s, { type: "FLUSH_NOTIFICATIONS", now: NOW + 600 });
    assert.equal(s.outbox.filter((o) => o.kind === "notify").length, 0);
    // quiet mode
    s = D.reduce(s, { type: "SET_PREFERENCE", name: "quiet", value: true });
    const p4 = permission("p4", "s1", "C:\\A");
    s = D.reduce(s, { type: "EVENT", now: NOW + 700, event: hostEvent("permission.asked", p4) });
    s = D.reduce(s, { type: "FLUSH_NOTIFICATIONS", now: NOW + 900 });
    assert.equal(s.outbox.filter((o) => o.kind === "notify").length, 0);
    assert.equal(D.selectBadge(s), 4);
});

test("review binding, double click lock, changed request invalidates, result keeps other request", () => {
    let s = liveState({
        sessions: [session("s1", "C:\\A", { title: "Tax rounding" })],
        permissions: [permission("r1", "s1", "C:\\A"), permission("r2", "s1", "C:\\A")],
    });
    const items = D.selectPendingItems(s);
    assert.equal(items.length, 2);
    s = D.reduce(s, { type: "REVIEW_OPEN", key: items[0].key, now: NOW });
    const binding = s.ui.review.binding;
    assert.deepEqual(Object.keys(binding).sort(), ["digest", "generation", "location", "owner", "requestId"]);
    assert.equal(binding.generation, 1);
    assert.equal(binding.owner, "s1");
    assert.equal(binding.requestId, items[0].requestId);
    s = D.reduce(s, { type: "REVIEW_LOCK", key: binding.key || items[0].key, binding, decision: "once", now: NOW + 1 });
    assert.equal(s.ui.review.status, "checking");
    const lockedAgain = D.reduce(s, { type: "REVIEW_LOCK", key: items[0].key, binding, decision: "reject", now: NOW + 2 });
    assert.equal(lockedAgain, s);
    s = D.reduce(s, { type: "REVIEW_STATUS", status: "sending" });
    s = D.reduce(s, { type: "REVIEW_RESULT", key: items[0].key, binding, kind: "accepted", decision: "once", now: NOW + 3 });
    assert.equal(s.ui.review.status, "accepted");
    assert.equal(Object.keys(s.pendingPermissions).length, 1);
    assert.equal(s.ui.review.key, items[0].key, "focus stays on resolved request, never jumps to next");
    assert.ok(!Object.keys(s.pendingPermissions).includes(items[0].key));

    // changed payload while review open invalidates
    s = D.reduce(s, { type: "REVIEW_BACK" });
    assert.equal(s.ui.level, "overview");
    const remaining = D.selectPendingItems(s)[0];
    s = D.reduce(s, { type: "REVIEW_OPEN", key: remaining.key, now: NOW + 10 });
    const changed = permission("r2", "s1", "C:\\A", ["rm -rf /"]);
    s = D.reduce(s, { type: "EVENT", now: NOW + 11, event: hostEvent("permission.asked", changed, "C:\\A"), reconcile: true });
    assert.equal(s.ui.review.status, "changed");
});

test("review result outcomes: conflict removes, unavailable/unknown keep pending and require fresh review", () => {
    for (const kind of ["unavailable", "unknown", "refused"]) {
        let s = liveState({ sessions: [session("s1", "C:\\A")], permissions: [permission("r1", "s1", "C:\\A")] });
        const key = D.selectPendingItems(s)[0].key;
        s = D.reduce(s, { type: "REVIEW_OPEN", key, now: NOW });
        const binding = s.ui.review.binding;
        s = D.reduce(s, { type: "REVIEW_LOCK", key, binding, decision: "reject", now: NOW + 1 });
        s = D.reduce(s, { type: "REVIEW_RESULT", key, binding, kind, decision: "reject", now: NOW + 2 });
        assert.equal(s.ui.review.status, kind);
        assert.equal(Object.keys(s.pendingPermissions).length, 1);
        const again = D.reduce(s, { type: "REVIEW_LOCK", key, binding, decision: "once", now: NOW + 3 });
        assert.equal(again, s, "must require fresh review");
    }
    let s = liveState({ sessions: [session("s1", "C:\\A")], permissions: [permission("r1", "s1", "C:\\A")] });
    const key = D.selectPendingItems(s)[0].key;
    s = D.reduce(s, { type: "REVIEW_OPEN", key, now: NOW });
    const b = s.ui.review.binding;
    s = D.reduce(s, { type: "REVIEW_LOCK", key, binding: b, decision: "once", now: NOW + 1 });
    s = D.reduce(s, { type: "REVIEW_RESULT", key, binding: b, kind: "conflict", decision: "once", now: NOW + 2 });
    assert.equal(Object.keys(s.pendingPermissions).length, 0);
    assert.equal(s.ui.review.status, "conflict");
});

test("permission.replied removes only exact request; form events separate and summary safe", () => {
    let s = liveState({
        sessions: [session("s1", "C:\\A", { title: "Billing" })],
        permissions: [permission("r1", "s1", "C:\\A"), permission("r2", "s1", "C:\\A")],
    });
    s = D.reduce(s, { type: "EVENT", now: NOW + 1, event: hostEvent("permission.replied", { sessionID: "s1", requestID: "r1", reply: "once" }) });
    assert.equal(Object.keys(s.pendingPermissions).length, 1);
    assert.equal(D.selectPendingItems(s)[0].requestId, "r2");
    s = D.reduce(s, { type: "EVENT", now: NOW + 2, event: hostEvent("form.created", { form: form("f1", "s1", "C:\\A", { title: "Approve <b>plan</b>\nnext" }) }) });
    const pending = D.selectPendingItems(s);
    assert.equal(pending.length, 2);
    const f = pending.find((x) => x.kind === "form");
    assert.equal(f.formId, "f1");
    assert.match(f.summary, /Approve <b>plan<\/b>/);
    assert.equal(D.selectHeader(s).review, 2);
    s = D.reduce(s, { type: "EVENT", now: NOW + 3, event: hostEvent("form.cancelled", { id: "f1", sessionID: "s1" }) });
    const afterCancel = D.selectPendingItems(s);
    assert.equal(afterCancel.length, 1);
    assert.equal(afterCancel[0].requestId, "r2");
    assert.equal(afterCancel[0].kind, "permission");
});

test("forms.replied and review form review has no allow/deny decision", () => {
    let s = liveState({ sessions: [session("s1", "C:\\A")], forms: [form("f1", "s1", "C:\\A")] });
    const key = D.selectPendingItems(s)[0].key;
    s = D.reduce(s, { type: "REVIEW_OPEN", key, now: NOW });
    assert.equal(s.ui.review.kind, "form");
    assert.equal(s.ui.review.binding.owner, "s1");
    assert.equal(s.ui.review.binding.requestId, "f1");
    s = D.reduce(s, { type: "REVIEW_LOCK", key, binding: s.ui.review.binding, decision: "once", now: NOW + 1 });
    assert.equal(s.ui.review.status, "ready", "forms cannot be locked for a reply");
    s = D.reduce(s, { type: "EVENT", now: NOW + 2, event: hostEvent("form.replied", { id: "f1", sessionID: "s1", answer: { a: "b" } }) });
    assert.equal(s.ui.review.status, "resolved");
});

test("safeText escapes control and bidi characters but preserves whitespace and plain markup text", () => {
    const raw = "line1\n\tline2\u202Eevil\u0007 <script>x</script>";
    const safe = D.safeText(raw);
    assert.match(safe, /line1\n\tline2/);
    assert.ok(!safe.includes("\u202E"));
    assert.ok(!safe.includes("\u0007"));
    assert.match(safe, /\\u202E/);
    assert.match(safe, /\\u0007/);
    assert.match(safe, /<script>x<\/script>/);
    const p = D.summarizePermission(permission("r", "s", "C:\\A", ["npm test -- a\nb"], { message: "Run in billing/\u202E" }));
    assert.match(p.command, /npm test -- a\nb/);
    assert.ok(!p.message.includes("\u202E"));
    assert.equal(p.ambiguous, false);
    const ambiguous = D.summarizePermission(permission("r2", "s", "C:\\A", []));
    assert.equal(ambiguous.ambiguous, true);
});

test("activity list capped at 50 per session and summaries newest last", () => {
    let s = liveState({ sessions: [session("s1", "C:\\A", { busy: NOW - 1000 })] });
    for (let i = 0; i < 60; i += 1) {
        s = D.reduce(s, { type: "EVENT", now: NOW + i, event: hostEvent("session.tool.called", { sessionID: "s1", assistantMessageID: "m1", id: "c" + i, input: { command: "echo " + i }, executed: true }) });
        s = D.reduce(s, { type: "EVENT", now: NOW + i + 0.5, event: hostEvent("session.tool.success", { sessionID: "s1", assistantMessageID: "m1", id: "c" + i, content: [], executed: true }) });
    }
    const activities = s.activity[D.sessionKey("local", "C:\\A", "s1")];
    assert.equal(activities.length, 50);
    assert.equal(activities[activities.length - 1].callId, "c59");
    assert.ok(activities.every((a) => a.durationMs !== undefined));
    const detail = D.selectRunDetail(s, D.sessionKey("local", "C:\\A", "s1"));
    assert.equal(detail.activities.length, 5);
});

test("review next cycles explicitly, escape/back returns to overview", () => {
    let s = liveState({
        sessions: [session("s1", "C:\\A"), session("s2", "C:\\B")],
        permissions: [permission("r1", "s1", "C:\\A"), permission("r2", "s2", "C:\\B")],
    });
    const items = D.selectPendingItems(s);
    s = D.reduce(s, { type: "REVIEW_OPEN", key: items[0].key, now: NOW });
    assert.equal(D.selectReview(s).index, 0);
    s = D.reduce(s, { type: "REVIEW_NEXT", now: NOW + 1 });
    assert.equal(D.selectReview(s).index, 1);
    assert.equal(s.ui.review.binding.requestId, items[1].requestId);
    s = D.reduce(s, { type: "REVIEW_BACK" });
    assert.equal(s.ui.level, "overview");
    assert.equal(s.ui.review, null);
});

test("demo is explicit, labelled and includes required five-row scenario", () => {
    let s = D.createInitialState(NOW);
    assert.equal(s.demo, false);
    s = D.reduce(s, { type: "SET_DEMO", enabled: true, now: NOW });
    assert.equal(s.demo, true);
    assert.equal(s.connection.state, "demo");
    assert.equal(s.sessions && Object.keys(s.sessions).length, 5);
    assert.equal(D.selectHeader(s).running, 2);
    assert.equal(D.selectHeader(s).review, 1);
    assert.equal(D.selectRows(s).length, 5);
    assert.equal(D.canWrite(s), false);
    const off = D.reduce(s, { type: "SET_DEMO", enabled: false, now: NOW + 1 });
    assert.equal(off.demo, false);
    assert.equal(Object.keys(off.sessions).length, 0);
});

test("connection error states are distinct and recoverable", () => {
    for (const kind of ["unavailable", "unauthorized", "malformed"]) {
        let s = begin(D.createInitialState(NOW), { generation: 1, seq: 1 });
        s = D.reduce(s, { type: "SNAPSHOT_ERROR", seq: 1, now: NOW, kind, message: kind });
        assert.equal(s.connection.state, kind);
        assert.equal(D.canWrite(s), false);
    }
    let s = liveState({ sessions: [], permissions: [], forms: [], openKeys: [] });
    assert.equal(s.connection.state, "empty");
    assert.equal(D.selectEmptyState(s).kind, "empty");
});

test("pending reconcile replaces only the target location and keeps other locations", () => {
    let s = liveState({
        sessions: [session("s1", "C:\\A"), session("s2", "C:\\B")],
        permissions: [permission("r1", "s1", "C:\\A"), permission("r2", "s2", "C:\\B")],
        forms: [form("f1", "s1", "C:\\A", {})],
    });
    const oldA = D.selectPendingItems(s).filter((x) => x.directory === "C:\\A").map((x) => x.key);
    s = D.reduce(s, {
        type: "PENDING_RECONCILE",
        generation: 1,
        directory: "C:\\A",
        permissions: [permission("r3", "s1", "C:\\A")],
        forms: [],
        now: NOW + 10,
    });
    const items = D.selectPendingItems(s);
    assert.ok(!items.some((x) => oldA.includes(x.key)));
    assert.ok(items.some((x) => x.requestId === "r3" && x.directory === "C:\\A"));
    assert.ok(items.some((x) => x.requestId === "r2" && x.directory === "C:\\B"));
    assert.equal(D.selectHeader(s).review, 2);
});

test("permission digest changes when any scope field changes", () => {
    const base = permission("r1", "s1", "C:\\A", ["cmd"], { save: ["cmd"], metadata: { a: 1 } });
    const d1 = D.permissionDigest(base);
    assert.notEqual(d1, D.permissionDigest({ ...base, resources: ["other"] }));
    assert.notEqual(d1, D.permissionDigest({ ...base, save: ["all"] }));
    assert.notEqual(d1, D.permissionDigest({ ...base, metadata: { a: 2 } }));
    assert.notEqual(d1, D.permissionDigest({ ...base, message: "changed" }));
});

test("two-hour window uses actual runs, retains long tasks, requests and pins", () => {
    const edge = NOW - 7200000;
    const old = edge - 86400000;
    const dir = "C:\\demo";
    const key = id => D.sessionKey("local", dir, id);
    let s = liveState({
        sessions: [
            session("stale", dir, { idle: old, outcome: "succeeded" }),
            session("edge", dir, { idle: edge, outcome: "failed" }),
            session("working", dir, { busy: old }),
            session("waiting", dir, { idle: old }),
            session("saved", dir, { idle: old, outcome: "succeeded" }),
        ],
        permissions: [permission("req", "waiting", dir)],
        openKeys: [key("stale")],
    });
    s = D.reduce(s, { type: "PIN_SET", pins: [{ server: "local", directory: dir, sessionId: "saved" }] });
    assert.deepEqual(D.selectRows(s).map(r => r.sessionId), ["waiting", "working", "saved", "edge"]);
    s = D.reduce(s, {type: "TICK", now: NOW + 1});
    assert.deepEqual(D.selectRows(s).map(r => r.sessionId), ["waiting", "working", "saved"]);
});
