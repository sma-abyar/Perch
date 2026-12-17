const {
    ALLOWED_DECISIONS,
    isObj,
    normalizeSession,
    normalizePermission,
    normalizeForm,
} = require("./domain.js");

const REQUEST_TIMEOUT_SECONDS = 5;
const EVENT_PREFIXES = ["session.", "permission.", "form."];

function encodePart(value) {
    return encodeURIComponent(String(value == null ? "" : value));
}

function buildSessionsPath(options) {
    const opts = isObj(options) ? options : {};
    const params = [];
    if (opts.limit !== undefined && opts.limit !== null) params.push("limit=" + encodePart(opts.limit));
    if (typeof opts.order === "string" && opts.order) params.push("order=" + encodePart(opts.order));
    if (typeof opts.search === "string" && opts.search) params.push("search=" + encodePart(opts.search));
    if (typeof opts.archived === "boolean") params.push("archived=" + encodePart(opts.archived ? "true" : "false"));
    if (typeof opts.cursor === "string" && opts.cursor) params.push("cursor=" + encodePart(opts.cursor));
    return "/api/session" + (params.length ? "?" + params.join("&") : "");
}

function makeError(message) {
    return new Error(message);
}

function parseSessionsResponse(json) {
    if (!isObj(json) || !Array.isArray(json.data) || !isObj(json.cursor)) throw makeError("Malformed session list response");
    let next = null;
    if (json.cursor.next !== undefined && json.cursor.next !== null) {
        if (typeof json.cursor.next !== "string") throw makeError("Malformed session cursor");
        if (json.cursor.next.length > 0) next = json.cursor.next;
    }
    const sessions = [];
    for (const raw of json.data) {
        const norm = normalizeSession(raw);
        if (!norm) throw makeError("Malformed session item");
        sessions.push(norm);
    }
    return { sessions, next };
}

function parseSessionDetail(json) {
    if (!isObj(json) || !isObj(json.data)) throw makeError("Malformed session response");
    const norm = normalizeSession(json.data);
    if (!norm) throw makeError("Malformed session item");
    return norm;
}

function parsePermissionsPayload(json, directory, requireLocation) {
    if (!isObj(json) || !Array.isArray(json.data)) throw makeError("Malformed permission list response");
    let loc = directory;
    if (requireLocation) {
        if (!isObj(json.location) || typeof json.location.directory !== "string" || !json.location.directory) {
            throw makeError("Malformed location response");
        }
        loc = json.location.directory;
    }
    if (!isStr(loc)) throw makeError("Missing location");
    const items = [];
    for (const raw of json.data) {
        if (!isObj(raw)) throw makeError("Malformed permission item");
        const withDir = isObj(raw.location) && typeof raw.location.directory === "string" && raw.location.directory ? raw : { ...raw, directory: loc };
        const norm = normalizePermission(withDir);
        if (!norm || !isStr(norm.directory)) throw makeError("Malformed permission item");
        items.push(norm);
    }
    return { items, location: loc };
}

function parseFormsPayload(json, directory, requireLocation) {
    if (!isObj(json) || !Array.isArray(json.data)) throw makeError("Malformed form list response");
    let loc = directory;
    if (requireLocation) {
        if (!isObj(json.location) || typeof json.location.directory !== "string" || !json.location.directory) {
            throw makeError("Malformed location response");
        }
        loc = json.location.directory;
    }
    if (!isStr(loc)) throw makeError("Missing location");
    const items = [];
    for (const raw of json.data) {
        if (!isObj(raw)) throw makeError("Malformed form item");
        const withDir = isObj(raw.location) && typeof raw.location.directory === "string" && raw.location.directory ? raw : { ...raw, directory: loc };
        const norm = normalizeForm(withDir);
        if (!norm || !isStr(norm.directory)) throw makeError("Malformed form item");
        items.push(norm);
    }
    return { items, location: loc };
}

function parsePermissionDetail(json, directory) {
    if (!isObj(json) || !isObj(json.data)) throw makeError("Malformed permission response");
    const raw = json.data;
    const withDir = isObj(raw.location) && typeof raw.location.directory === "string" && raw.location.directory ? raw : { ...raw, directory };
    const norm = normalizePermission(withDir);
    if (!norm || !isStr(norm.directory)) throw makeError("Malformed permission item");
    return norm;
}

function isStr(value) {
    return typeof value === "string" && value.length > 0;
}

function isUnavailableError(message) {
    return /not connected|no local server|no server|needs a window|offline|unavailable/i.test(String(message || ""));
}

function classifyRead(res) {
    if (!res || typeof res.status !== "number") {
        return { ok: false, kind: "malformed", status: res && res.status, error: "Malformed host response" };
    }
    if (res.ok) return null;
    if (res.status === 401) return { ok: false, kind: "unauthorized", status: 401, error: res.error || "OpenCode needs authorization" };
    if (res.status === 404) return { ok: false, kind: "notFound", status: 404, error: res.error || "Not found" };
    return { ok: false, kind: "unavailable", status: res.status, error: res.error || "HTTP " + res.status };
}

function classifyWrite(res) {
    if (!res || typeof res.status !== "number") {
        return { ok: false, kind: "unknown", status: 0, reason: "Malformed host response" };
    }
    if (res.ok || (res.status >= 200 && res.status < 300)) {
        return { ok: true, kind: "accepted", status: res.status };
    }
    if (res.status === 404 || res.status === 409) {
        return { ok: false, kind: "conflict", status: res.status, reason: "Resolved elsewhere in OpenCode" };
    }
    if (res.status === 0) {
        const err = String(res.error || "");
        if (isUnavailableError(err)) return { ok: false, kind: "unavailable", status: 0, reason: err };
        return { ok: false, kind: "unknown", status: 0, reason: err || "Delivery not confirmed" };
    }
    if (res.status === 503) {
        return { ok: false, kind: "unavailable", status: 503, reason: res.error || "OpenCode is unavailable" };
    }
    if (res.status >= 500) {
        return { ok: false, kind: "unknown", status: res.status, reason: res.error || "Delivery not confirmed" };
    }
    return { ok: false, kind: "unavailable", status: res.status, reason: res.error || "HTTP " + res.status };
}

function capabilityMessage(error) {
    const message = error && error.message ? String(error.message) : String(error || "");
    if (/capabilit|server-write|permission|not permitted|denied|refused/i.test(message)) {
        return "Server write is not permitted (monitoring-only build or host consent refused).";
    }
    return message || "Request was refused";
}

function checkWriteGate(args) {
    const opts = isObj(args) ? args : {};
    if (opts.demo) return { ok: false, reason: "Simulated demo has no host writes." };
    if (opts.generation !== opts.expectedGeneration) {
        return { ok: false, reason: "Connection state changed; review this request again." };
    }
    if (typeof opts.guard === "function") {
        try {
            const g = opts.guard();
            if (g === false) return { ok: false, reason: "Request can no longer be sent." };
            if (isObj(g) && g.ok === false) return { ok: false, reason: typeof g.reason === "string" && g.reason ? g.reason : "Request can no longer be sent." };
        } catch (error) {
            return { ok: false, reason: capabilityMessage(error) };
        }
    }
    const Server = opts.Server;
    const Servers = opts.Servers;
    if (!Server || typeof Server.CanWrite !== "function") {
        return { ok: false, reason: "OpenCode server service is unavailable." };
    }
    let canWrite = false;
    try {
        canWrite = Server.CanWrite() === true;
    } catch (error) {
        return { ok: false, reason: "OpenCode is read-only here." };
    }
    if (!canWrite) return { ok: false, reason: "OpenCode is read-only here (monitor-only or consent not granted)." };
    if (typeof Server.IsLive === "function") {
        let live = false;
        try {
            live = Server.IsLive() === true;
        } catch (error) {
            live = false;
        }
        if (!live) return { ok: false, reason: "OpenCode is offline." };
    }
    if (!Servers || typeof Servers.List !== "function") {
        return { ok: false, reason: "Local OpenCode server cannot be verified." };
    }
    let list = [];
    try {
        list = Servers.List();
    } catch (error) {
        list = [];
    }
    if (!Array.isArray(list)) list = [];
    let local = null;
    for (const entry of list) {
        if (entry && entry.key === "local") {
            local = entry;
            break;
        }
    }
    if (!local || local.isLocal !== true) return { ok: false, reason: "Local OpenCode service is unavailable." };
    if (local.state !== "ready") return { ok: false, reason: "Local OpenCode service is not ready." };
    if (typeof Servers.Health === "function") {
        let health = null;
        try {
            health = Servers.Health("local");
        } catch (error) {
            health = null;
        }
        if (health && health.incompatible === true) return { ok: false, reason: "OpenCode version is incompatible." };
        if (health && health.healthy === false) return { ok: false, reason: "Local OpenCode service is unhealthy." };
    }
    return { ok: true, reason: "" };
}

async function mapLimit(items, limit, fn) {
    const list = Array.isArray(items) ? items : [];
    const cap = Math.max(1, Number.isFinite(limit) ? Math.floor(limit) : 1);
    const results = new Array(list.length);
    let nextIndex = 0;
    async function worker() {
        while (true) {
            const index = nextIndex;
            nextIndex += 1;
            if (index >= list.length) return;
            results[index] = await fn(list[index], index);
        }
    }
    const workers = [];
    for (let i = 0; i < Math.min(cap, list.length); i += 1) workers.push(worker());
    await Promise.all(workers);
    return results;
}

function subscribeHostEvents(Server, onEvent) {
    const connections = [];
    for (const prefix of EVENT_PREFIXES) {
        let signal = null;
        try {
            signal = Server.OnEvent(prefix, { server: "local" });
        } catch (error) {
            continue;
        }
        if (!signal || typeof signal.Connect !== "function") continue;
        const connection = signal.Connect((event) => {
            if (event && event.serverId !== undefined && event.serverId !== "local") return;
            onEvent(event);
        });
        connections.push(connection);
    }
    return function unsubscribe() {
        for (const connection of connections) {
            try {
                if (connection && typeof connection.Disconnect === "function") connection.Disconnect();
            } catch (error) {
                // connection already gone
            }
        }
        connections.length = 0;
    };
}

function createTransport(services) {
    const Server = services.Server;
    const Servers = services.Servers;

    async function callServer(method, path, body, options) {
        const opts = { server: "local", timeout: REQUEST_TIMEOUT_SECONDS };
        if (options && isStr(options.directory)) opts.directory = options.directory;
        try {
            const res = await Server.RequestAsync(method, path, body === undefined ? null : body, opts);
            return { res };
        } catch (error) {
            return { thrown: capabilityMessage(error) };
        }
    }

    async function read(method, path, parse, options) {
        const outcome = await callServer(method, path, null, options);
        if (outcome.thrown !== undefined) {
            return { ok: false, kind: "unavailable", status: 0, error: outcome.thrown };
        }
        const res = outcome.res;
        const classified = classifyRead(res);
        if (classified) return classified;
        if (typeof parse !== "function") return { ok: true, data: res.json };
        try {
            return { ok: true, data: parse(res.json, res) };
        } catch (error) {
            return { ok: false, kind: "malformed", status: res.status, error: error && error.message ? String(error.message) : "Malformed payload" };
        }
    }

    async function listSessions(options) {
        const opts = isObj(options) ? options : {};
        const path = buildSessionsPath(opts);
        return read("GET", path, (json) => parseSessionsResponse(json), null);
    }

    async function getSession(sessionId, directory) {
        if (!isStr(sessionId)) return { ok: false, kind: "malformed", status: 0, error: "Missing session ID" };
        const path = `/api/session/${encodePart(sessionId)}`;
        return read("GET", path, (json) => parseSessionDetail(json), { directory });
    }

    async function getSessionPermissions(sessionId, directory) {
        if (!isStr(sessionId) || !isStr(directory)) return { ok: false, kind: "malformed", status: 0, error: "Missing session or location" };
        const path = `/api/session/${encodePart(sessionId)}/permission`;
        return read("GET", path, (json) => parsePermissionsPayload(json, directory, false).items, { directory });
    }

    async function getSessionForms(sessionId, directory) {
        if (!isStr(sessionId) || !isStr(directory)) return { ok: false, kind: "malformed", status: 0, error: "Missing session or location" };
        const path = `/api/session/${encodePart(sessionId)}/form`;
        return read("GET", path, (json) => parseFormsPayload(json, directory, false).items, { directory });
    }

    async function listLocationPermissions(directory) {
        if (!isStr(directory)) return { ok: false, kind: "malformed", status: 0, error: "Missing location" };
        return read("GET", "/api/permission/request", (json) => parsePermissionsPayload(json, directory, true), { directory });
    }

    async function listLocationForms(directory) {
        if (!isStr(directory)) return { ok: false, kind: "malformed", status: 0, error: "Missing location" };
        return read("GET", "/api/form", (json) => parseFormsPayload(json, directory, true), { directory });
    }

    async function getPermission(sessionId, requestId, directory) {
        if (!isStr(sessionId) || !isStr(requestId) || !isStr(directory)) return { ok: false, kind: "malformed", status: 0, error: "Missing target" };
        const path = `/api/session/${encodePart(sessionId)}/permission/${encodePart(requestId)}`;
        return read("GET", path, (json) => parsePermissionDetail(json, directory), { directory });
    }

    async function replyPermission(request) {
        const req = isObj(request) ? request : {};
        if (!ALLOWED_DECISIONS.includes(req.decision)) {
            return { ok: false, kind: "unavailable", status: 0, reason: "Unsupported permission decision." };
        }
        const gate = checkWriteGate({
            Server,
            Servers,
            generation: req.generation,
            expectedGeneration: req.expectedGeneration,
            demo: req.demo === true,
            guard: req.guard,
        });
        if (!gate.ok) return { ok: false, kind: "unavailable", status: 0, reason: gate.reason };
        if (!isStr(req.sessionId) || !isStr(req.requestId) || !isStr(req.directory)) {
            return { ok: false, kind: "unavailable", status: 0, reason: "Missing permission target." };
        }
        const path = `/api/session/${encodePart(req.sessionId)}/permission/${encodePart(req.requestId)}/reply`;
        const outcome = await callServer("POST", path, { decision: req.decision }, { directory: req.directory });
        if (outcome.thrown !== undefined) {
            return { ok: false, kind: "unavailable", status: 0, reason: outcome.thrown };
        }
        return classifyWrite(outcome.res);
    }

    return {
        listSessions,
        getSession,
        getSessionPermissions,
        getSessionForms,
        listLocationPermissions,
        listLocationForms,
        getPermission,
        replyPermission,
    };
}

module.exports = {
    REQUEST_TIMEOUT_SECONDS,
    buildSessionsPath,
    parseSessionsResponse,
    parseSessionDetail,
    parsePermissionsPayload,
    parseFormsPayload,
    parsePermissionDetail,
    classifyRead,
    classifyWrite,
    checkWriteGate,
    mapLimit,
    subscribeHostEvents,
    createTransport,
};
