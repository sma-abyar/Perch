import test from "node:test";
import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const D = require("../plugin/domain.js");

const NOW = 1_800_000_000_000;

class FakeSignal {
    constructor() {
        this.version = 0;
        this.entries = [];
        this.fired = [];
    }
    Connect(cb) {
        const entry = { cb, connected: true };
        this.entries.push(entry);
        return {
            Connected: true,
            Disconnect: () => {
                entry.connected = false;
            },
        };
    }
    Once(cb) {
        const conn = this.Connect((...args) => {
            conn.Disconnect();
            cb(...args);
        });
        return conn;
    }
    Fire(...args) {
        this.version += 1;
        this.fired.push(args);
        for (const entry of this.entries.slice()) {
            if (entry.connected) entry.cb(...args);
        }
    }
    Version() {
        return this.version;
    }
}

class FakeTask {
    constructor(now = NOW) {
        this.now = now;
        this.nextId = 1;
        this.timers = [];
        this.inflight = 0;
        this.spawned = [];
    }
    delay(seconds, cb, ...args) {
        const timer = { id: this.nextId++, at: this.now + Math.round(seconds * 1000), cb, args, cancelled: false };
        this.timers.push(timer);
        return {
            cancel: () => {
                timer.cancelled = true;
            },
        };
    }
    cancel(handle) {
        if (handle && typeof handle.cancel === "function") handle.cancel();
    }
    spawn(cb, ...args) {
        let result;
        try {
            result = cb(...args);
        } catch (error) {
            result = Promise.resolve();
        }
        if (result && typeof result.then === "function") {
            this.inflight += 1;
            const tracked = Promise.resolve(result)
                .catch(() => undefined)
                .then(() => {
                    this.inflight -= 1;
                });
            this.spawned.push(tracked);
        }
        return { cancel() {} };
    }
    async flush() {
        for (let i = 0; i < 30; i += 1) {
            await new Promise((resolve) => setImmediate(resolve));
            if (this.inflight === 0 && this.spawned.every((p) => p)) {
                if (i >= 3) break;
            }
        }
        if (this.spawned.length) {
            const list = this.spawned.splice(0);
            await Promise.allSettled(list);
            for (let i = 0; i < 5; i += 1) await Promise.resolve();
        }
    }
    async advance(ms) {
        this.now += ms;
        await this.flush();
        for (let guard = 0; guard < 500; guard += 1) {
            const due = this.timers
                .filter((t) => !t.cancelled && t.at <= this.now)
                .sort((a, b) => a.at - b.at);
            if (due.length === 0) break;
            const t = due[0];
            t.cancelled = true;
            t.ran = true;
            this.timers = this.timers.filter((x) => x !== t);
            try {
                t.cb(...t.args);
            } catch (error) {
                // propagate as test failure via next flush? record
                this.errors = (this.errors || []).concat(error);
            }
            await this.flush();
        }
    }
    activeTimers() {
        return this.timers.filter((t) => !t.cancelled && !t.ran);
    }
}

function isObj(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
}

function fakeUi() {
    const ui = { hex: (color) => color };
    for (const name of ["box", "row", "col", "frame", "spacer", "divider", "text", "icon", "loader", "button", "iconButton", "field", "switch", "pill", "badge", "metric", "settingsRow", "settingsList"]) {
        ui[name] = (...args) => {
            let props = {};
            let children = [];
            if (name === "icon" || name === "text" || name === "shimmer") {
                children = [args[0]];
                if (isObj(args[1]) && isObj(args[2])) props = { ...args[1], ...args[2] };
                else if (isObj(args[1])) props = { ...args[1] };
            } else if (isObj(args[0])) {
                if (isObj(args[1]) && !args[1].type) {
                    props = { ...args[0], ...args[1] };
                    if (Array.isArray(args[2])) children = args[2];
                } else {
                    props = { ...args[0] };
                    if (Array.isArray(args[1])) children = args[1];
                    else if (args[1] && args[1].type) children = [args[1]];
                }
            }
            return { type: name, style: {}, props, children: children.filter((c) => c !== undefined && c !== null) };
        };
    }
    return ui;
}

function fakeView() {
    return {
        dark: true,
        reducedMotion: false,
        Memo(key, version, build) {
            return build();
        },
        Handler(fn) {
            return fn;
        },
    };
}

function allNodes(node, out = []) {
    if (!node || typeof node !== "object") return out;
    out.push(node);
    if (Array.isArray(node.children)) for (const c of node.children) allNodes(c, out);
    return out;
}

function allText(node) {
    return allNodes(node)
        .map((n) => {
            if (n.type === "text" && typeof n.children?.[0] === "string") return n.children[0];
            if (typeof n.props?.text === "string") return n.props.text;
            return "";
        })
        .filter(Boolean)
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

function makeBackend(initial = {}) {
    const backend = {
        sessions: initial.sessions || [],
        details: new Map(),
        permissions: new Map(Object.entries(initial.permissions || {})),
        forms: new Map(Object.entries(initial.forms || {})),
        pages: initial.pages || null,
        calls: [],
        replies: [],
        replyStatus: initial.replyStatus || 204,
        replyThrow: false,
        replyRemoves: initial.replyRemoves !== false,
        replyError: initial.replyError || null,
        onReply: initial.onReply || null,
        malformedSessionList: initial.malformedSessionList === true,
        unauthorized: initial.unauthorized === true,
        unavailable: initial.unavailable === true,
        getSessionFailures: initial.getSessionFailures || new Set(),
    };
    for (const s of backend.sessions) backend.details.set(s.id, s);
    for (const dir of backend.permissions.keys()) {
        for (const p of backend.permissions.get(dir)) if (!p.location) p.location = { directory: dir };
    }
    for (const dir of backend.forms.keys()) {
        for (const f of backend.forms.get(dir)) if (!f.location) f.location = { directory: dir };
    }
    backend.handler = async (method, path, body, options) => {
        backend.calls.push({ method, path, body, options });
        if (backend.unavailable) return { ok: false, status: 0, error: "no local server" };
        if (backend.unauthorized) return { ok: false, status: 401, text: "" };
        if (method === "GET" && path.startsWith("/api/session?")) {
            if (backend.malformedSessionList) return { ok: true, status: 200, json: { data: "nope" } };
            const url = new URL("http://x" + path);
            const cursor = url.searchParams.get("cursor");
            const search = (url.searchParams.get("search") || "").toLowerCase();
            let list = backend.sessions.filter((s) => !search || (s.title || "").toLowerCase().includes(search) || s.location.directory.toLowerCase().includes(search));
            if (backend.pages) {
                const size = backend.pages.size || 2;
                const start = cursor ? Number(cursor) : 0;
                const page = list.slice(start, start + size);
                const next = start + size < list.length ? String(start + size) : null;
                return { ok: true, status: 200, json: { data: page, cursor: { previous: null, next } } };
            }
            return { ok: true, status: 200, json: { data: list, cursor: { previous: null, next: null } } };
        }
        const detailMatch = method === "GET" && /^\/api\/session\/([^/]+)$/.exec(path);
        if (detailMatch) {
            const id = decodeURIComponent(detailMatch[1]);
            if (backend.getSessionFailures.has(id)) return { ok: false, status: 404, text: "" };
            const rec = backend.details.get(id);
            if (!rec) return { ok: false, status: 404, text: "" };
            return { ok: true, status: 200, json: { data: rec } };
        }
        if (method === "GET" && path === "/api/permission/request") {
            const dir = options.directory;
            return { ok: true, status: 200, json: { location: { directory: dir }, data: backend.permissions.get(dir) || [] } };
        }
        if (method === "GET" && path === "/api/form") {
            const dir = options.directory;
            return { ok: true, status: 200, json: { location: { directory: dir }, data: backend.forms.get(dir) || [] } };
        }
        const permMatch = method === "GET" && /^\/api\/session\/([^/]+)\/permission\/([^/]+)$/.exec(path);
        if (permMatch) {
            const sid = decodeURIComponent(permMatch[1]);
            const rid = decodeURIComponent(permMatch[2]);
            const dir = options.directory;
            const list = backend.permissions.get(dir) || [];
            const found = list.find((p) => p.sessionID === sid && p.id === rid);
            if (!found) return { ok: false, status: 404, text: "" };
            return { ok: true, status: 200, json: { data: found } };
        }
        const replyMatch = method === "POST" && /^\/api\/session\/([^/]+)\/permission\/([^/]+)\/reply$/.exec(path);
        if (replyMatch) {
            const sid = decodeURIComponent(replyMatch[1]);
            const rid = decodeURIComponent(replyMatch[2]);
            const dir = options.directory;
            backend.replies.push({ sid, rid, dir, body, options });
            if (backend.onReply) {
                const custom = await backend.onReply({ sid, rid, dir, body, options, backend });
                if (custom) return custom;
            }
            if (backend.replyThrow) throw new Error("server-write capability is required");
            if (backend.replyRemoves) {
                const list = backend.permissions.get(dir) || [];
                backend.permissions.set(dir, list.filter((p) => !(p.sessionID === sid && p.id === rid)));
            }
            if (backend.replyError) return { ok: false, status: 0, error: backend.replyError };
            if (backend.replyStatus === 204) return { ok: true, status: 204, text: "" };
            return { ok: false, status: backend.replyStatus, text: "" };
        }
        return { ok: false, status: 404, text: "" };
    };
    return backend;
}

function makeRawSession(id, directory, extra = {}) {
    return {
        id,
        projectID: "proj_" + id,
        agent: "build",
        model: { providerID: "p", id: "model-x" },
        title: extra.title || id,
        outcome: extra.outcome,
        location: { directory },
        time: { created: NOW - 1000, updated: extra.updated || NOW, busy: extra.busy, idle: extra.idle, archived: extra.archived },
        ...extra,
    };
}

function makeRawPermission(id, sid, directory, extra = {}) {
    return { id, sessionID: sid, action: "shell", resources: ["npm test"], location: { directory }, ...extra };
}

function createHost(backend, opts = {}) {
    const task = new FakeTask(opts.now || NOW);
    const ui = fakeUi();
    const stores = new Map();
    function storeValue(name, fallback) {
        if (!stores.has(name)) {
            let value = opts.initialStores && Object.prototype.hasOwnProperty.call(opts.initialStores, name) ? opts.initialStores[name] : fallback;
            const changed = new FakeSignal();
            stores.set(name, {
                Get: () => value,
                Set: (next) => {
                    if (JSON.stringify(next) === JSON.stringify(value)) return;
                    value = next;
                    changed.Fire();
                },
                Version: () => changed.Version(),
                Changed: changed,
            });
        }
        return stores.get(name);
    }
    const windows = [];
    const commands = [];
    const settingsPages = [];
    const settingsRows = [];
    const openWindows = new Set();
    const windowCalls = [];
    let focusedWindow = null;
    const windowsChanged = new FakeSignal();
    const serverSignals = new Map();
    const eventSubscriptions = [];
    const connected = new FakeSignal();
    const serversChanged = new FakeSignal();
    const sessionsChanged = new FakeSignal();
    const visibilityChanged = new FakeSignal();
    const localSessions = opts.localSessions || [];
    const server = {
        canWrite: opts.canWrite === undefined ? true : opts.canWrite,
        isLive: opts.isLive === undefined ? true : opts.isLive,
        RequestAsync: (method, path, body, options) => backend.handler(method, path, body, options),
        OnEvent(prefix, options) {
            eventSubscriptions.push({ prefix, options });
            if (!serverSignals.has(prefix)) serverSignals.set(prefix, new FakeSignal());
            return serverSignals.get(prefix);
        },
        CanWrite() {
            return this.canWrite;
        },
        IsLive() {
            return this.isLive;
        },
        EncodeUri: (text) => encodeURIComponent(text),
        Connected: connected,
    };
    const servers = {
        List: () => (opts.serversList ? opts.serversList() : [{ key: "local", name: "This computer", isLocal: true, state: "ready" }]),
        Health: () => (opts.health ? opts.health() : { healthy: true }),
        Changed: serversChanged,
    };
    const sessions = {
        List: (o) => (opts.sessionList ? opts.sessionList(o) : localSessions),
        Open: () => (opts.sessionOpen ? opts.sessionOpen() : []),
        Get: (id, serverKey) => {
            if (serverKey && serverKey !== "local") return null;
            return localSessions.find((s) => s.id === id) || null;
        },
        Changed: sessionsChanged,
    };
    const store = {
        Value: (name, fallback) => storeValue(name, fallback),
        Memory: (name, fallback) => storeValue("mem:" + name, fallback),
        SessionValue: (name, fallback) => storeValue("session:" + name, fallback),
    };
    const notifications = {
        calls: [],
        Notify(spec) {
            this.calls.push(spec);
        },
    };
    const tabs = {
        calls: [],
        nextResult: "tab-1",
        Open(spec) {
            this.calls.push(spec);
            return this.nextResult;
        },
    };
    const app = {
        announcements: [],
        badges: [],
        Announce(message, politeness) {
            this.announcements.push({ message, politeness });
        },
        SetBadge(count) {
            this.badges.push(count);
        },
        HostWindowCount: () => 1,
        VisibilityChanged: visibilityChanged,
    };
    const system = {
        copies: [],
        Now: () => task.now,
        CopyText(text) {
            this.copies.push(text);
        },
        RandomId: (() => {
            let n = 0;
            return () => "token-" + ++n;
        })(),
    };
    const toast = {
        infos: [],
        errors: [],
        Info(title, description) {
            this.infos.push({ title, description });
        },
        Error(title, description) {
            this.errors.push({ title, description });
        },
    };
    const win = {
        calls: windowCalls,
        IsOpen: (id) => openWindows.has(id),
        Open: (id, options) => {
            windowCalls.push({ op: "open", id, options });
            openWindows.add(id);
            focusedWindow = id;
            windowsChanged.Fire(id);
        },
        Close: (id) => {
            windowCalls.push({ op: "close", id });
            openWindows.delete(id);
            if (focusedWindow === id) focusedWindow = null;
            windowsChanged.Fire(id);
        },
        List: () => windows.map((w) => ({ id: w.id, title: w.title, open: openWindows.has(w.id), focused: openWindows.has(w.id) && focusedWindow === w.id })),
        Changed: windowsChanged,
        setFocused: (id) => {
            focusedWindow = id;
            windowsChanged.Fire(id);
        },
    };
    const services = { Server: server, Servers: servers, Sessions: sessions, Store: store, Notifications: notifications, Tabs: tabs, App: app, System: system, Toast: toast, Windows: win };
    const disposing = new FakeSignal();
    const ctx = {
        id: "perch",
        half: "window",
        contract: "1.21",
        options: {},
        services,
        GetService(name) {
            return services[name];
        },
        CreateSignal: () => new FakeSignal(),
        CreateEditor: (initial = "") => {
            const changed = new FakeSignal();
            const submitted = new FakeSignal();
            let text = initial;
            return {
                Text: () => text,
                SetText: (next) => {
                    text = next;
                    changed.Fire(text);
                },
                Version: () => changed.Version(),
                Changed: changed,
                Submitted: submitted,
                Focus() {},
                Blur() {},
                Focused: () => false,
            };
        },
        BindHotState() {},
        AddWindow(spec) {
            windows.push(spec);
            return { Withdraw() {}, Refresh() {} };
        },
        AddCommand(spec) {
            commands.push(spec);
            return { Withdraw() {}, Refresh() {} };
        },
        AddSetting(spec) {
            settingsRows.push(spec);
            return { Withdraw() {}, Refresh() {} };
        },
        AddSettingsPage(spec) {
            settingsPages.push(spec);
            return { Withdraw() {}, Refresh() {} };
        },
        Disposing: disposing,
        FocusChanged: new FakeSignal(),
    };
    function emit(type, data, serverId = "local") {
        for (const entry of eventSubscriptions) {
            if (type.startsWith(entry.prefix)) {
                const sig = serverSignals.get(entry.prefix);
                if (sig) sig.Fire({ type, serverId, data: { ...data, eventLocation: data.eventLocation !== undefined ? data.eventLocation : undefined } });
            }
        }
    }
    function render(id = "perch") {
        const spec = windows.find((w) => w.id === id) || windows[0];
        const size = windowCalls.filter(c => c.op === "open" && c.id === spec.id).at(-1)?.options || spec;
        return spec.render({ ...fakeView(), reducedMotion: Boolean(opts.reducedMotion) }, { id: spec.id, title: spec.title, focused: true, width: size.width, height: size.height });
    }
    function load() {
        const origLoad = Module._load;
        const prevTask = globalThis.task;
        globalThis.task = task;
        Module._load = function (request, parent, isMain) {
            if (request === "@opencode/plugin") return { defineWindow: (setup) => ({ setup }) };
            if (request === "@opencode/ui") return ui;
            return origLoad.apply(this, arguments);
        };
        try {
            const resolved = require.resolve("../plugin/init.js");
            delete require.cache[resolved];
            const mod = require("../plugin/init.js");
            mod.setup(ctx);
            return mod;
        } finally {
            Module._load = origLoad;
            globalThis.task = prevTask;
        }
    }
    return {
        task,
        ui,
        backend,
        ctx,
        services,
        windows,
        commands,
        settingsPages,
        settingsRows,
        openWindows,
        windowCalls,
        eventSubscriptions,
        serverSignals,
        signals: { connected, serversChanged, sessionsChanged, visibilityChanged, disposing },
        notifications,
        tabs,
        app,
        system,
        toast,
        server,
        servers,
        stores,
        storeValue,
        emit,
        render,
        load,
        command(id) {
            return commands.find((c) => c.id === id);
        },
        dispose() {
            disposing.Fire("disable");
        },
    };
}

async function boot(host) {
    host.load();
    await host.task.flush();
    assert.equal(host.windowCalls.length, 0, "startup leaves the desktop clear");
    host.command("toggle").run();
}

test("registers windows, commands, settings and bootstraps local sessions without demo", async () => {
    const backend = makeBackend({
        sessions: [
            makeRawSession("run1", "C:\\Billing", { title: "Billing", busy: NOW - 9000 }),
            makeRawSession("run2", "C:\\Search", { title: "Search", busy: NOW - 81000 }),
            makeRawSession("fail", "C:\\Importer", { title: "Importer", outcome: "failed", busy: NOW - 24000, idle: NOW - 12000 }),
            makeRawSession("idle", "C:\\Docs", { title: "Docs" }),
        ],
        permissions: { "C:\\Tax": [makeRawPermission("req1", "pend", "C:\\Tax")] },
    });
    backend.sessions.push(makeRawSession("pend", "C:\\Tax", { title: "Tax" }));
    const host = createHost(backend, { localSessions: [{ id: "idle", directory: "C:\\Docs", serverId: "local" }] });
    await boot(host);
    assert.deepEqual(host.windows.map((w) => w.id), ["perch"]);
    const primary = host.windows[0];
    assert.equal(primary.title, "Perch");
    assert.equal(primary.width, 376);
    assert.equal(primary.alwaysOnTop, true);
    assert.equal(primary.frameless, true);
    assert.equal(primary.transparent, true);
    assert.equal(primary.clickThrough, false);
    assert.equal(typeof primary.render, "function");
    assert.equal(host.openWindows.has("perch"), true, "toggle opens the overlay");
    assert.equal("framed" in host.storeValue("preferences", {}).Get(), false, "no framed preference is stored");
    assert.ok(host.command("toggle") && host.command("pin") && host.command("quiet") && host.command("status") && host.command("demo"));
    assert.equal(host.command("movable"), undefined, "framed window command is gone");
    assert.ok(host.settingsPages.some((p) => p.id === "perch-settings"));
    assert.ok(host.eventSubscriptions.every((s) => s.options && s.options.server === "local"));
    assert.ok(backend.calls.every((c) => !c.options || c.options.server === "local"));
    assert.ok(backend.calls.some((c) => c.path === "/api/permission/request" && c.options.directory === "C:\\Tax"));
    assert.ok(backend.calls.some((c) => c.path === "/api/form" && c.options.directory === "C:\\Tax"));
    const tree = host.render();
    const text = allText(tree);
    assert.match(text, /2 running/);
    assert.match(text, /1 needs review/);
    assert.ok(!/SIMULATED/.test(text), "demo never appears automatically");
    assert.equal(host.notifications.calls.length, 0, "initial history silent");
    // toggle command closes the window and reopens it once
    const opensBeforeToggle = host.windowCalls.filter((c) => c.op === "open" && c.id === "perch").length;
    assert.ok(opensBeforeToggle >= 1, "opened by command");
    host.command("toggle").run();
    assert.equal(host.openWindows.has("perch"), false);
    assert.equal(host.windowCalls.filter((c) => c.op === "close" && c.id === "perch").length, 1);
    host.command("toggle").run();
    assert.equal(host.openWindows.has("perch"), true);
    assert.equal(host.windowCalls.filter((c) => c.op === "open" && c.id === "perch").length, opensBeforeToggle + 1);
    // cleanup cancels timers and ignores further events
    host.dispose();
    assert.equal(host.task.activeTimers().length, 0);
    host.emit("session.idle", { sessionID: "run1", eventLocation: { directory: "C:\\Billing" } });
    await host.task.flush();
});

test("bootstrap subscribes and buffers events, then reconciles dirty keys; paging follows cursor", async () => {
    const backend = makeBackend({
        sessions: [makeRawSession("s1", "C:\\A", { title: "One" })],
        permissions: {},
    });
    let emitDuringLoad = true;
    const originalHandler = backend.handler;
    backend.handler = async (method, path, body, options) => {
        if (emitDuringLoad && method === "GET" && path.startsWith("/api/session?")) {
            emitDuringLoad = false;
            // event arrives while snapshot is in flight
            queueMicrotask(() => {
                backend.details.set("s1", makeRawSession("s1", "C:\\A", { title: "One", busy: NOW - 1000 }));
                host.emit("session.status", { sessionID: "s1", status: { type: "busy" }, eventLocation: { directory: "C:\\A" } });
            });
        }
        return originalHandler(method, path, body, options);
    };
    const host = createHost(backend);
    await boot(host);
    const text = allText(host.render());
    assert.match(text, /1 running/);
    assert.ok(backend.calls.some((c) => c.path === "/api/session/s1" && c.options.directory === "C:\\A"), "dirty session reconciled after snapshot");

    // pagination with >50 sessions
    const big = [];
    for (let i = 0; i < 55; i += 1) big.push(makeRawSession("p" + i, "C:\\P" + i, { title: "T" + i, outcome: "succeeded", idle: NOW - i }));
    const hashed = createRequire(import.meta.url)("../plugin/domain.js");
    const pinned = { server: "local", directory: "C:\\P54", sessionId: "p54" };
    const backend2 = makeBackend({ sessions: big, pages: { size: 20 }, permissions: {} });
    const host2 = createHost(backend2);
    host2.storeValue("pinned", []).Set([pinned]);
    await boot(host2);
    assert.ok(backend2.calls.filter((c) => c.path.startsWith("/api/session?")).length >= 3, "followed cursor pages");
    assert.ok(backend2.calls.some((c) => c.path === "/api/session/p54"), "pinned detail refreshed");
});

test("review double click writes once, leaves other request, conflict writes once, always local target", async () => {
    const backend = makeBackend({
        sessions: [makeRawSession("s1", "C:\\Billing", { title: "Tax rounding" })],
        permissions: { "C:\\Billing": [makeRawPermission("r1", "s1", "C:\\Billing"), makeRawPermission("r2", "s1", "C:\\Billing", { resources: ["rm -rf /tmp/x"] })] },
    });
    const host = createHost(backend);
    await boot(host);
    // open review from header link
    let tree = host.render();
    const link = allNodes(tree).find((n) => n.props && n.props.key === "review-link");
    assert.ok(link);
    link.props.onPress({});
    tree = host.render();
    assert.match(allText(tree), /Permission needed/);
    const allow = findButton(tree, "Allow once");
    assert.ok(allow);
    allow.props.onPress({});
    allow.props.onPress({});
    await host.task.flush();
    assert.equal(backend.replies.length, 1);
    assert.deepEqual(backend.replies[0].body, { decision: "once" });
    assert.deepEqual(backend.replies[0].options, { server: "local", directory: "C:\\Billing", timeout: 5 });
    tree = host.render();
    assert.match(allText(tree), /Allowed once/);
    assert.ok(!findButton(tree, "Allow once"));
    // other request remains reachable
    tree = host.render();
    const back = findButton(tree, "All sessions") || allNodes(tree).find((n) => n.props && n.props.key === "all-sessions");
    if (back && back.props.onPress) back.props.onPress({});
    tree = host.render();
    assert.match(allText(tree), /1 needs review/);
    // resolve elsewhere -> conflict path, zero extra writes
    const t2 = backend.permissions.get("C:\\Billing");
    backend.permissions.set("C:\\Billing", t2.filter((p) => p.id === "r2"));
    // open r2 from header link then simulate already resolved on server
    const link2 = allNodes(tree).find((n) => n.props && n.props.key === "review-link");
    link2.props.onPress({});
    tree = host.render();
    backend.permissions.set("C:\\Billing", []);
    const deny = findButton(tree, "Deny");
    assert.ok(deny);
    deny.props.onPress({});
    await host.task.flush();
    assert.equal(backend.replies.length, 1, "getPermission 404 must not POST reply");
    assert.equal(backend.calls.filter((c) => c.method === "POST").length, 1);
    assert.ok(backend.calls.every((c) => !c.options || c.options.server === "local"));
    assert.match(allText(host.render()), /Resolved elsewhere/);
});

test("reply timeout is never replayed; fresh snapshot removes accepted request", async () => {
    let accepted = false;
    const backend = makeBackend({
        sessions: [makeRawSession("s1", "C:\\A")],
        permissions: { "C:\\A": [makeRawPermission("r1", "s1", "C:\\A")] },
        replyError: "request timed out",
    });
    backend.onReply = async ({ backend }) => {
        if (!accepted) {
            accepted = true;
            // server accepted and removed, but response timed out
            backend.permissions.set("C:\\A", []);
        }
        return { ok: false, status: 0, error: "request timed out" };
    };
    const host = createHost(backend);
    await boot(host);
    let tree = host.render();
    allNodes(tree).find((n) => n.props && n.props.key === "review-link").props.onPress({});
    tree = host.render();
    findButton(tree, "Allow once").props.onPress({});
    await host.task.flush();
    assert.equal(backend.calls.filter((c) => c.method === "POST").length, 1);
    tree = host.render();
    assert.match(allText(tree), /not confirmed|not retried/i);
    assert.ok(!findButton(tree, "Allow once"), "requires fresh review");
    // fresh snapshot through retry removes request
    host.command("status"); // command exists, no effect on state
    const retry = host.command("toggle");
    void retry;
    // trigger resnapshot via visibility wake
    host.signals.visibilityChanged.Fire(true);
    await host.task.flush();
    tree = host.render();
    assert.match(allText(tree), /No recent runs|Resolved elsewhere/);
    assert.equal(backend.calls.filter((c) => c.method === "POST").length, 1, "still one write, no replay");
});

test("monitor-only and stale stream disable writes without sending POST; remote tab switch stays local", async () => {
    const backend = makeBackend({
        sessions: [makeRawSession("s1", "C:\\A")],
        permissions: { "C:\\A": [makeRawPermission("r1", "s1", "C:\\A")] },
    });
    const host = createHost(backend, { canWrite: false });
    await boot(host);
    let tree = host.render();
    allNodes(tree).find((n) => n.props && n.props.key === "review-link").props.onPress({});
    tree = host.render();
    let allow = findButton(tree, "Allow once");
    assert.equal(allow.props.disabled, true);
    assert.match(allText(tree), /read-only|disabled/i);
    assert.equal(typeof allow.props.onPress, "undefined", "disabled control takes no presses");
    assert.equal(backend.replies.length, 0);
    // return to overview and go stale: decisions disabled while offline
    findButton(tree, "Back").props.onPress({});
    host.server.canWrite = true;
    host.openWindows.add("perch");
    host.signals.connected.Fire(false);
    await host.task.flush();
    tree = host.render();
    allNodes(tree).find((n) => n.props && n.props.key === "review-link").props.onPress({});
    tree = host.render();
    assert.match(allText(tree), /Offline|offline/);
    allow = findButton(tree, "Allow once");
    assert.equal(allow.props.disabled, true);
    assert.equal(typeof allow.props.onPress, "undefined");
    await host.task.flush();
    assert.equal(backend.replies.length, 0);
    // back to overview, reconnect -> resnapshot enables a fresh review
    findButton(tree, "Back").props.onPress({});
    host.signals.connected.Fire(true);
    await host.task.flush();
    tree = host.render();
    allNodes(tree).find((n) => n.props && n.props.key === "review-link").props.onPress({});
    tree = host.render();
    allow = findButton(tree, "Allow once");
    assert.ok(allow);
    assert.equal(allow.props.disabled, false);
    // active server switch doesn't change explicit local target; all calls local
    assert.ok(backend.calls.every((c) => !c.options || c.options.server === "local"));
    // capability throw path sends once and reports unavailable
    host.server.canWrite = true;
    backend.replyThrow = true;
    allow.props.onPress({});
    await host.task.flush();
    assert.equal(backend.calls.filter((c) => c.method === "POST").length, 1);
    assert.match(allText(host.render()), /Couldn't send/i);
});

test("notifications aggregate new pending, quiet keeps badge, reconnect suppresses repeats, terminal success verified from detail", async () => {
    const backend = makeBackend({
        sessions: [makeRawSession("run1", "C:\\A", { title: "Run one", busy: NOW - 5000 })],
        permissions: {},
    });
    const host = createHost(backend);
    await boot(host);
    assert.equal(host.notifications.calls.length, 0);
    // two pending events quickly -> aggregated
    host.emit("permission.asked", { id: "r1", sessionID: "run1", action: "shell", resources: ["a"], eventLocation: { directory: "C:\\A" } });
    host.emit("permission.asked", { id: "r2", sessionID: "run1", action: "edit", resources: ["b"], eventLocation: { directory: "C:\\A" } });
    await host.task.advance(200);
    assert.equal(host.notifications.calls.length, 1);
    assert.match(host.notifications.calls[0].title, /2 requests need review/);
    assert.equal(host.app.badges[host.app.badges.length - 1], 2);
    // reconnect resnapshot includes same pending -> no repeat notification
    backend.permissions.set("C:\\A", [makeRawPermission("r1", "run1", "C:\\A"), makeRawPermission("r2", "run1", "C:\\A")]);
    host.signals.connected.Fire(false);
    await host.task.flush();
    host.signals.connected.Fire(true);
    await host.task.flush();
    await host.task.advance(200);
    assert.equal(host.notifications.calls.length, 1);
    // quiet new pending suppressed but badge updates
    host.command("quiet").run();
    host.emit("permission.asked", { id: "r3", sessionID: "run1", action: "shell", resources: ["c"], eventLocation: { directory: "C:\\A" } });
    await host.task.advance(200);
    assert.equal(host.notifications.calls.length, 1);
    assert.equal(host.app.badges[host.app.badges.length - 1], 3);
    // terminal success only after idle + fresh detail outcome succeeded
    host.command("quiet").run();
    host.emit("session.idle", { sessionID: "run1", eventLocation: { directory: "C:\\A" } });
    await host.task.flush();
    assert.equal(host.notifications.calls.filter((n) => /succeeded/i.test(n.title)).length, 0, "idle alone not success");
    backend.details.set("run1", makeRawSession("run1", "C:\\A", { title: "Run one", outcome: "succeeded", busy: NOW - 5000, idle: NOW + 100 }));
    // another idle/status event triggers refresh? use visibility resnapshot or Sessions.Changed
    host.signals.sessionsChanged.Fire({ id: "run1", serverId: "local", directory: "C:\\A", title: "Run one" });
    await host.task.advance(300);
    assert.equal(host.notifications.calls.filter((n) => /succeeded/i.test(n.title)).length, 1);
});

test("child pending groups under parent, reply targets exact child owner, same-title projects stay distinct", async () => {
    const backend = makeBackend({
        sessions: [
            makeRawSession("parent", "C:\\ProjectA", { title: "Same title", busy: NOW - 4000 }),
            makeRawSession("child", "C:\\ProjectA", { title: "Child agent", parentID: "parent", busy: NOW - 3000 }),
            makeRawSession("other", "C:\\ProjectB", { title: "Same title", busy: NOW - 2000 }),
        ],
        permissions: { "C:\\ProjectA": [makeRawPermission("req-like", "child", "C:\\ProjectA")] },
    });
    const host = createHost(backend);
    await boot(host);
    const tree = host.render();
    const text = allText(tree);
    assert.match(text, /2 running|1 needs review/);
    const rows = allNodes(tree).filter((n) => n.type === "row" && n.props && n.props.role === "button" && /Same title/.test(String(n.props.label || "")));
    assert.equal(rows.length, 2, "one row per project, child grouped under parent");
    assert.ok(rows.some((r) => /Child: Child agent/.test(String(r.props.label))));
    // open pending review via header link
    allNodes(tree).find((n) => n.props && n.props.key === "review-link").props.onPress({});
    const reviewTree = host.render();
    assert.match(allText(reviewTree), /Child owner: Child agent/);
    findButton(reviewTree, "Allow once").props.onPress({});
    await host.task.flush();
    assert.equal(backend.replies.length, 1);
    assert.equal(backend.replies[0].sid, "child");
    assert.equal(backend.replies[0].rid, "req-like");
    assert.equal(backend.replies[0].dir, "C:\\ProjectA");
});

test("unavailable, unauthorized, malformed and empty states recover via Retry and stay distinct", async () => {
    const backend = makeBackend({ sessions: [makeRawSession("s1", "C:\\A")], permissions: {}, unavailable: true });
    const host = createHost(backend);
    await boot(host);
    let tree = host.render();
    let text = allText(tree);
    assert.match(text, /OpenCode service unavailable/);
    assert.match(text, /Retry/);
    // 401
    backend.unavailable = false;
    backend.unauthorized = true;
    findButton(tree, "Retry").props.onPress({});
    await host.task.flush();
    tree = host.render();
    text = allText(tree);
    assert.match(text, /needs authorization/);
    // malformed
    backend.unauthorized = false;
    backend.malformedSessionList = true;
    findButton(tree, "Retry").props.onPress({});
    await host.task.flush();
    tree = host.render();
    text = allText(tree);
    assert.match(text, /Unexpected response/);
    // empty account
    backend.malformedSessionList = false;
    backend.sessions = [];
    backend.details.clear();
    findButton(tree, "Retry").props.onPress({});
    await host.task.flush();
    tree = host.render();
    text = allText(tree);
    assert.match(text, /No recent runs/);
    assert.match(text, /Choose sessions/);
    assert.ok(!/SIMULATED/.test(text));
});

test("form created notifies safely, never submits answers, and falls back to Copy session ID", async () => {
    const backend = makeBackend({ sessions: [makeRawSession("s1", "C:\\Project")], permissions: {}, forms: {} });
    const host = createHost(backend);
    host.tabs.nextResult = null;
    await boot(host);
    host.emit("form.created", { form: { id: "f1", sessionID: "s1", title: "Choose <b>option</b>", fields: [{ key: "a", label: "First question" }] }, eventLocation: { directory: "C:\\Project" } });
    await host.task.advance(200);
    assert.equal(host.notifications.calls.length, 1);
    assert.match(host.notifications.calls[0].title, /Review needed/);
    let tree = host.render();
    assert.match(allText(tree), /1 needs review/);
    allNodes(tree).find((n) => n.props && n.props.key === "review-link").props.onPress({});
    tree = host.render();
    const text = allText(tree);
    assert.match(text, /Answer needed/);
    assert.match(text, /Choose <b>option<\/b>/);
    assert.ok(!findButton(tree, "Allow once") && !findButton(tree, "Deny"));
    findButton(tree, "Answer in OpenCode").props.onPress({});
    await host.task.flush();
    tree = host.render();
    assert.match(allText(tree), /Copied session ID|Copy the session ID|couldn't open/i);
    assert.match(allText(host.render()), /couldn't open|Copy the session ID/i);
    findButton(tree, "Copy session ID").props.onPress({});
    assert.deepEqual(host.system.copies, ["s1"]);
    assert.equal(backend.calls.filter((c) => c.method === "POST").length, 0);
    host.emit("form.cancelled", { id: "f1", sessionID: "s1", eventLocation: { directory: "C:\\Project" } });
    await host.task.flush();
    assert.match(allText(host.render()), /Resolved elsewhere/);
    assert.equal(backend.calls.filter((c) => c.method === "POST").length, 0);
});

test("store Changed has no payload: settings stay, compact toggles render and persist", async () => {
    const backend = makeBackend({ sessions: [makeRawSession("run1", "C:\\A", { title: "One", busy: NOW - 1000 })], permissions: {} });
    const host = createHost(backend);
    await boot(host);
    await host.task.advance(150);
    let tree = host.render();
    const compactBtn = findButton(tree, "Compact overview");
    assert.ok(compactBtn);
    compactBtn.props.onPress({});
    await host.task.flush();
    assert.equal(host.storeValue("preferences", {}).Get().compact, true);
    tree = host.render();
    assert.ok(findButton(tree, "Expand overview"));
    assert.equal(host.openWindows.has("perch"), true);
    assert.equal(host.windowCalls[host.windowCalls.length - 1].options.height, 36);
    // expand back
    findButton(tree, "Expand overview").props.onPress({});
    await host.task.flush();
    tree = host.render();
    assert.match(allText(tree), /1 running/);
    assert.equal(host.storeValue("preferences", {}).Get().compact, false);
    assert.equal(host.windowCalls[host.windowCalls.length - 1].options.height, 92);
});

test("only the frameless window is registered and old framed preferences are ignored", async () => {
    const backend = makeBackend({ sessions: [makeRawSession("run1", "C:\\A", { title: "One", busy: NOW - 1000 })], permissions: {} });
    const host = createHost(backend, { initialStores: { preferences: { quiet: true, compact: true, framed: true, windowRevision: 2 } } });
    await boot(host);
    assert.deepEqual(host.windows.map((w) => w.id), ["perch"]);
    assert.equal(host.windows[0].frameless, true);
    assert.equal(host.windows[0].transparent, true);
    assert.equal(host.command("movable"), undefined);
    const prefs = D.normalizePreferences(host.storeValue("preferences", {}).Get());
    assert.deepEqual(prefs, { quiet: true, compact: true }, "legacy framed flag is dropped, quiet/compact kept");
});

test("window height fits visible content and grows for detail only while focused", async () => {
    const sessions = [];
    for (let i = 0; i < 7; i += 1) sessions.push(makeRawSession("s" + i, "C:\\P" + i, { title: "Run " + i, busy: NOW - 1000 }));
    const backend = makeBackend({ sessions, permissions: {} });
    const host = createHost(backend);
    await boot(host);
    await host.task.advance(150);
    // 7 rows fit in 320 logical points.
    assert.equal(host.openWindows.has("perch"), true);
    assert.equal(host.windowCalls[host.windowCalls.length - 1].options.height, 320);
    // one visible row after dropping the rest via a new snapshot
    const single = makeBackend({ sessions: [makeRawSession("only", "C:\\One", { title: "Only", busy: NOW - 1000 })], permissions: {} });
    const host2 = createHost(single);
    await boot(host2);
    await host2.task.advance(150);
    assert.equal(host2.windowCalls[host2.windowCalls.length - 1].options.height, 92);
    // Open detail via row press: height becomes 320 while focused
    const tree = host2.render();
    const row = allNodes(tree).find((n) => n.props && n.props.role === "button" && /Only/.test(String(n.props.label || "")));
    assert.ok(row, "single row rendered");
    row.props.onPress({});
    await host2.task.flush();
    assert.equal(host2.windowCalls[host2.windowCalls.length - 1].options.height, 320);
    // Back returns to content height
    findButton(host2.render(), "Back to overview").props.onPress({});
    await host2.task.flush();
    assert.equal(host2.windowCalls[host2.windowCalls.length - 1].options.height, 92);
    // Unfocused window does not get resized/focused on state changes
    host2.services.Windows.setFocused(null);
    const callsBefore = host2.windowCalls.length;
    host2.signals.connected.Fire(false);
    await host2.task.flush();
    assert.equal(host2.windowCalls.filter((c) => c.op === "open").length, host2.windowCalls.slice(0, callsBefore).filter((c) => c.op === "open").length);
});

test("opening a row changes the native transition key only once", async () => {
    const backend = makeBackend({ sessions: [makeRawSession("only", "C:\\One", { title: "Only", busy: NOW - 1000 })], permissions: {} });
    const host = createHost(backend);
    await boot(host);
    await host.task.advance(300);
    assert.equal(host.openWindows.has("perch"), true);
    const findContent = (tree) => allNodes(tree).find((n) => n.type === "col" && String(n.props.key).startsWith("perch-content-"));
    const steady = findContent(host.render());
    const row = allNodes(host.render()).find((n) => n.props && n.props.role === "button" && /Only/.test(String(n.props.label || "")));
    row.props.onPress({});
    const first = findContent(host.render());
    assert.notEqual(first.props.key, steady.props.key);
    assert.equal(first.props.enter, "fade");
    await host.task.advance(300);
    assert.equal(findContent(host.render()).props.key, first.props.key);
});

test("picker pages, guards repeated cursor, search and pin limit five", async () => {
    const sessions = [];
    for (let i = 0; i < 6; i += 1) sessions.push(makeRawSession("s" + i, "C:\\P" + i, { title: "Same " + i, outcome: "succeeded", idle: NOW - i }));
    const backend = makeBackend({ sessions, pages: { size: 2 }, permissions: {} });
    const host = createHost(backend);
    await boot(host);
    host.command("pin").run();
    // pin command opens window and picker; wait page load
    await host.task.flush();
    let tree = host.render("perch");
    assert.match(allText(tree), /Pin sessions/);
    assert.match(allText(tree), /0\/5 pinned/);
    // pin five sessions via picker buttons
    for (let i = 0; i < 5; i += 1) {
        tree = host.render("perch");
        const pins = actionNodes(tree, "Pin");
        if (!pins.length) {
            const loadMore = findButton(tree, "Load more");
            assert.ok(loadMore);
            loadMore.props.onPress({});
            await host.task.flush();
            tree = host.render("perch");
        }
        const pin = actionNodes(host.render("perch"), "Pin").find((b) => !b.props.disabled);
        assert.ok(pin, "pin button available for " + i);
        pin.props.onPress({});
        await host.task.flush();
    }
    tree = host.render("perch");
    assert.match(allText(tree), /5\/5 pinned/);
    const disabledPins = actionNodes(tree, "Pin");
    assert.ok(disabledPins.length === 0 || disabledPins.every((b) => b.props.disabled === true));
    const stored = host.storeValue("pinned", []).Get();
    assert.equal(stored.length, 5);
});

test("demo is explicit, isolated from host writes and clearly labelled; settings and status command work", async () => {
    const backend = makeBackend({ sessions: [makeRawSession("s1", "C:\\A")], permissions: {} });
    const host = createHost(backend);
    await boot(host);
    const beforeCalls = backend.calls.length;
    host.command("demo").run();
    await host.task.flush();
    const tree = host.render();
    const text = allText(tree);
    assert.match(text, /SIMULATED/);
    assert.match(text, /2 running/);
    assert.match(text, /1 needs review/);
    assert.equal(backend.calls.length, beforeCalls, "demo makes no host requests");
    // simulated review decision locally, no POST
    allNodes(tree).find((n) => n.props && n.props.key === "review-link").props.onPress({});
    const simTree = host.render();
    assert.match(allText(simTree), /SIMULATED/);
    const allow = findButton(simTree, "Allow once");
    assert.ok(allow);
    allow.props.onPress({});
    await host.task.flush();
    assert.equal(backend.replies.length, 0);
    // exit demo resumes live with no demo data
    host.command("demo").run();
    await host.task.flush();
    const after = host.render();
    assert.ok(!/SIMULATED/.test(allText(after)));
    host.command("status").run();
    assert.ok(host.toast.infos.length >= 1);
    const page = host.settingsPages[0];
    const settingsTree = page.render(fakeView());
    assert.ok(allNodes(settingsTree).some((n) => n.type === "switch"));
});

test("stream disconnect switches to polling mode every 3s; reconnect resnapshot; wake resnapshot", async () => {
    const backend = makeBackend({
        sessions: [makeRawSession("s1", "C:\\A", { title: "One", busy: NOW - 1000 })],
        permissions: {},
    });
    const host = createHost(backend);
    await boot(host);
    host.signals.connected.Fire(false);
    await host.task.flush();
    const countAfterDown = backend.calls.length;
    await host.task.advance(1000);
    await host.task.advance(1000);
    await host.task.advance(1100);
    assert.ok(backend.calls.length > countAfterDown, "polling active refresh ran");
    assert.ok(backend.calls.slice(countAfterDown).some((c) => c.path === "/api/session/s1"), "active session refreshed");
    await host.task.advance(30000);
    assert.ok(backend.calls.filter((c) => c.path.startsWith("/api/session?")).length >= 2, "inventory refreshed on reconnect/poll");
    // wake resnapshot disables then re-enables writes
    host.signals.connected.Fire(true);
    await host.task.flush();
    const tree = host.render();
    assert.match(allText(tree), /1 running/);
});

test("frameless grip moves the overlay, snaps on release and remembers position", async () => {
    const host = createHost(makeBackend({ sessions: [makeRawSession("one", "C:\\One", {busy: NOW - 2000})], permissions: {} }));
    await boot(host);
    const grip = allNodes(host.render()).find(n => n.props.key === "grip").props;
    const last = () => host.windowCalls.at(-1).options;
    grip.onDrag({phase:"down"});
    grip.onDrag({phase:"move", dx:81, dy:22});
    await host.task.advance(16);
    assert.deepEqual([last().x, last().y], [81,22]);
    grip.onDrag({phase:"up"});
    await host.task.advance(32);
    assert.ok(last().y > 0 && last().y < 22);
    await host.task.advance(80);
    assert.deepEqual([last().x, last().y], [81,0]);
    assert.equal(host.storeValue("placement", {}).Get().x, 81);
    host.command("toggle").run();
    host.command("toggle").run();
    assert.equal(last().x, 81);
    host.command("reset-position").run();
    assert.equal(last().x, 0);
});

test("drag coalesces local samples and ignores redundant release and recenter events", async () => {
    const host = createHost(makeBackend({ sessions: [], permissions: {} }));
    await boot(host);
    const grip = allNodes(host.render()).find(n => n.props.key === "grip").props;
    const before = host.windowCalls.length;
    grip.onDrag({ phase: "down" });
    for (const dx of [30, 85, 120]) grip.onDrag({ phase: "move", dx, dy: 80 });
    await host.task.advance(16);
    assert.equal(host.windowCalls.length, before + 1);
    const {x,y} = host.windowCalls.at(-1).options;
    assert.deepEqual([x,y], [120,80]);
    grip.onDrag({phase: "move", dx: 0, dy: 0});
    grip.onDrag({phase: "up"});
    await host.task.advance(150);
    assert.equal(host.windowCalls.length, before + 1);
    assert.equal(host.storeValue("placement", {}).Get().x, 120);
});

test("a new drag cancels settling and close cancels queued movement", async () => {
    const host = createHost(makeBackend({ sessions: [], permissions: {} }));
    await boot(host);
    const grip = allNodes(host.render()).find(n => n.props.key === "grip").props;
    grip.onDrag({phase: "down"});
    grip.onDrag({phase: "move", dx: 120, dy: 80});
    grip.onDrag({phase: "up"});
    await host.task.advance(32);
    const before = host.windowCalls.length;
    grip.onDrag({phase: "down"});
    await host.task.advance(120);
    assert.equal(host.windowCalls.length, before);
    grip.onDrag({phase: "move", dx: 30, dy: 40});
    host.command("toggle").run();
    await host.task.advance(120);
    assert.equal(host.openWindows.has("perch"), false);
});

test("compact session button opens full-sized details and back restores the strip", async () => {
    const host = createHost(makeBackend({ sessions: [makeRawSession("one", "C:\\One", {busy: NOW - 2000})], permissions: {} }));
    await boot(host);
    findButton(host.render(), "Compact overview").props.onPress({});
    const last = () => host.windowCalls.at(-1).options;
    assert.equal(last().width, 153);
    const mark = allNodes(host.render()).find(n => String(n.props.key).startsWith("mark-"));
    assert.match(mark.props.help, /One/);
    mark.props.onPress({});
    assert.equal(last().height, 320);
    assert.equal(last().width, 376);
    allNodes(host.render()).find(n => n.props.key === "perch-root").props.onKey({keyName:"Escape"});
    assert.equal(last().height, 36);
    await host.task.advance(250);
    assert.equal(last().height, 36);
    assert.equal(host.render().children[0].props.clip, false);
});

test("expansion reveals a stable card with one native resize and honors reduced motion", async () => {
    for (const reducedMotion of [false, true]) {
        const host = createHost(makeBackend({ sessions: [makeRawSession("one", "C:\\One", {busy: NOW - 2000})], permissions: {} }), { reducedMotion });
        await boot(host);
        findButton(host.render(), "Compact overview").props.onPress({});
        const before = host.windowCalls.length;
        findButton(host.render(), "Expand overview").props.onPress({});
        const mask = () => allNodes(host.render()).find(n => n.props.key === "reveal-mask");
        assert.equal(mask().props.clip, !reducedMotion);
        if (!reducedMotion) {
            assert.equal(mask().props.h, 36);
            await host.task.advance(16);
            await host.task.advance(48);
            assert.ok(mask().props.h < 46, "first frame after a delayed resize should not jump halfway");
            await host.task.advance(32);
            assert.ok(mask().props.h > 36 && mask().props.h < 92);
            assert.equal(mask().children[0].props.w, 376);
        }
        await host.task.advance(240);
        assert.equal(mask().props.clip, false);
        assert.equal(host.windowCalls.length, before + 1);
    }
});

test("docking compresses the free side without resizing the native window", async () => {
    for (const reducedMotion of [false, true]) {
        const host = createHost(makeBackend({ sessions: [], permissions: {} }), { reducedMotion });
        await boot(host);
        const grip = allNodes(host.render()).find(n => n.props.key === "grip").props;
        grip.onDrag({ phase: "down" });
        grip.onDrag({ phase: "move", dx: 100, dy: 20 });
        await host.task.advance(16);
        grip.onDrag({ phase: "up" });
        await host.task.advance(96);
        const last = host.windowCalls.at(-1).options;
        const count = host.windowCalls.length;
        assert.equal(last.y, 0);
        await host.task.advance(48);
        const mask = () => host.render().children[0].props;
        assert.deepEqual(mask().corners, [0, 0, 20, 20]);
        if (reducedMotion) assert.equal(mask().clip, false);
        else {
            assert.ok(mask().h < last.height);
            assert.equal(mask().offset.y, 0);
        }
        await host.task.advance(260);
        assert.equal(mask().clip, false);
        assert.equal(host.windowCalls.length, count);
    }
});
