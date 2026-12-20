import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const D = require("../plugin/domain.js");
const V = require("../plugin/view.js");

const NOW = 1_800_000_000_000;

function isObj(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
}

function fakeUi() {
    const ui = { hex: (color) => color };
    for (const name of ["box", "row", "col", "frame", "spacer", "divider", "text", "icon", "loader", "button", "iconButton", "field", "switch", "pill", "badge", "metric"]) {
        ui[name] = (...args) => {
            let props = {};
            let children = [];
            if (name === "icon" || name === "text" || name === "shimmer") {
                children = [args[0]];
                if (isObj(args[1]) && isObj(args[2])) props = { ...args[1], ...args[2] };
                else if (isObj(args[1])) props = { ...args[1] };
            } else if (isObj(args[0])) {
                if (isObj(args[1])) {
                    props = { ...args[0], ...args[1] };
                    if (Array.isArray(args[2])) children = args[2];
                } else {
                    props = { ...args[0] };
                    if (Array.isArray(args[1])) children = args[1];
                }
            }
            return { type: name, style: {}, props, children: children.filter((c) => c !== undefined && c !== null) };
        };
    }
    return ui;
}

function fakeView(opts = {}) {
    return {
        dark: true,
        reducedMotion: opts.reducedMotion === true,
        Memo(key, version, build) {
            return build();
        },
        Handler(fn) {
            return fn;
        },
    };
}

function fakeActions() {
    const calls = [];
    const actions = new Proxy(
        {},
        {
            get(target, prop) {
                if (typeof prop !== "string") return undefined;
                return (...args) => {
                    calls.push([prop, ...args]);
                };
            },
        }
    );
    return { actions, calls };
}

function makeView() {
    const ui = fakeUi();
    const view = V.createView(ui);
    return { ui, view };
}

function allNodes(node, out = []) {
    if (!node || typeof node !== "object") return out;
    out.push(node);
    if (Array.isArray(node.children)) {
        for (const child of node.children) allNodes(child, out);
    }
    return out;
}

function allText(node) {
    return allNodes(node)
        .map((n) => {
            if (n.type === "text" && typeof n.children?.[0] === "string") return n.children[0];
            if (typeof n.props?.text === "string") return n.props.text;
            return "";
        })
        .filter((t) => t !== "")
        .join("|");
}

function actionNodeText(n) {
    if (!n || !n.props || n.props.role !== "button") return "";
    if (typeof n.children?.[0] === "string") return n.children[0];
    if (n.children?.[0] && n.children[0].type === "text") return n.children[0].children?.[0] || "";
    return "";
}

function actionNodes(tree, text) {
    return allNodes(tree).filter((n) => n.props && n.props.role === "button" && (n.props.label === text || actionNodeText(n) === text));
}

function findButton(tree, text) {
    return actionNodes(tree, text)[0] || null;
}

function modelFor(state, extras = {}) {
    return {
        state,
        rows: D.selectRows(state),
        header: D.selectHeader(state),
        review: D.selectReview(state),
        run: state.ui.selectedSessionKey ? D.selectRunDetail(state, state.ui.selectedSessionKey) : null,
        empty: D.selectEmptyState(state),
        editor: { Text: () => extras.query || "", Version: () => 0 },
        writable: extras.writable === undefined ? true : extras.writable,
        writeReason: extras.writeReason || "",
        canOpenLink: extras.canOpenLink === undefined ? false : extras.canOpenLink,
        linkNotice: state.ui.linkNotice,
        ...extras,
    };
}

function rawSession(id, dir, extra = {}) {
    return { id, projectID: "p", title: id, model: { providerID: "p", id: "model-x" }, location: { directory: dir }, time: { created: 1, updated: NOW, busy: extra.busy, idle: extra.idle }, ...extra };
}

function perm(id, sid, dir, extra = {}) {
    return { id, sessionID: sid, action: "shell", resources: ["echo hi"], location: { directory: dir }, ...extra };
}

test("overview renders five rows, counts, labels and elapsed time", () => {
    let s = D.createInitialState(NOW);
    s = D.reduce(s, { type: "SNAPSHOT_BEGIN", generation: 1, seq: 1, now: NOW });
    s = D.reduce(s, { type: "SNAPSHOT_APPLY", seq: 1, now: NOW, sessions: [rawSession("run1", "C:\\Billing", { title: "Billing", busy: NOW - 9000 }), rawSession("run2", "C:\\Search", { title: "Search", busy: NOW - 81000 }), rawSession("fail", "C:\\Importer", { title: "Importer", outcome: "failed", idle: NOW - 12000, busy: NOW - 24000 }), rawSession("idle", "C:\\Docs", { title: "Docs" })], permissions: [perm("r1", "pend", "C:\\Tax", { title: "Tax" })], forms: [], openKeys: [D.sessionKey("local", "C:\\Docs", "idle")], degraded: [] });
    s = D.reduce(s, { type: "SNAPSHOT_DONE", seq: 1, now: NOW, streamUp: true, degraded: [] });
    const { view } = makeView();
    const { actions } = fakeActions();
    const tree = view.render(fakeView(), modelFor(s), actions, { id: "perch", focused: false, width: 376, height: 320 });
    const text = allText(tree);
    assert.match(text, /2 running/);
    assert.match(text, /1 needs review/);
    assert.match(text, /Billing/);
    assert.match(text, /Search/);
    assert.match(text, /0:09/);
    assert.match(text, /1:21/);
    const nodes = allNodes(tree);
    const rows = nodes.filter((n) => n.type === "row" && n.props.role === "button" && n.props.label && n.props.label.includes("Billing"));
    assert.equal(rows.length, 1);
    assert.match(rows[0].props.label, /Billing/);
    assert.ok(rows[0].props.onPress, "row press handler exists");
});

test("a partially clamped expansion stays at its original screen coordinates on first paint", () => {
    const { view } = makeView();
    const frame = { from: {width: 153, height: 36}, to: {width: 376, height: 320}, dx: 117, dy: 79 };
    for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
        const mask = view.revealCard({}, {...frame, progress}).children[0];
        const offset = mask.props.offset;
        assert.equal(offset.x, Math.round(117 * (1 - progress)));
        assert.equal(offset.y, Math.round(79 * (1 - progress)));
        assert.equal(offset.x + mask.children[0].props.offset.x, 0);
        assert.equal(offset.y + mask.children[0].props.offset.y, 0);
    }
});

test("compact overview collapses to header, five marks and accessible summary", () => {
    let s = D.createInitialState(NOW);
    s = D.reduce(s, { type: "SET_PREFERENCE", name: "compact", value: true });
    s = D.reduce(s, { type: "SNAPSHOT_BEGIN", generation: 1, seq: 1, now: NOW });
    s = D.reduce(s, { type: "SNAPSHOT_APPLY", seq: 1, now: NOW, sessions: [rawSession("r1", "C:\\A", { busy: NOW - 1000 }), rawSession("r2", "C:\\B", { busy: NOW - 1000 }), rawSession("r3", "C:\\C")], permissions: [perm("p1", "r3", "C:\\C")], forms: [], openKeys: [], degraded: [] });
    s = D.reduce(s, { type: "SNAPSHOT_DONE", seq: 1, now: NOW, streamUp: true });
    const { view } = makeView();
    const { actions } = fakeActions();
    const tree = view.render(fakeView(), modelFor(s), actions, { id: "perch", focused: false, width: 376, height: 44 });
    const text = allText(tree);
    assert.match(text, /1 review/);
    assert.ok(findButton(tree, "Expand overview"), "compact header has an Expand overview control");
    const nodes = allNodes(tree);
    const root = nodes[0];
    assert.match(String(root.props.label || ""), /2 running/);
    assert.ok(nodes.some((n) => n.props && n.props.label && /A:/.test(n.props.label)), "status marks carry accessible labels");
    assert.ok(!text.includes("Billing"), "rows are collapsed");
});

test("run detail shows last five activities and omits unknown plan progress or percentages", () => {
    let s = D.createInitialState(NOW);
    s = D.reduce(s, { type: "SNAPSHOT_BEGIN", generation: 1, seq: 1, now: NOW });
    s = D.reduce(s, { type: "SNAPSHOT_APPLY", seq: 1, now: NOW, sessions: [rawSession("s1", "C:\\A", { title: "Billing API", busy: NOW - 9000 })], permissions: [], forms: [], openKeys: [], degraded: [] });
    s = D.reduce(s, { type: "SNAPSHOT_DONE", seq: 1, now: NOW, streamUp: true });
    const key = D.sessionKey("local", "C:\\A", "s1");
    for (let i = 0; i < 6; i += 1) {
        s = D.reduce(s, { type: "EVENT", now: NOW + i, event: { type: "session.tool.called", serverId: "local", data: { sessionID: "s1", assistantMessageID: "m", id: "c" + i, input: { command: "echo " + i }, executed: true, eventLocation: { directory: "C:\\A" } } } });
        s = D.reduce(s, { type: "EVENT", now: NOW + i + 0.5, event: { type: "session.tool.success", serverId: "local", data: { sessionID: "s1", assistantMessageID: "m", id: "c" + i, content: [], executed: true, eventLocation: { directory: "C:\\A" } } } });
    }
    s = D.reduce(s, { type: "OPEN_SESSION", key, now: NOW + 10 });
    const { view } = makeView();
    const { actions } = fakeActions();
    const tree = view.render(fakeView(), modelFor(s), actions, { id: "perch", focused: true, width: 376, height: 320 });
    const text = allText(tree);
    assert.match(text, /Billing API/);
    assert.match(text, /model-x/);
    assert.match(text, /echo 5/);
    assert.ok(!text.includes("echo 0"), "only last five activities");
    assert.ok(!/%/.test(text), "no fabricated percentage");
    assert.ok(!/Step \d+ of \d+/.test(text), "no fabricated step count");
    assert.match(text, /All sessions/);
    assert.ok(!text.includes("Open run"), "no unverified deep link offered");
    assert.match(text, /Copy session ID/);
});

test("permission review shows full command and scope, allow once/deny, no autofocus, disabled when not writable", () => {
    let s = D.createInitialState(NOW);
    s = D.reduce(s, { type: "SNAPSHOT_BEGIN", generation: 1, seq: 1, now: NOW });
    s = D.reduce(s, { type: "SNAPSHOT_APPLY", seq: 1, now: NOW, sessions: [rawSession("s1", "C:\\Billing", { title: "Tax rounding" })], permissions: [perm("r1", "s1", "C:\\Billing", { resources: ["npm test -- invoice\nsecond line"], message: "Run command in billing/", metadata: { cwd: "billing/", command: "npm test" }, save: ["npm test*"] })], forms: [], openKeys: [], degraded: [] });
    s = D.reduce(s, { type: "SNAPSHOT_DONE", seq: 1, now: NOW, streamUp: true });
    const key = D.selectPendingItems(s)[0].key;
    s = D.reduce(s, { type: "REVIEW_OPEN", key, now: NOW });
    const { view } = makeView();
    const { actions } = fakeActions();
    let tree = view.render(fakeView(), modelFor(s, { writable: true }), actions, { id: "perch", focused: true, width: 376, height: 320 });
    let text = allText(tree);
    assert.match(text, /Permission needed/);
    assert.match(text, /Billing/);
    assert.match(text, /Tax rounding/);
    assert.match(text, /npm test -- invoice\nsecond line/);
    assert.match(text, /Run command in billing\//);
    assert.match(text, /npm test\*/);
    assert.match(text, /cwd/);
    const deny = findButton(tree, "Deny");
    const allow = findButton(tree, "Allow once");
    assert.ok(deny && allow);
    assert.ok(!("autofocus" in allow.props) && !("autofocus" in deny.props));
    assert.equal(allow.props.disabled, false);
    assert.equal(deny.props.disabled, false);
    // ambiguous hides decisions
    let amb = D.createInitialState(NOW);
    amb = D.reduce(amb, { type: "SNAPSHOT_BEGIN", generation: 1, seq: 1, now: NOW });
    amb = D.reduce(amb, { type: "SNAPSHOT_APPLY", seq: 1, now: NOW, sessions: [rawSession("s1", "C:\\Billing")], permissions: [perm("r1", "s1", "C:\\Billing", { resources: [] })], forms: [], openKeys: [], degraded: [] });
    amb = D.reduce(amb, { type: "SNAPSHOT_DONE", seq: 1, now: NOW, streamUp: true });
    amb = D.reduce(amb, { type: "REVIEW_OPEN", key: D.selectPendingItems(amb)[0].key, now: NOW });
    tree = view.render(fakeView(), modelFor(amb, { writable: true }), actions, { width: 376, height: 320 });
    text = allText(tree);
    assert.match(text, /Scope is incomplete/);
    assert.ok(!text.includes("Allow once"));
    assert.ok(!text.includes("Deny"));
    // offline disables actions and explains
    tree = view.render(fakeView(), modelFor(s, { writable: false, writeReason: "OpenCode is offline." }), actions, { width: 376, height: 320 });
    assert.equal(findButton(tree, "Allow once").props.disabled, true);
    assert.match(allText(tree), /OpenCode is offline/);
});

test("review shows checking/sending/resolved states without actions", () => {
    let s = D.createInitialState(NOW);
    s = D.reduce(s, { type: "SNAPSHOT_BEGIN", generation: 1, seq: 1, now: NOW });
    s = D.reduce(s, { type: "SNAPSHOT_APPLY", seq: 1, now: NOW, sessions: [rawSession("s1", "C:\\A")], permissions: [perm("r1", "s1", "C:\\A")], forms: [], openKeys: [], degraded: [] });
    s = D.reduce(s, { type: "SNAPSHOT_DONE", seq: 1, now: NOW, streamUp: true });
    const key = D.selectPendingItems(s)[0].key;
    s = D.reduce(s, { type: "REVIEW_OPEN", key, now: NOW });
    const binding = s.ui.review.binding;
    s = D.reduce(s, { type: "REVIEW_LOCK", key, binding, decision: "once", now: NOW + 1 });
    const { view } = makeView();
    const { actions } = fakeActions();
    let tree = view.render(fakeView(), modelFor(s), actions, { width: 376, height: 320 });
    assert.match(allText(tree), /Checking status/);
    assert.ok(!findButton(tree, "Allow once") && !findButton(tree, "Deny"));
    s = D.reduce(s, { type: "REVIEW_STATUS", status: "sending" });
    tree = view.render(fakeView(), modelFor(s), actions, { width: 376, height: 320 });
    assert.match(allText(tree), /Sending/);
    s = D.reduce(s, { type: "REVIEW_RESULT", key, binding, kind: "accepted", decision: "once", now: NOW + 2 });
    tree = view.render(fakeView(), modelFor(s), actions, { width: 376, height: 320 });
    assert.match(allText(tree), /Allowed once/);
    assert.ok(!findButton(tree, "Allow once"));
});

test("form review offers safe question summary and handoff, never allow/deny", () => {
    let s = D.createInitialState(NOW);
    s = D.reduce(s, { type: "SNAPSHOT_BEGIN", generation: 1, seq: 1, now: NOW });
    s = D.reduce(s, { type: "SNAPSHOT_APPLY", seq: 1, now: NOW, sessions: [rawSession("s1", "C:\\A")], permissions: [], forms: [{ id: "f1", sessionID: "s1", title: "Choose <b>option</b>", fields: [{ key: "a", label: "First\ntext" }], location: { directory: "C:\\A" } }], openKeys: [], degraded: [] });
    s = D.reduce(s, { type: "SNAPSHOT_DONE", seq: 1, now: NOW, streamUp: true });
    const key = D.selectPendingItems(s)[0].key;
    s = D.reduce(s, { type: "REVIEW_OPEN", key, now: NOW });
    const { view } = makeView();
    const { actions } = fakeActions();
    let tree = view.render(fakeView(), modelFor(s, { canOpenLink: false }), actions, { width: 376, height: 320 });
    let text = allText(tree);
    assert.match(text, /Answer needed/);
    assert.match(text, /Choose <b>option<\/b>/);
    assert.match(text, /Answer this in OpenCode/);
    assert.match(text, /Copy session ID/);
    assert.ok(!text.includes("Allow once"));
    assert.ok(!text.includes("Deny"));
    tree = view.render(fakeView(), modelFor(s, { canOpenLink: true }), actions, { width: 376, height: 320 });
    text = allText(tree);
    assert.match(text, /Answer in OpenCode/);
});

test("distinct offline/auth/malformed/empty states are recoverable and demo never appears automatically", () => {
    const { view } = makeView();
    const { actions } = fakeActions();
    for (const kind of ["unavailable", "unauthorized", "malformed"]) {
        let s = D.createInitialState(NOW);
        s = D.reduce(s, { type: "SNAPSHOT_BEGIN", generation: 1, seq: 1, now: NOW });
        s = D.reduce(s, { type: "SNAPSHOT_ERROR", seq: 1, now: NOW, kind, message: kind });
        const tree = view.render(fakeView(), modelFor(s), actions, { width: 376, height: 320 });
        const text = allText(tree);
        assert.ok(text.includes(D.selectEmptyState(s).title), kind);
        assert.match(text, /Retry/);
        assert.ok(!/SIMULATED/i.test(text));
    }
    let empty = D.createInitialState(NOW);
    empty = D.reduce(empty, { type: "SNAPSHOT_BEGIN", generation: 1, seq: 1, now: NOW });
    empty = D.reduce(empty, { type: "SNAPSHOT_APPLY", seq: 1, now: NOW, sessions: [], permissions: [], forms: [], openKeys: [], degraded: [] });
    empty = D.reduce(empty, { type: "SNAPSHOT_DONE", seq: 1, now: NOW, streamUp: true });
    const emptyTree = view.render(fakeView(), modelFor(empty), actions, { width: 376, height: 320 });
    assert.match(allText(emptyTree), /No recent runs/);
    assert.match(allText(emptyTree), /Choose sessions/);
    assert.ok(!/SIMULATED/i.test(allText(emptyTree)));
    const demo = D.reduce(empty, { type: "SET_DEMO", enabled: true, now: NOW });
    const demoTree = view.render(fakeView(), modelFor(demo), actions, { width: 376, height: 320 });
    assert.match(allText(demoTree), /SIMULATED/i);
});

test("picker shows search field, pinned count, disabled pin at limit and load more", () => {
    let s = D.createInitialState(NOW);
    s = D.reduce(s, { type: "PIN_SET", pins: [0, 1, 2, 3, 4].map((i) => ({ server: "local", directory: "C:\\P" + i, sessionId: "s" + i })) });
    s = D.reduce(s, { type: "OPEN_PICKER", now: NOW });
    s = D.reduce(s, { type: "PICKER_STATE", patch: { items: [{ sessionId: "s9", directory: "C:\\P9", title: "Ninth", project: "P9", key: D.sessionKey("local", "C:\\P9", "s9") }, { sessionId: "s0", directory: "C:\\P0", title: "Pinned", project: "P0", key: D.sessionKey("local", "C:\\P0", "s0") }], nextCursor: "n1", loaded: true } });
    s = D.reduce(s, { type: "SESSIONS_OPEN" , now: NOW });
    const { view } = makeView();
    const { actions } = fakeActions();
    const tree = view.render(fakeView(), modelFor(s, { query: "abc" }), actions, { width: 376, height: 320 });
    const text = allText(tree);
    assert.match(text, /Pin sessions/);
    assert.match(text, /5\/5/);
    assert.match(text, /Ninth/);
    assert.match(text, /Unpin/);
    assert.match(text, /Load more/);
    const fields = allNodes(tree).filter((n) => n.type === "field");
    assert.equal(fields.length, 1);
    assert.equal(fields[0].props.placeholder, "Search sessions");
    const pinButtons = actionNodes(tree, "Pin");
    assert.ok(pinButtons.every((b) => b.props.disabled === true), "pin disabled at limit");
});

test("animations are smooth by default and suppressed under reduced motion", () => {
    let s = D.createInitialState(NOW);
    s = D.reduce(s, { type: "SNAPSHOT_BEGIN", generation: 1, seq: 1, now: NOW });
    s = D.reduce(s, { type: "SNAPSHOT_APPLY", seq: 1, now: NOW, sessions: [rawSession("run1", "C:\\A", { title: "Running", busy: NOW - 5000 }), rawSession("idle", "C:\\B", { title: "Idle" })], permissions: [], forms: [], openKeys: [D.sessionKey("local", "C:\\B", "idle")], degraded: [] });
    s = D.reduce(s, { type: "SNAPSHOT_DONE", seq: 1, now: NOW, streamUp: true });
    const { view } = makeView();
    const { actions } = fakeActions();
    let tree = view.render(fakeView({ reducedMotion: false }), modelFor(s), actions, { width: 376, height: 320 });
    const nodes = allNodes(tree);
    const root = nodes[0];
    assert.equal(root.props.key, "perch-root");
    assert.equal(root.props.layout, true);
    const still = nodes.find((n) => n.type === "col" && String(n.props.key).startsWith("perch-content-"));
    assert.equal(still.props.enter, "fade");
    const row = nodes.find((n) => n.type === "row" && n.props.role === "button" && /A\. Running/.test(String(n.props.label)));
    assert.ok(row);
    assert.equal(row.props.layout, true);
    assert.match(String(row.props.enter || ""), /slide-up/);
    assert.ok(row.props.pressScale > 0 && row.props.pressScale < 1);
    assert.ok(row.props.bounce > 0 && row.props.bounce < 1);
    assert.equal(row.props.hoverTransition, 0.16);
    const spin = nodes.find((n) => n.type === "box" && n.props.loop === "spin:2.4");
    assert.ok(spin, "running glyph has a gentle spin loop");
    const btn = findButton(tree, "Compact overview");
    assert.ok(btn.props.pressScale > 0 && btn.props.pressScale < 1);
    assert.ok(btn.props.bounce > 0);
    assert.equal(btn.props.hoverTransition, 0.16);
    // run detail has loader and slide-up body
    s = D.reduce(s, { type: "OPEN_SESSION", key: D.sessionKey("local", "C:\\A", "run1"), now: NOW });
    tree = view.render(fakeView({ reducedMotion: false }), modelFor(s, { transition: { key: "run", progress: 0.5 } }), actions, { width: 376, height: 320 });
    assert.ok(allNodes(tree).some((n) => n.type === "loader"));
    assert.ok(allNodes(tree).some((n) => n.type === "col" && n.props.key === "run-body" && /slide-up/.test(String(n.props.enter || ""))));
    const enteringRun = allNodes(tree).find((n) => n.type === "col" && String(n.props.key).startsWith("perch-content-"));
    assert.equal(enteringRun.props.enter, "fade");
    // reduced motion: no transition opacity/offset, loop, pressScale or loader animations
    tree = view.render(fakeView({ reducedMotion: true }), modelFor(s, { transition: { key: "run", progress: 0.5 } }), actions, { width: 376, height: 320 });
    const reducedNodes = allNodes(tree);
    assert.equal(reducedNodes[0].props.layout, false);
    const reducedContent = reducedNodes.find((n) => n.type === "col" && String(n.props.key).startsWith("perch-content-"));
    assert.equal(reducedContent.props.enter, undefined);
    assert.equal(reducedContent.props.offset, undefined);
    assert.ok(!reducedNodes.some((n) => typeof n.props.enter === "string"));
    assert.ok(!reducedNodes.some((n) => typeof n.props.exit === "string"));
    assert.ok(!reducedNodes.some((n) => typeof n.props.loop === "string"));
    assert.ok(!reducedNodes.some((n) => n.type === "loader"));
    const back = findButton(tree, "Back to overview");
    assert.equal(back.props.hoverTransition, "instant");
    assert.equal(back.props.pressScale, undefined);
    assert.equal(back.props.bounce, undefined);
});

test("malicious markup and controls stay isolated plain text", () => {
    let s = D.createInitialState(NOW);
    s = D.reduce(s, { type: "SNAPSHOT_BEGIN", generation: 1, seq: 1, now: NOW });
    s = D.reduce(s, { type: "SNAPSHOT_APPLY", seq: 1, now: NOW, sessions: [rawSession("s1", "C:\\A")], permissions: [perm("r1", "s1", "C:\\A", { resources: ["<script>alert(1)</script>\u202E\u0007"], message: "<img src=x onerror=1>" })], forms: [], openKeys: [], degraded: [] });
    s = D.reduce(s, { type: "SNAPSHOT_DONE", seq: 1, now: NOW, streamUp: true });
    s = D.reduce(s, { type: "REVIEW_OPEN", key: D.selectPendingItems(s)[0].key, now: NOW });
    const { view } = makeView();
    const { actions } = fakeActions();
    const tree = view.render(fakeView(), modelFor(s, { writable: true }), actions, { width: 376, height: 320 });
    const text = allText(tree);
    assert.match(text, /<script>alert\(1\)<\/script>/);
    assert.ok(!text.includes("\u202E"));
    assert.ok(text.includes("\\u202E"));
    assert.ok(text.includes("\\u0007"));
    assert.ok(!allNodes(tree).some((n) => n.type === "html" || n.type === "markdown"));
});

test("review next control cycles manually and success completion shows green outlined check", () => {
    let s = D.createInitialState(NOW);
    s = D.reduce(s, { type: "SNAPSHOT_BEGIN", generation: 1, seq: 1, now: NOW });
    s = D.reduce(s, { type: "SNAPSHOT_APPLY", seq: 1, now: NOW, sessions: [rawSession("s1", "C:\\A"), rawSession("s2", "C:\\B")], permissions: [perm("r1", "s1", "C:\\A"), perm("r2", "s2", "C:\\B")], forms: [], openKeys: [], degraded: [] });
    s = D.reduce(s, { type: "SNAPSHOT_DONE", seq: 1, now: NOW, streamUp: true });
    const items = D.selectPendingItems(s);
    s = D.reduce(s, { type: "REVIEW_OPEN", key: items[0].key, now: NOW });
    const { view } = makeView();
    const { actions } = fakeActions();
    let tree = view.render(fakeView(), modelFor(s, { writable: true }), actions, { width: 376, height: 320 });
    const next = findButton(tree, "Next");
    assert.ok(next);
    assert.match(allText(tree), /1 of 2/);
    s = D.reduce(s, { type: "REVIEW_NEXT", now: NOW + 1 });
    tree = view.render(fakeView(), modelFor(s, { writable: true }), actions, { width: 376, height: 320 });
    assert.match(allText(tree), /2 of 2/);

    let done = D.createInitialState(NOW);
    done = D.reduce(done, { type: "SNAPSHOT_BEGIN", generation: 1, seq: 1, now: NOW });
    done = D.reduce(done, { type: "SNAPSHOT_APPLY", seq: 1, now: NOW, sessions: [rawSession("s1", "C:\\A", { title: "Done", outcome: "succeeded", busy: NOW - 9000, idle: NOW })], permissions: [], forms: [], openKeys: [], degraded: [] });
    done = D.reduce(done, { type: "SNAPSHOT_DONE", seq: 1, now: NOW, streamUp: true });
    done = D.reduce(done, { type: "OPEN_SESSION", key: D.sessionKey("local", "C:\\A", "s1"), now: NOW });
    tree = view.render(fakeView(), modelFor(done), actions, { width: 376, height: 320 });
    const check = allNodes(tree).find((n) => n.type === "icon" && n.children[0] === "circle-check");
    assert.ok(check);
    assert.equal(check.props.color, "#6CDDB7");
});
