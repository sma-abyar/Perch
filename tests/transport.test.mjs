import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const T = require("../plugin/transport.js");

const DIR = "C:\\Users\\Test\\Project & Space";

function makeServer(handler) {
    const calls = [];
    const Server = {
        calls,
        async RequestAsync(method, path, body, options) {
            calls.push({ method, path, body, options });
            return handler(method, path, body, options, calls.length);
        },
    };
    return Server;
}

function makeServers(overrides = {}) {
    return {
        list: [{ key: "local", name: "This computer", isLocal: true, state: "ready" }, { key: "remote", name: "Remote", isLocal: false, state: "ready" }],
        health: { healthy: true },
        List() {
            return this.list;
        },
        Health(key) {
            return key === "local" ? this.health : null;
        },
        ...overrides,
    };
}

function makeTransport(handler, services = {}) {
    const Server = makeServer(handler);
    const Servers = makeServers(services.servers);
    const transport = T.createTransport({
        Server,
        Servers,
        ServerInfo: services.ServerInfo,
    });
    return { Server, Servers, transport };
}

test("buildSessionsPath encodes paging and search query values", () => {
    const path = T.buildSessionsPath({ limit: 50, order: "desc", search: "a b&c", archived: false, cursor: "abc+def==" });
    assert.match(path, /^\/api\/session\?/);
    assert.match(path, /limit=50/);
    assert.match(path, /order=desc/);
    assert.match(path, /archived=false/);
    assert.match(path, /search=a%20b%26c/);
    assert.match(path, /cursor=abc%2Bdef%3D%3D/);
});

test("listSessions parses pages, cursor and normalized sessions; malformed payload rejected", async () => {
    const session = {
        id: "ses_1",
        projectID: "p1",
        title: "Hello",
        time: { created: 1, updated: 2, busy: 3 },
        location: { directory: DIR },
    };
    const { transport, Server } = makeTransport(async () => ({ ok: true, status: 200, json: { data: [session], cursor: { previous: "p", next: "n1" } } }));
    const res = await transport.listSessions({ limit: 20, search: "Hi", cursor: "c1" });
    assert.equal(res.ok, true);
    assert.equal(res.data.sessions.length, 1);
    assert.equal(res.data.sessions[0].id, "ses_1");
    assert.equal(res.data.next, "n1");
    assert.equal(Server.calls[0].method, "GET");
    assert.equal(Server.calls[0].options.server, "local");
    assert.equal(Server.calls[0].options.timeout, 5);
    assert.ok(Server.calls[0].path.includes("/api/session?"));

    const bad = makeTransport(async () => ({ ok: true, status: 200, json: { data: [session] } })).transport;
    const badRes = await bad.listSessions({});
    assert.equal(badRes.ok, false);
    assert.equal(badRes.kind, "malformed");
});

test("read errors distinguish 401, 404, unavailable, status 0 and malformed", async () => {
    const cases = [
        [{ ok: false, status: 401, text: "" }, "unauthorized"],
        [{ ok: false, status: 404, text: "" }, "notFound"],
        [{ ok: false, status: 503, text: "" }, "unavailable"],
        [{ ok: false, status: 0, error: "not connected" }, "unavailable"],
        [{ ok: true, status: 200, json: { data: {} } }, "malformed"],
    ];
    for (const [response, kind] of cases) {
        const { transport } = makeTransport(async () => response);
        const res = await transport.getSession("s1");
        assert.equal(res.ok, false);
        assert.equal(res.kind, kind);
    }
});

test("location-scoped requests pass explicit directory and attach location to items", async () => {
    const perm = { id: "r1", sessionID: "s1", action: "shell", resources: ["pwd"] };
    const form = { id: "f1", sessionID: "s1", title: "Ask", fields: [{ key: "a", type: "string" }] };
    const { transport, Server } = makeTransport(async (method, path) => {
        if (path === "/api/permission/request") return { ok: true, status: 200, json: { location: { directory: DIR }, data: [perm] } };
        if (path === "/api/form") return { ok: true, status: 200, json: { location: { directory: DIR }, data: [form] } };
        if (path.endsWith("/permission/r%2F1")) return { ok: true, status: 200, json: { data: perm } };
        return { ok: true, status: 200, json: { data: [] } };
    });
    const perms = await transport.listLocationPermissions(DIR);
    assert.equal(perms.ok, true);
    assert.equal(perms.data.items[0].directory, DIR);
    assert.equal(perms.data.items[0].key, T.sessionKey ? T.sessionKey("local", DIR, "s1") : perms.data.items[0].key);
    assert.equal(perms.data.location, DIR);
    assert.equal(Server.calls[0].path, "/api/permission/request");
    assert.deepEqual(Server.calls[0].options, { server: "local", directory: DIR, timeout: 5 });

    const forms = await transport.listLocationForms(DIR);
    assert.equal(forms.ok, true);
    assert.equal(forms.data.items[0].directory, DIR);
    assert.equal(Server.calls[1].path, "/api/form");
    assert.deepEqual(Server.calls[1].options, { server: "local", directory: DIR, timeout: 5 });

    const one = await transport.getPermission("s 1", "r/1", DIR);
    assert.equal(one.ok, true);
    assert.equal(one.data.directory, DIR);
    assert.equal(Server.calls[2].path, "/api/session/s%201/permission/r%2F1");
    assert.deepEqual(Server.calls[2].options, { server: "local", directory: DIR, timeout: 5 });
});

test("getSession, session pending lists and malformed list items", async () => {
    const { transport, Server } = makeTransport(async (method, path) => {
        if (path === "/api/session/s%201") return { ok: true, status: 200, json: { data: { id: "s 1", projectID: "p", location: { directory: DIR }, time: { created: 1, updated: 2 } } } };
        if (path.endsWith("/permission")) return { ok: true, status: 200, json: { data: [{ id: "r1", sessionID: "s 1", action: "edit", resources: ["a.ts"] }] } };
        if (path.endsWith("/form")) return { ok: true, status: 200, json: { data: [] } };
        return { ok: false, status: 404 };
    });
    const s = await transport.getSession("s 1", DIR);
    assert.equal(s.ok, true);
    assert.equal(s.data.id, "s 1");
    const p = await transport.getSessionPermissions("s 1", DIR);
    assert.equal(p.ok, true);
    assert.equal(p.data[0].directory, DIR);
    const f = await transport.getSessionForms("s 1", DIR);
    assert.equal(f.ok, true);
    assert.deepEqual(f.data, []);
    const bad = makeTransport(async () => ({ ok: true, status: 200, json: { data: [{ id: 5 }] } })).transport;
    const badRes = await bad.getSessionPermissions("s 1", DIR);
    assert.equal(badRes.kind, "malformed");
});

test("replyPermission enforces decision allowlist and never persists allow rules", async () => {
    const { transport, Server } = makeTransport(async () => ({ ok: true, status: 204, text: "" }));
    for (const decision of ["always", "allow", "", null]) {
        const res = await transport.replyPermission({
            sessionId: "s1",
            requestId: "r1",
            directory: DIR,
            decision,
            generation: 1,
            expectedGeneration: 1,
            guard: () => ({ ok: true }),
        });
        assert.equal(res.ok, false);
        assert.equal(res.kind, "unavailable");
    }
    assert.equal(Server.calls.length, 0);
});

test("write gate requires live local ready, CanWrite, matching generation and not demo", async () => {
    const scenarios = [
        { name: "read-only host", setup: { canWrite: false } },
        { name: "active server fixture", setup: { isLive: false } },
        { name: "local not ready", setup: { localState: "starting" } },
        { name: "local missing", setup: { noLocal: true } },
        { name: "local unhealthy", setup: { health: { healthy: false } } },
        { name: "incompatible", setup: { health: { healthy: true, incompatible: true } } },
        { name: "generation", setup: {}, opts: { generation: 2, expectedGeneration: 1 } },
        { name: "demo", setup: {}, opts: { demo: true } },
        { name: "guard", setup: {}, opts: { guard: () => ({ ok: false, reason: "offline" }) } },
    ];
    for (const sc of scenarios) {
        const { transport, Server, Servers } = makeTransport(async () => ({ ok: true, status: 204 }), {
            servers: sc.setup.noLocal
                ? { list: [{ key: "remote", isLocal: false, state: "ready" }] }
                : { list: [{ key: "local", isLocal: true, state: sc.setup.localState || "ready" }], health: sc.setup.health || { healthy: true } },
        });
        Server.CanWrite = () => (sc.setup.canWrite === undefined ? true : sc.setup.canWrite);
        Server.IsLive = () => (sc.setup.isLive === undefined ? true : sc.setup.isLive);
        const res = await transport.replyPermission({
            sessionId: "s1",
            requestId: "r1",
            directory: DIR,
            decision: "once",
            generation: sc.opts?.generation ?? 1,
            expectedGeneration: sc.opts?.expectedGeneration ?? 1,
            demo: sc.opts?.demo === true,
            guard: sc.opts?.guard,
        });
        assert.equal(res.ok, false, sc.name);
        assert.equal(res.kind, "unavailable", sc.name);
        assert.equal(Server.calls.length, 0, sc.name + " must not send");
    }
});

test("replyPermission POST body/path/options and response classification", async () => {
    const responses = [
        [{ ok: true, status: 204, text: "" }, true, "accepted"],
        [{ ok: false, status: 404, text: "" }, false, "conflict"],
        [{ ok: false, status: 409, text: "" }, false, "conflict"],
        [{ ok: false, status: 403, text: "" }, false, "unavailable"],
        [{ ok: false, status: 503, text: "" }, false, "unavailable"],
        [{ ok: false, status: 500, text: "" }, false, "unknown"],
        [{ ok: false, status: 0, error: "request timed out" }, false, "unknown"],
    ];
    for (const [response, ok, kind] of responses) {
        const { transport, Server, Servers } = makeTransport(async () => response);
        Server.CanWrite = () => true;
        Server.IsLive = () => true;
        const res = await transport.replyPermission({
            sessionId: "s 1",
            requestId: "r/1",
            directory: DIR,
            decision: "reject",
            generation: 3,
            expectedGeneration: 3,
            guard: () => ({ ok: true }),
        });
        assert.equal(res.ok, ok, kind);
        assert.equal(res.kind, kind);
        assert.equal(Server.calls.length, 1);
        const call = Server.calls[0];
        assert.equal(call.method, "POST");
        assert.equal(call.path, "/api/session/s%201/permission/r%2F1/reply");
        assert.deepEqual(call.body, { decision: "reject" });
        assert.deepEqual(call.options, { server: "local", directory: DIR, timeout: 5 });
    }
    // capability throw closes without retry
    const { transport, Server } = makeTransport(async () => {
        throw new Error("server-write capability is required");
    });
    Server.CanWrite = () => true;
    Server.IsLive = () => true;
    const res = await transport.replyPermission({
        sessionId: "s1",
        requestId: "r1",
        directory: DIR,
        decision: "once",
        generation: 1,
        expectedGeneration: 1,
        guard: () => ({ ok: true }),
    });
    assert.equal(res.ok, false);
    assert.equal(res.kind, "unavailable");
    assert.equal(Server.calls.length, 1);
});

test("subscribeHostEvents uses local server scope for session, permission and form prefixes and cleans up", () => {
    const listeners = {};
    const connected = [];
    const Server = {
        OnEvent(prefix, options) {
            listeners[prefix] = { options, fire: null };
            return {
                Connect(cb) {
                    listeners[prefix].fire = cb;
                    return { Disconnect() { listeners[prefix].disconnected = true; } };
                },
            };
        },
    };
    const events = [];
    const stop = T.subscribeHostEvents(Server, (ev) => events.push(ev));
    assert.deepEqual(Object.keys(listeners).sort(), ["form.", "permission.", "session."]);
    for (const prefix of Object.keys(listeners)) assert.deepEqual(listeners[prefix].options, { server: "local" });
    listeners["permission."].fire({ type: "permission.asked", serverId: "local", data: {} });
    assert.equal(events.length, 1);
    stop();
    for (const prefix of Object.keys(listeners)) assert.equal(listeners[prefix].disconnected, true);
    void connected;
});

test("mapLimit bounds concurrency to the given limit", async () => {
    let active = 0;
    let max = 0;
    const items = [1, 2, 3, 4, 5, 6];
    const out = await T.mapLimit(items, 2, async (item) => {
        active += 1;
        max = Math.max(max, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        return item * 2;
    });
    assert.equal(max, 2);
    assert.deepEqual(out, [2, 4, 6, 8, 10, 12]);
});

test("checkWriteGate reads Services without throwing when methods are missing", () => {
    const gate = T.checkWriteGate({
        Server: { CanWrite: () => true, IsLive: () => true },
        Servers: { List: () => [{ key: "local", isLocal: true, state: "ready" }], Health: () => null },
        generation: 1,
        expectedGeneration: 1,
        demo: false,
        guard: () => ({ ok: true }),
    });
    assert.equal(gate.ok, true);
    const denied = T.checkWriteGate({
        Server: { CanWrite: () => { throw new Error("boom"); }, IsLive: () => true },
        Servers: { List: () => [{ key: "local", isLocal: true, state: "ready" }], Health: () => null },
        generation: 1,
        expectedGeneration: 1,
        demo: false,
    });
    assert.equal(denied.ok, false);
});
