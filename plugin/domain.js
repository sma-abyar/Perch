const PIN_LIMIT = 5;
const ACTIVITY_LIMIT = 50;
const TOOL_NAME_LIMIT = 400;
const EVENT_ID_LIMIT = 1024;

const RECENT_MS = 2 * 60 * 60 * 1000;
const PREF_NAMES = ["quiet", "compact"];
const ALLOWED_DECISIONS = ["once", "reject"];

const IGNORED_EVENTS = {
    "session.text.started": true,
    "session.text.delta": true,
    "session.text.ended": true,
    "session.reasoning.started": true,
    "session.reasoning.delta": true,
    "session.reasoning.ended": true,
    "session.step.first-token": true,
    "session.step.streamed": true,
    "session.tool.progress": true,
    "session.tool.input.delta": true,
    "session.tool.durable": true,
    "session.compaction.delta": true,
    "session.usage.updated": true,
};

const STATE_LABEL = {
    pending: "Needs review",
    running: "Running",
    retrying: "Retrying",
    failed: "Build failed",
    interrupted: "Interrupted",
    completed: "Completed",
    idle: "Idle",
    unknown: "Unknown",
};

const GLYPH = {
    pending: "!",
    running: "◌",
    retrying: "↻",
    failed: "×",
    interrupted: "⊘",
    completed: "✓",
    idle: "·",
    unknown: "?",
};

function encodePart(value) {
    return encodeURIComponent(String(value == null ? "" : value));
}

function sessionKey(server, directory, id) {
    return `${encodePart(server)}|${encodePart(directory)}|${encodePart(id)}`;
}

function permissionKey(server, directory, sessionId, requestId) {
    return `${sessionKey(server, directory, sessionId)}|permission|${encodePart(requestId)}`;
}

function formKey(server, directory, sessionId, formId) {
    return `${sessionKey(server, directory, sessionId)}|form|${encodePart(formId)}`;
}

function isObj(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isStr(value) {
    return typeof value === "string" && value.length > 0;
}

function isNum(value) {
    return typeof value === "number" && Number.isFinite(value);
}

function stableStringify(value) {
    if (value === null) return "null";
    if (value === undefined) return "null";
    if (typeof value === "number") return Number.isFinite(value) ? String(value) : "null";
    if (typeof value === "boolean") return value ? "true" : "false";
    if (typeof value === "string") return JSON.stringify(value);
    if (Array.isArray(value)) return "[" + value.map((item) => stableStringify(item)).join(",") + "]";
    if (isObj(value)) {
        const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
        return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(value[k])).join(",") + "}";
    }
    return JSON.stringify(String(value));
}

function digest(value) {
    const text = typeof value === "string" ? value : stableStringify(value);
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        h1 ^= code;
        h1 = Math.imul(h1, 0x01000193);
        h2 ^= code + i;
        h2 = Math.imul(h2, 0x85ebca6b);
    }
    return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

function safeText(value) {
    if (value === null || value === undefined) return "";
    let text = typeof value === "string" ? value : String(value);
    text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    let out = "";
    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        const code = text.charCodeAt(i);
        if (ch === "\n" || ch === "\t") {
            out += ch;
            continue;
        }
        const bidi =
            code === 0x202a ||
            code === 0x202b ||
            code === 0x202c ||
            code === 0x202d ||
            code === 0x202e ||
            code === 0x2066 ||
            code === 0x2067 ||
            code === 0x2068 ||
            code === 0x2069 ||
            code === 0x200e ||
            code === 0x200f ||
            code === 0x061c;
        if (bidi || code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
            out += "\\u" + code.toString(16).toUpperCase().padStart(4, "0");
        } else {
            out += ch;
        }
    }
    return out;
}

function singleLine(value) {
    return safeText(value).replace(/[\n\t]+/g, " ");
}

function projectName(directory) {
    const text = typeof directory === "string" ? directory.replace(/[\\/]+$/, "") : "";
    const parts = text.split(/[\\/]/).filter((part) => part.length > 0);
    return parts.length ? parts[parts.length - 1] : text || "Project";
}

function formatElapsed(ms) {
    if (!isNum(ms) || ms < 0) return "";
    const total = Math.floor(ms / 1000);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const sec = total % 60;
    const two = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${h}:${two(m)}:${two(sec)}` : `${m}:${two(sec)}`;
}

function formatClock(ms) {
    if (!isNum(ms) || ms <= 0) return "";
    const d = new Date(ms);
    const two = (n) => String(n).padStart(2, "0");
    return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

function normalizeTime(raw) {
    const time = isObj(raw) ? raw : {};
    const out = {
        created: isNum(time.created) ? time.created : 0,
        updated: isNum(time.updated) ? time.updated : isNum(time.created) ? time.created : 0,
    };
    for (const name of ["busy", "idle", "viewed", "archived"]) {
        if (isNum(time[name])) out[name] = time[name];
    }
    return out;
}

function normalizeModel(raw) {
    if (!isObj(raw) || !isStr(raw.id) || !isStr(raw.providerID)) return undefined;
    const out = { providerID: raw.providerID, id: raw.id };
    if (typeof raw.variant === "string" && raw.variant) out.variant = raw.variant;
    return out;
}

function normalizeSession(raw) {
    if (!isObj(raw) || !isStr(raw.id)) return null;
    const location = isObj(raw.location) ? raw.location : { directory: raw.directory };
    if (!isObj(location) || !isStr(location.directory)) return null;
    const time = normalizeTime(raw.time);
    const outcome =
        raw.outcome === "succeeded" || raw.outcome === "failed" || raw.outcome === "interrupted"
            ? raw.outcome
            : undefined;
    const statusRaw = isObj(raw.status) ? raw.status : null;
    let status = null;
    if (statusRaw && typeof statusRaw.type === "string") {
        status = normalizeStatus(statusRaw);
    }
    if (!status) {
        const running = isNum(time.busy) && (!isNum(time.idle) || time.busy > time.idle);
        status = { type: running ? "busy" : "idle" };
    }
    return {
        id: raw.id,
        serverId: "local",
        projectId: typeof raw.projectID === "string" ? raw.projectID : typeof raw.projectId === "string" ? raw.projectId : "",
        parentId: isStr(raw.parentID) ? raw.parentID : isStr(raw.parentId) ? raw.parentId : undefined,
        agent: typeof raw.agent === "string" ? raw.agent : undefined,
        model: normalizeModel(raw.model),
        title: typeof raw.title === "string" ? raw.title : "",
        cost: isNum(raw.cost) ? raw.cost : 0,
        outcome,
        status,
        location: { directory: location.directory },
        time,
        archived: Boolean(isNum(time.archived)) || raw.archived === true,
    };
}

function normalizeStatus(raw) {
    if (!isObj(raw) || typeof raw.type !== "string") return null;
    if (raw.type === "busy") return { type: "busy" };
    if (raw.type === "idle") return { type: "idle" };
    if (raw.type === "retry") {
        return {
            type: "retry",
            attempt: isNum(raw.attempt) ? raw.attempt : 0,
            message: typeof raw.message === "string" ? raw.message : "",
            next: isNum(raw.next) ? raw.next : 0,
            action: isObj(raw.action) ? raw.action : undefined,
        };
    }
    return { type: "unknown", rawType: raw.type };
}

function normalizePermission(raw) {
    if (!isObj(raw) || !isStr(raw.id) || !isStr(raw.sessionID) || !isStr(raw.action)) return null;
    if (!Array.isArray(raw.resources) || raw.resources.some((r) => typeof r !== "string")) return null;
    if (raw.save !== undefined && (!Array.isArray(raw.save) || raw.save.some((r) => typeof r !== "string"))) return null;
    if (raw.metadata !== undefined && !isObj(raw.metadata)) return null;
    if (raw.source !== undefined) {
        if (!isObj(raw.source) || typeof raw.source.type !== "string" || typeof raw.source.messageID !== "string" || typeof raw.source.id !== "string") return null;
    }
    if (raw.message !== undefined && typeof raw.message !== "string") return null;
    const directory = isObj(raw.location) && isStr(raw.location.directory) ? raw.location.directory : isStr(raw.directory) ? raw.directory : "";
    const out = {
        id: raw.id,
        sessionID: raw.sessionID,
        action: raw.action,
        resources: raw.resources.slice(),
        save: raw.save ? raw.save.slice() : undefined,
        metadata: raw.metadata ? raw.metadata : undefined,
        source: raw.source ? { type: raw.source.type, messageID: raw.source.messageID, id: raw.source.id } : undefined,
        message: raw.message,
        directory,
    };
    out.digest = permissionDigest(out);
    return out;
}

function normalizeForm(raw) {
    if (!isObj(raw) || !isStr(raw.id) || !isStr(raw.sessionID) || typeof raw.title !== "string") return null;
    if (!Array.isArray(raw.fields)) return null;
    if (raw.metadata !== undefined && !isObj(raw.metadata)) return null;
    const directory = isObj(raw.location) && isStr(raw.location.directory) ? raw.location.directory : isStr(raw.directory) ? raw.directory : "";
    const out = {
        id: raw.id,
        sessionID: raw.sessionID,
        title: raw.title,
        fields: raw.fields.slice(),
        metadata: raw.metadata ? raw.metadata : undefined,
        directory,
    };
    out.digest = digest({ id: out.id, sessionID: out.sessionID, title: out.title, fields: out.fields });
    return out;
}

function permissionDigest(permission) {
    return digest({
        id: permission.id,
        sessionID: permission.sessionID,
        action: permission.action,
        resources: Array.isArray(permission.resources) ? permission.resources : [],
        save: permission.save === undefined ? null : permission.save,
        metadata: permission.metadata === undefined ? null : permission.metadata,
        source: permission.source === undefined ? null : permission.source,
        message: permission.message === undefined ? null : permission.message,
    });
}

function formDigest(form) {
    return digest({ id: form.id, sessionID: form.sessionID, title: form.title, fields: form.fields });
}

function summarizeForm(form) {
    const labels = [];
    if (Array.isArray(form.fields)) {
        for (let i = 0; i < form.fields.length && labels.length < 4; i += 1) {
            const f = form.fields[i];
            if (isObj(f)) {
                const label = isStr(f.label) ? f.label : isStr(f.title) ? f.title : isStr(f.key) ? f.key : isStr(f.name) ? f.name : "";
                if (label) labels.push(singleLine(label));
            }
        }
    }
    const count = Array.isArray(form.fields) ? form.fields.length : 0;
    const title = singleLine(form.title);
    return {
        title,
        fieldCount: count,
        fieldLabels: labels,
        summary: count === 1 ? `Question: ${title}` : `${count} questions: ${title}`,
        fullTitle: safeText(form.title),
        fullLabels: labels.map((l) => safeText(l)),
    };
}

function summarizePermission(permission) {
    const action = safeText(permission.action || "");
    const resources = Array.isArray(permission.resources) ? permission.resources : [];
    const command = resources.map((r) => safeText(r)).join("\n");
    const message = permission.message === undefined ? "" : safeText(permission.message);
    const save = Array.isArray(permission.save) ? permission.save.map((r) => safeText(r)).join("\n") : "";
    let source = "";
    if (isObj(permission.source)) {
        const bits = [permission.source.type, permission.source.messageID, permission.source.id].filter((x) => typeof x === "string" && x.length > 0);
        source = bits.map(safeText).join(" · ");
    }
    let metadata = "";
    if (isObj(permission.metadata) && Object.keys(permission.metadata).length > 0) {
        metadata = safeText(JSON.stringify(permission.metadata, null, 2));
    }
    const ambiguous =
        action.length === 0 ||
        !Array.isArray(permission.resources) ||
        resources.some((r) => typeof r !== "string") ||
        (resources.length === 0 && message.length === 0 && metadata.length === 0);
    return {
        action,
        resources: resources.map((r) => safeText(r)),
        command,
        message,
        save,
        source,
        metadata,
        ambiguous,
        summary: action ? `Review ${singleLine(action)}` : "Review request",
    };
}

function terminalSignature(record) {
    if (!record || !record.outcome) return "";
    const at = isNum(record.time && record.time.idle) ? record.time.idle : isNum(record.time && record.time.updated) ? record.time.updated : 0;
    return `${record.outcome}:${at}`;
}

function createInitialState(now) {
    return {
        generation: 0,
        snapshotSeq: 0,
        now: isNum(now) ? now : 0,
        initialized: false,
        demo: false,
        streamUp: true,
        preferences: { quiet: false, compact: false },
        pins: [],
        sessions: {},
        pendingPermissions: {},
        pendingForms: {},
        activity: {},
        toolNames: {},
        notifiedPending: {},
        notifiedTerminal: {},
        newPending: {},
        eventDedup: [],
        lastEventFingerprint: null,
        refresh: { inventory: false, locations: {}, sessions: {} },
        outbox: [],
        connection: { state: "connecting", lastSync: 0, detail: "", degraded: [] },
        ui: {
            level: "overview",
            returnLevel: "overview",
            selectedSessionKey: null,
            review: null,
            picker: { query: "", items: [], nextCursor: null, loading: false, error: null, loaded: false, requestId: 0 },
            frozenOrder: null,
            notice: null,
            linkNotice: null,
        },
    };
}

function base(state) {
    return {
        ...state,
        preferences: { ...state.preferences },
        connection: { ...state.connection, degraded: state.connection.degraded.slice() },
        refresh: {
            inventory: state.refresh.inventory,
            locations: { ...state.refresh.locations },
            sessions: { ...state.refresh.sessions },
        },
        ui: { ...state.ui, picker: { ...state.ui.picker } },
        outbox: state.outbox.slice(),
    };
}

function addRefresh(state, { location, sessionId, sessionDirectory, inventory }) {
    if (inventory) state.refresh.inventory = true;
    if (isStr(location)) state.refresh.locations[location] = true;
    if (isStr(sessionId)) {
        state.refresh.sessions[sessionId] = { sessionId, directory: isStr(sessionDirectory) ? sessionDirectory : isStr(location) ? location : "" };
    }
}

function findSessionRecord(state, sessionId, directory) {
    if (isStr(directory)) {
        const key = sessionKey("local", directory, sessionId);
        if (state.sessions[key]) return state.sessions[key];
    }
    const entries = Object.keys(state.sessions).map((k) => state.sessions[k]);
    for (const rec of entries) {
        if (rec.id === sessionId && (!isStr(directory) || rec.location.directory === directory)) return rec;
    }
    const matches = entries.filter((rec) => rec.id === sessionId);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1 && isStr(directory)) {
        for (const rec of matches) {
            if (rec.location.directory === directory) return rec;
        }
    }
    return null;
}

function findSessionKey(state, sessionId, directory) {
    const rec = findSessionRecord(state, sessionId, directory);
    return rec ? rec.key : null;
}

function normalizeSessionRecord(raw, now, existing) {
    const norm = normalizeSession(raw);
    if (!norm) return null;
    const key = sessionKey("local", norm.location.directory, norm.id);
    const directory = norm.location.directory;
    const time = norm.time;
    const running = isNum(time.busy) && (!isNum(time.idle) || time.busy > time.idle);
    const prev = existing || null;
    let status = norm.status || { type: "idle" };
    if (prev && prev.status && prev.status.type === "retry" && running && !isNum(prev.outcome)) {
        status = prev.status;
    }
    const observedRunning = Boolean((prev && prev.observedRunning) || running || status.type === "busy" || status.type === "retry");
    const runningSince = running || status.type === "busy" || status.type === "retry" ? (prev && isNum(prev.runningSince) ? prev.runningSince : isNum(time.busy) ? time.busy : now) : null;
    let completedElapsed = prev ? prev.completedElapsed : undefined;
    if (!running && prev && isNum(prev.runningSince) && isNum(time.idle) && time.idle >= prev.runningSince) {
        completedElapsed = time.idle - prev.runningSince;
    } else if (!running && norm.outcome && isNum(time.busy) && isNum(time.idle) && time.idle >= time.busy) {
        completedElapsed = time.idle - time.busy;
    }
    return {
        ...norm,
        ...(prev ? {} : {}),
        key,
        server: "local",
        directory,
        parentId: norm.parentId,
        status,
        outcome: norm.outcome,
        archived: norm.archived,
        open: Boolean(prev && prev.open),
        observedRunning,
        runningSince,
        completedElapsed,
        lastSeen: now,
        missing: false,
        title: norm.title || (prev && prev.title) || norm.id,
        time,
    };
}

function normalizePendingPermission(raw, now) {
    const norm = normalizePermission(raw);
    if (!norm) return null;
    const directory = norm.directory;
    if (!isStr(directory)) return null;
    const key = permissionKey("local", directory, norm.sessionID, norm.id);
    const summary = summarizePermission(norm);
    return {
        ...norm,
        key,
        kind: "permission",
        server: "local",
        directory,
        sessionId: norm.sessionID,
        requestId: norm.id,
        askedAt: isNum(raw.askedAt) ? raw.askedAt : isNum(raw.eventCreated) ? raw.eventCreated : now,
        summary: summary.summary,
        digest: norm.digest,
    };
}

function normalizePendingForm(raw, now) {
    const norm = normalizeForm(raw);
    if (!norm) return null;
    const directory = norm.directory;
    if (!isStr(directory)) return null;
    const key = formKey("local", directory, norm.sessionID, norm.id);
    const summary = summarizeForm(norm);
    return {
        ...norm,
        key,
        kind: "form",
        server: "local",
        directory,
        sessionId: norm.sessionID,
        formId: norm.id,
        requestId: norm.id,
        createdAt: isNum(raw.createdAt) ? raw.createdAt : isNum(raw.eventCreated) ? raw.eventCreated : now,
        summary: summary.summary,
        safeTitle: summary.fullTitle,
        fieldCount: summary.fieldCount,
        fieldLabels: summary.fullLabels,
        digest: norm.digest,
    };
}

function deriveLocation(event) {
    if (!isObj(event)) return "";
    const data = isObj(event.data) ? event.data : null;
    if (data && isObj(data.location) && isStr(data.location.directory)) return data.location.directory;
    if (data && isObj(data.form) && isObj(data.form.location) && isStr(data.form.location.directory)) return data.form.location.directory;
    if (data && isObj(data.eventLocation) && isStr(data.eventLocation.directory)) return data.eventLocation.directory;
    if (isStr(event.directory)) return event.directory;
    if (isObj(event.location) && isStr(event.location.directory)) return event.location.directory;
    return "";
}

function validateEvent(hostEvent) {
    if (!isObj(hostEvent) || !isStr(hostEvent.type)) {
        return { ok: false, kind: "malformed", type: "", message: "Malformed event envelope" };
    }
    const type = hostEvent.type;
    const serverId = hostEvent.serverId === undefined ? "local" : hostEvent.serverId;
    if (serverId !== "local") return { ok: true, kind: "remote", type };
    if (IGNORED_EVENTS[type] === true) return { ok: true, kind: "ignored", type };
    const data = isObj(hostEvent.data) ? hostEvent.data : null;
    const location = deriveLocation(hostEvent);
    const baseEvent = {
        type,
        serverId,
        location,
        at: data && isNum(data.eventCreated) ? data.eventCreated : undefined,
        name: data && isStr(data.name) ? data.name : undefined,
        data,
    };
    const bad = (sessionId, reason) => ({ ok: false, kind: "malformed", type, reason, location, sessionId: isStr(sessionId) ? sessionId : undefined });

    if (type === "session.status") {
        if (!data || !isStr(data.sessionID) || !isObj(data.status) || !isStr(data.status.type)) return bad(data && data.sessionID, "session.status shape");
        const status = normalizeStatus(data.status);
        if (!status) return bad(data.sessionID, "session.status type");
        if (status.type === "retry" && (!isNum(status.attempt) || typeof status.message !== "string" || !isNum(status.next))) {
            return bad(data.sessionID, "session.status retry shape");
        }
        return { ok: true, kind: type, event: { ...baseEvent, sessionId: data.sessionID, status, eventId: isStr(data.eventID) ? data.eventID : null, fingerprint: stableStringify({ type, sessionID: data.sessionID, status }) } };
    }
    if (type === "session.idle") {
        if (!data || !isStr(data.sessionID)) return bad(data && data.sessionID, "session.idle shape");
        return { ok: true, kind: type, event: { ...baseEvent, sessionId: data.sessionID, eventId: isStr(data.eventID) ? data.eventID : null, fingerprint: stableStringify({ type, sessionID: data.sessionID }) } };
    }
    if (type === "session.tool.input.started") {
        if (!data || !isStr(data.sessionID) || !isStr(data.id) || !isStr(data.name)) return bad(data && data.sessionID, "tool.input.started shape");
        return { ok: true, kind: type, event: { ...baseEvent, sessionId: data.sessionID, callId: data.id, toolName: data.name, eventId: null, fingerprint: stableStringify({ type, sessionID: data.sessionID, id: data.id, name: data.name }) } };
    }
    if (type === "session.tool.called" || type === "session.tool.success" || type === "session.tool.failed") {
        if (!data || !isStr(data.sessionID) || !isStr(data.id) || typeof data.executed !== "boolean") {
            return bad(data && data.sessionID, type + " shape");
        }
        if (data.assistantMessageID !== undefined && typeof data.assistantMessageID !== "string") return bad(data.sessionID, type + " assistantMessageID");
        if (type === "session.tool.called") {
            if (!isObj(data.input)) return bad(data.sessionID, "tool.called input");
        } else if (type === "session.tool.success") {
            if (!Array.isArray(data.content)) return bad(data.sessionID, "tool.success content");
        } else if (type === "session.tool.failed") {
            if (data.error === undefined || data.error === null) return bad(data.sessionID, "tool.failed error");
            if (data.content !== undefined && !Array.isArray(data.content)) return bad(data.sessionID, "tool.failed content");
        }
        if (data.metadata !== undefined && !isObj(data.metadata)) return bad(data.sessionID, type + " metadata");
        return {
            ok: true,
            kind: type,
            event: {
                ...baseEvent,
                sessionId: data.sessionID,
                assistantMessageId: data.assistantMessageID || "",
                callId: data.id,
                input: type === "session.tool.called" ? data.input : undefined,
                eventId: null,
                fingerprint: stableStringify({ type, sessionID: data.sessionID, id: data.id, executed: data.executed }),
            },
        };
    }
    if (type === "permission.asked") {
        if (!data || !isStr(data.id) || !isStr(data.sessionID) || !isStr(data.action)) return bad(data && data.sessionID, "permission.asked shape");
        if (!Array.isArray(data.resources) || data.resources.some((r) => typeof r !== "string")) return bad(data.sessionID, "permission.asked resources");
        if (data.save !== undefined && (!Array.isArray(data.save) || data.save.some((r) => typeof r !== "string"))) return bad(data.sessionID, "permission.asked save");
        if (data.metadata !== undefined && !isObj(data.metadata)) return bad(data.sessionID, "permission.asked metadata");
        if (data.source !== undefined) {
            if (!isObj(data.source) || typeof data.source.type !== "string" || typeof data.source.messageID !== "string" || typeof data.source.id !== "string") {
                return bad(data.sessionID, "permission.asked source");
            }
        }
        if (data.message !== undefined && typeof data.message !== "string") return bad(data.sessionID, "permission.asked message");
        const raw = {
            id: data.id,
            sessionID: data.sessionID,
            action: data.action,
            resources: data.resources.slice(),
            save: data.save ? data.save.slice() : undefined,
            metadata: data.metadata,
            source: data.source ? { type: data.source.type, messageID: data.source.messageID, id: data.source.id } : undefined,
            message: data.message,
            directory: location,
        };
        const perm = normalizePermission(raw);
        if (!perm) return bad(data.sessionID, "permission.asked normalize");
        return {
            ok: true,
            kind: type,
            event: {
                ...baseEvent,
                sessionId: data.sessionID,
                requestId: data.id,
                permission: perm,
                eventId: isStr(data.eventID) ? data.eventID : isNum(data.eventCreated) ? `t:${data.eventCreated}` : null,
                fingerprint: stableStringify({ type, sessionID: data.sessionID, id: data.id, action: data.action, resources: data.resources, save: data.save, metadata: data.metadata, message: data.message }),
            },
        };
    }
    if (type === "permission.replied") {
        if (!data || !isStr(data.sessionID) || !isStr(data.requestID) || !["once", "always", "reject"].includes(data.reply)) {
            return bad(data && data.sessionID, "permission.replied shape");
        }
        return {
            ok: true,
            kind: type,
            event: {
                ...baseEvent,
                sessionId: data.sessionID,
                requestId: data.requestID,
                reply: data.reply,
                eventId: isStr(data.eventID) ? data.eventID : isNum(data.eventCreated) ? `t:${data.eventCreated}` : null,
                fingerprint: stableStringify({ type, sessionID: data.sessionID, requestID: data.requestID, reply: data.reply }),
            },
        };
    }
    if (type === "form.created") {
        if (!data || !isObj(data.form) || !isStr(data.form.id) || !isStr(data.form.sessionID) || typeof data.form.title !== "string" || !Array.isArray(data.form.fields)) {
            return bad(data && data.form && data.form.sessionID, "form.created shape");
        }
        const raw = { ...data.form, directory: location };
        const form = normalizeForm(raw);
        if (!form) return bad(data.form.sessionID, "form.created normalize");
        return {
            ok: true,
            kind: type,
            event: {
                ...baseEvent,
                sessionId: data.form.sessionID,
                formId: data.form.id,
                form,
                eventId: isStr(data.eventID) ? data.eventID : isNum(data.eventCreated) ? `t:${data.eventCreated}` : null,
                fingerprint: stableStringify({ type, id: data.form.id, sessionID: data.form.sessionID, title: data.form.title, fields: data.form.fields }),
            },
        };
    }
    if (type === "form.replied") {
        if (!data || !isStr(data.id) || !isStr(data.sessionID) || !isObj(data.answer)) return bad(data && data.sessionID, "form.replied shape");
        return {
            ok: true,
            kind: type,
            event: {
                ...baseEvent,
                sessionId: data.sessionID,
                formId: data.id,
                eventId: isStr(data.eventID) ? data.eventID : isNum(data.eventCreated) ? `t:${data.eventCreated}` : null,
                fingerprint: stableStringify({ type, id: data.id, sessionID: data.sessionID, answer: data.answer }),
            },
        };
    }
    if (type === "form.cancelled") {
        if (!data || !isStr(data.id) || !isStr(data.sessionID)) return bad(data && data.sessionID, "form.cancelled shape");
        return {
            ok: true,
            kind: type,
            event: {
                ...baseEvent,
                sessionId: data.sessionID,
                formId: data.id,
                eventId: isStr(data.eventID) ? data.eventID : isNum(data.eventCreated) ? `t:${data.eventCreated}` : null,
                fingerprint: stableStringify({ type, id: data.id, sessionID: data.sessionID }),
            },
        };
    }
    const sessionId = data && isStr(data.sessionID) ? data.sessionID : undefined;
    return { ok: true, kind: "refresh", type, event: { ...baseEvent, sessionId, fingerprint: stableStringify({ type, sessionID: sessionId }) } };
}

function isDuplicateEvent(state, ev) {
    if (ev.eventId) {
        const token = `${ev.eventId}|${ev.type}`;
        return state.eventDedup.indexOf(token) >= 0;
    }
    return Boolean(ev.fingerprint && state.lastEventFingerprint === ev.fingerprint);
}

function ensureActivity(state, key) {
    if (!state.activity[key]) state.activity[key] = [];
    return state.activity;
}

function toolNameFromState(state, sessionId, callId) {
    const name = state.toolNames[`${sessionId}|${callId}`];
    return typeof name === "string" && name ? name : "";
}

function describeTool(name, input) {
    const rawName = typeof name === "string" ? name : "";
    const lower = rawName.toLowerCase();
    let verb = rawName ? rawName.charAt(0).toUpperCase() + rawName.slice(1) : "Tool";
    if (lower === "bash" || lower === "shell" || lower === "exec" || lower === "command") verb = "Shell";
    else if (lower === "read" || lower === "read_file") verb = "Read";
    else if (lower === "edit" || lower === "write" || lower === "patch" || lower === "apply_patch") verb = "Edit";
    else if (lower === "grep" || lower === "ripgrep") verb = "Find";
    else if (lower === "glob") verb = "Find files";
    else if (lower === "webfetch" || lower === "fetch") verb = "Fetch";
    else if (lower === "task" || lower === "agent") verb = "Agent";
    const obj = isObj(input) ? input : {};
    let detail = "";
    if (typeof obj.description === "string" && obj.description.trim()) detail = obj.description;
    else if (typeof obj.command === "string" && obj.command.trim()) detail = obj.command.split(/\r?\n/)[0];
    else if (typeof obj.filePath === "string" && obj.filePath) detail = obj.filePath.split(/[\\/]/).pop();
    else if (typeof obj.path === "string" && obj.path) detail = obj.path.split(/[\\/]/).pop();
    else if (typeof obj.pattern === "string" && obj.pattern) detail = obj.pattern;
    else if (typeof obj.query === "string" && obj.query) detail = obj.query;
    const line = singleLine(detail).trim();
    const cut = line.length > 72 ? line.slice(0, 71) + "…" : line;
    return cut ? `${verb} ${cut}` : verb;
}

function addOutboxNotification(state, spec, announce) {
    if (state.demo || state.preferences.quiet) return;
    state.outbox.push({ kind: "notify", ...spec });
    if (announce) state.outbox.push({ kind: "announce", message: announce, politeness: "polite" });
}

function maybeTerminalNotification(state, key, record, previous) {
    if (!record || !record.outcome) return;
    if (!state.initialized) {
        state.notifiedTerminal[key] = terminalSignature(record);
        return;
    }
    const signature = terminalSignature(record);
    if (!signature || state.notifiedTerminal[key] === signature) return;
    const observed =
        previous &&
        (previous.observedRunning ||
            (previous.status && (previous.status.type === "busy" || previous.status.type === "retry")) ||
            Object.values(state.pendingPermissions).some((p) => p.key.indexOf(sessionKey("local", previous.location.directory, previous.id)) === 0) ||
            Object.values(state.pendingForms).some((p) => p.key.indexOf(sessionKey("local", previous.location.directory, previous.id)) === 0));
    if (!observed) return;
    state.notifiedTerminal[key] = signature;
    const label = record.outcome === "succeeded" ? "succeeded" : record.outcome === "failed" ? "failed" : "interrupted";
    const project = projectName(record.location.directory);
    const title = `Run ${label}: ${project}`;
    const body = singleLine(record.title || record.id);
    addOutboxNotification(
        state,
        {
            id: "perch:terminal:" + digest(key + ":" + signature),
            title,
            body,
            sessionId: record.id,
            server: "local",
            variant: record.outcome === "failed" ? "error" : "default",
        },
        `Run ${label}: ${body}`
    );
}

function snapshotApply(state, action) {
    if (action.seq !== state.snapshotSeq) return state;
    const next = base(state);
    const wasInitialized = state.initialized;
    const now = isNum(action.now) ? action.now : state.now;
    next.now = now;
    const openKeys = Array.isArray(action.openKeys) ? action.openKeys : [];
    const sessions = {};
    const rawSessions = Array.isArray(action.sessions) ? action.sessions : [];
    for (const raw of rawSessions) {
        if (!raw) continue;
        const norm = normalizeSessionRecord(raw, now, null);
        if (!norm) continue;
        const prev = state.sessions[norm.key] || null;
        const merged = { ...norm };
        if (prev) {
            merged.observedRunning = norm.observedRunning || prev.observedRunning;
            merged.runningSince = norm.runningSince !== null && norm.runningSince !== undefined ? (isNum(prev.runningSince) && norm.runningSince === prev.runningSince ? prev.runningSince : norm.runningSince) : null;
            if (norm.outcome === prev.outcome && terminalSignature(norm) === terminalSignature(prev)) merged.completedElapsed = prev.completedElapsed;
            merged.open = prev.open || merged.open;
            if (prev.status && prev.status.type === "retry" && norm.status && norm.status.type === "busy") merged.status = prev.status;
        }
        if (openKeys.indexOf(norm.key) >= 0) merged.open = true;
        sessions[norm.key] = merged;
    }
    next.sessions = sessions;

    const permissions = {};
    const rawPermissions = Array.isArray(action.permissions) ? action.permissions : [];
    for (const raw of rawPermissions) {
        const item = normalizePendingPermission(raw, now);
        if (item) permissions[item.key] = item;
    }
    const forms = {};
    const rawForms = Array.isArray(action.forms) ? action.forms : [];
    for (const raw of rawForms) {
        const item = normalizePendingForm(raw, now);
        if (item) forms[item.key] = item;
    }
    next.pendingPermissions = permissions;
    next.pendingForms = forms;

    if (!wasInitialized) {
        next.notifiedPending = {};
        for (const key of Object.keys(permissions)) next.notifiedPending[key] = true;
        for (const key of Object.keys(forms)) next.notifiedPending[key] = true;
        next.notifiedTerminal = {};
        for (const key of Object.keys(sessions)) {
            if (sessions[key].outcome) next.notifiedTerminal[key] = terminalSignature(sessions[key]);
        }
        next.newPending = {};
    } else {
        const livePending = {};
        for (const key of Object.keys(state.notifiedPending)) {
            if (permissions[key] || forms[key]) livePending[key] = true;
        }
        for (const key of Object.keys(permissions)) {
            if (!livePending[key]) {
                livePending[key] = true;
                next.notifiedPending[key] = true;
                next.newPending[key] = true;
            }
        }
        for (const key of Object.keys(forms)) {
            if (!livePending[key]) {
                livePending[key] = true;
                next.notifiedPending[key] = true;
                next.newPending[key] = true;
            }
        }
        next.notifiedPending = livePending;
        for (const key of Object.keys(sessions)) {
            const rec = sessions[key];
            if (rec.outcome) maybeTerminalNotification(next, key, rec, state.sessions[key] || null);
            if (state.notifiedTerminal[key] && !rec.outcome) delete next.notifiedTerminal[key];
        }
    }

    next.refresh = { inventory: false, locations: {}, sessions: {} };
    next.connection = { ...next.connection, degraded: Array.isArray(action.degraded) ? action.degraded.slice() : [] };
    const review = state.ui.review;
    if (review) {
        const newItem = review.kind === "permission" ? permissions[review.key] : forms[review.key];
        if (!newItem) {
            next.ui.review = { ...review, status: review.status === "accepted" || review.status === "conflict" || review.status === "resolved" ? review.status : "resolved", message: "Resolved in OpenCode" };
        } else if (newItem.digest !== review.binding.digest) {
            next.ui.review = { ...review, status: "changed", message: "Request changed in OpenCode" };
        }
    }
    return next;
}

function snapshotDone(state, action) {
    if (action.seq !== state.snapshotSeq) return state;
    const next = base(state);
    const wasInitialized = state.initialized;
    next.initialized = true;
    next.now = isNum(action.now) ? action.now : state.now;
    const empty = Object.keys(next.sessions).length === 0 && Object.keys(next.pendingPermissions).length === 0 && Object.keys(next.pendingForms).length === 0 && next.pins.length === 0;
    const streamUp = action.streamUp !== false;
    next.streamUp = streamUp;
    next.connection = {
        ...next.connection,
        state: !streamUp ? "stale" : empty ? "empty" : "live",
        lastSync: next.now,
        detail: !streamUp ? "Event stream disconnected" : "",
        degraded: Array.isArray(action.degraded) ? action.degraded.slice() : next.connection.degraded,
    };
    if (!wasInitialized) {
        next.notifiedPending = {};
        for (const key of Object.keys(next.pendingPermissions)) next.notifiedPending[key] = true;
        for (const key of Object.keys(next.pendingForms)) next.notifiedPending[key] = true;
        next.notifiedTerminal = {};
        for (const key of Object.keys(next.sessions)) {
            if (next.sessions[key].outcome) next.notifiedTerminal[key] = terminalSignature(next.sessions[key]);
        }
        next.newPending = {};
    }
    return next;
}

function eventFingerprintOf(validated) {
    return validated && validated.event ? validated.event.fingerprint : "";
}

function applyEvent(state, action) {
    const validated = validateEvent(action.event);
    if (validated.ok && validated.kind === "ignored") return state;
    if (validated.ok && validated.kind === "remote") return state;
    if (!validated.ok) {
        const next = base(state);
        next.now = isNum(action.now) ? action.now : state.now;
        const evData = isObj(action.event && action.event.data) ? action.event.data : {};
        const loc = deriveLocation(action.event);
        const sid = isStr(validated.sessionId) ? validated.sessionId : isStr(evData.sessionID) ? evData.sessionID : undefined;
        addRefresh(next, { location: loc, sessionId: sid, sessionDirectory: loc, inventory: !loc && !sid });
        return next;
    }
    if (validated.kind === "refresh") {
        if (validated.event.fingerprint && state.lastEventFingerprint === validated.event.fingerprint) return state;
        const next = base(state);
        next.now = isNum(action.now) ? action.now : state.now;
        next.lastEventFingerprint = validated.event.fingerprint;
        const loc = validated.event.location;
        const sid = validated.event.sessionId;
        addRefresh(next, { location: loc, sessionId: sid, sessionDirectory: loc, inventory: validated.event.type.indexOf("session.created") === 0 });
        return next;
    }
    if (isDuplicateEvent(state, validated.event)) return state;
    const next = base(state);
    next.now = isNum(action.now) ? action.now : state.now;
    const ev = validated.event;
    if (ev.eventId) {
        const token = `${ev.eventId}|${ev.type}`;
        next.eventDedup = state.eventDedup.slice();
        next.eventDedup.push(token);
        if (next.eventDedup.length > EVENT_ID_LIMIT) next.eventDedup.splice(0, next.eventDedup.length - EVENT_ID_LIMIT);
    }
    next.lastEventFingerprint = ev.fingerprint || null;

    const reconcile = action.reconcile === true;
    if (ev.type === "session.status" || ev.type === "session.idle") {
        const rec = findSessionRecord(state, ev.sessionId, ev.location);
        if (!rec) {
            addRefresh(next, { location: ev.location, sessionId: ev.sessionId, sessionDirectory: ev.location, inventory: !ev.location });
            return next;
        }
        const key = rec.key;
        const updated = { ...rec };
        next.sessions = { ...state.sessions, [key]: updated };
        if (ev.type === "session.idle") {
            updated.status = { type: "idle" };
            updated.outcome = undefined;
            updated.runningSince = null;
            addRefresh(next, { location: updated.location.directory, sessionId: updated.id, sessionDirectory: updated.location.directory });
        } else if (ev.status.type === "busy") {
            updated.status = { type: "busy" };
            updated.outcome = undefined;
            updated.observedRunning = true;
            if (!isNum(updated.runningSince)) updated.runningSince = isNum(updated.time.busy) ? updated.time.busy : next.now;
            updated.completedElapsed = undefined;
        } else if (ev.status.type === "idle") {
            updated.status = { type: "idle" };
            updated.outcome = undefined;
            updated.runningSince = null;
            addRefresh(next, { location: updated.location.directory, sessionId: updated.id, sessionDirectory: updated.location.directory });
        } else if (ev.status.type === "retry") {
            updated.status = ev.status;
            updated.outcome = undefined;
            updated.observedRunning = true;
            if (!isNum(updated.runningSince)) updated.runningSince = isNum(updated.time.busy) ? updated.time.busy : next.now;
        } else {
            updated.status = { type: "unknown" };
        }
        if (reconcile) addRefresh(next, { location: updated.location.directory, sessionId: updated.id, sessionDirectory: updated.location.directory });
        return next;
    }

    if (ev.type === "session.tool.input.started") {
        const rec = findSessionRecord(state, ev.sessionId, ev.location);
        if (!rec) {
            addRefresh(next, { location: ev.location, sessionId: ev.sessionId, sessionDirectory: ev.location });
            return next;
        }
        const names = { ...state.toolNames };
        names[`${ev.sessionId}|${ev.callId}`] = ev.toolName;
        const keys = Object.keys(names);
        if (keys.length > TOOL_NAME_LIMIT) delete names[keys[0]];
        next.toolNames = names;
        if (reconcile) addRefresh(next, { location: rec.location.directory, sessionId: rec.id, sessionDirectory: rec.location.directory });
        return next;
    }

    if (ev.type === "session.tool.called" || ev.type === "session.tool.success" || ev.type === "session.tool.failed") {
        const rec = findSessionRecord(state, ev.sessionId, ev.location);
        if (!rec) {
            addRefresh(next, { location: ev.location, sessionId: ev.sessionId, sessionDirectory: ev.location });
            return next;
        }
        const at = isNum(ev.at) ? ev.at : next.now;
        const key = rec.key;
        const activity = (state.activity[key] || []).map((a) => ({ ...a }));
        const idx = activity.findIndex((a) => a.callId === ev.callId);
        const name = toolNameFromState(state, ev.sessionId, ev.callId);
        if (ev.type === "session.tool.called") {
            const summary = describeTool(name || ev.callId.slice(0, 12), ev.input);
            if (idx >= 0) {
                activity[idx] = { ...activity[idx], kind: "tool", status: "running", tool: name || activity[idx].tool, summary, startedAt: isNum(activity[idx].startedAt) ? activity[idx].startedAt : at, endedAt: undefined, durationMs: undefined };
            } else {
                activity.push({ callId: ev.callId, kind: "tool", status: "running", tool: name, summary, startedAt: at, endedAt: undefined, durationMs: undefined });
            }
        } else {
            const status = ev.type === "session.tool.success" ? "success" : "failed";
            if (idx >= 0) {
                const started = activity[idx].startedAt;
                const ended = isNum(ev.at) ? ev.at : next.now;
                activity[idx] = { ...activity[idx], status, endedAt: ended, durationMs: isNum(started) ? Math.max(0, ended - started) : undefined };
            } else {
                const ended = isNum(ev.at) ? ev.at : next.now;
                activity.push({ callId: ev.callId, kind: "tool", status, tool: name, summary: describeTool(name || ev.callId.slice(0, 12), {}), startedAt: undefined, endedAt: ended, durationMs: undefined });
            }
            delete next.toolNames[`${ev.sessionId}|${ev.callId}`];
        }
        if (activity.length > ACTIVITY_LIMIT) activity.splice(0, activity.length - ACTIVITY_LIMIT);
        next.activity = { ...state.activity, [key]: activity };
        if (reconcile) addRefresh(next, { location: rec.location.directory, sessionId: rec.id, sessionDirectory: rec.location.directory });
        return next;
    }

    if (ev.type === "permission.asked") {
        const rec = findSessionRecord(state, ev.sessionId, ev.location);
        const directory = ev.location || (rec ? rec.location.directory : "");
        if (!isStr(directory)) {
            addRefresh(next, { sessionId: ev.sessionId, inventory: true });
            return next;
        }
        const raw = { ...ev.permission, directory };
        const item = normalizePendingPermission({ ...raw, eventCreated: ev.at }, next.now);
        if (!item) {
            addRefresh(next, { location: directory, sessionId: ev.sessionId, sessionDirectory: directory });
            return next;
        }
        next.pendingPermissions = { ...state.pendingPermissions, [item.key]: item };
        if (!state.pendingPermissions[item.key] && next.initialized && !next.notifiedPending[item.key]) {
            next.newPending = { ...state.newPending, [item.key]: true };
        }
        if (reconcile || !rec) addRefresh(next, { location: directory, sessionId: ev.sessionId, sessionDirectory: directory });
        const review = state.ui.review;
        if (review && review.key === item.key && review.binding.digest !== item.digest) {
            next.ui.review = { ...review, status: "changed", message: "Request changed in OpenCode" };
        }
        return next;
    }

    if (ev.type === "permission.replied") {
        let removedKey = "";
        let directory = ev.location;
        for (const key of Object.keys(state.pendingPermissions)) {
            const item = state.pendingPermissions[key];
            if (item.sessionId === ev.sessionId && item.requestId === ev.requestId) {
                removedKey = key;
                directory = item.directory || directory;
                break;
            }
        }
        if (removedKey) {
            const perms = { ...state.pendingPermissions };
            delete perms[removedKey];
            next.pendingPermissions = perms;
            const notified = { ...state.notifiedPending };
            delete notified[removedKey];
            next.notifiedPending = notified;
            const newPending = { ...state.newPending };
            delete newPending[removedKey];
            next.newPending = newPending;
            const review = state.ui.review;
            if (review && review.key === removedKey && review.status !== "accepted" && review.status !== "conflict") {
                next.ui.review = { ...review, status: "resolved", message: "Resolved in OpenCode" };
            }
            if (directory || reconcile) addRefresh(next, { location: directory, sessionId: ev.sessionId, sessionDirectory: directory });
        } else if (reconcile && directory) {
            addRefresh(next, { location: directory });
        }
        return next;
    }

    if (ev.type === "form.created") {
        const rec = findSessionRecord(state, ev.sessionId, ev.location);
        const directory = ev.location || (rec ? rec.location.directory : "");
        if (!isStr(directory)) {
            addRefresh(next, { sessionId: ev.sessionId, inventory: true });
            return next;
        }
        const item = normalizePendingForm({ ...ev.form, directory, eventCreated: ev.at }, next.now);
        if (!item) {
            addRefresh(next, { location: directory, sessionId: ev.sessionId, sessionDirectory: directory });
            return next;
        }
        next.pendingForms = { ...state.pendingForms, [item.key]: item };
        if (!state.pendingForms[item.key] && next.initialized && !next.notifiedPending[item.key]) {
            next.newPending = { ...state.newPending, [item.key]: true };
        }
        if (reconcile || !rec) addRefresh(next, { location: directory, sessionId: ev.sessionId, sessionDirectory: directory });
        const review = state.ui.review;
        if (review && review.key === item.key && review.binding.digest !== item.digest) {
            next.ui.review = { ...review, status: "changed", message: "Question changed in OpenCode" };
        }
        return next;
    }

    if (ev.type === "form.replied" || ev.type === "form.cancelled") {
        let removedKey = "";
        let directory = ev.location;
        for (const key of Object.keys(state.pendingForms)) {
            const item = state.pendingForms[key];
            if (item.sessionId === ev.sessionId && item.formId === ev.formId) {
                removedKey = key;
                directory = item.directory || directory;
                break;
            }
        }
        if (removedKey) {
            const forms = { ...state.pendingForms };
            delete forms[removedKey];
            next.pendingForms = forms;
            const notified = { ...state.notifiedPending };
            delete notified[removedKey];
            next.notifiedPending = notified;
            const newPending = { ...state.newPending };
            delete newPending[removedKey];
            next.newPending = newPending;
            const review = state.ui.review;
            if (review && review.key === removedKey) next.ui.review = { ...review, status: "resolved", message: "Resolved in OpenCode" };
            if (directory || reconcile) addRefresh(next, { location: directory, sessionId: ev.sessionId, sessionDirectory: directory });
        } else if (reconcile && directory) {
            addRefresh(next, { location: directory });
        }
        return next;
    }
    return next;
}

function sessionUpsert(state, action) {
    if (action.generation !== undefined && action.generation !== state.generation) return state;
    const now = isNum(action.now) ? action.now : state.now;
    const norm = normalizeSession(action.session);
    if (!norm) return state;
    const key = sessionKey("local", norm.location.directory, norm.id);
    const prev = state.sessions[key] || null;
    const merged = normalizeSessionRecord(action.session, now, prev);
    if (!merged) return state;
    const next = base(state);
    next.now = now;
    if (prev) {
        merged.open = prev.open;
        merged.observedRunning = merged.observedRunning || prev.observedRunning;
    }
    next.sessions = { ...state.sessions, [key]: merged };
    next.connection = { ...next.connection };
    maybeTerminalNotification(next, key, merged, prev);
    const review = state.ui.review;
    if (review && action.reconcile === true) {
        const ownerKey = sessionKey("local", merged.location.directory, merged.id);
        if (review.binding.owner === merged.id && review.binding.location === merged.location.directory) {
            addRefresh(next, { location: merged.location.directory, sessionId: merged.id, sessionDirectory: merged.location.directory });
            void ownerKey;
        }
    }
    return next;
}

function flushNotifications(state, action) {
    const keys = Object.keys(state.newPending);
    if (keys.length === 0) return state;
    const next = base(state);
    next.now = isNum(action.now) ? action.now : state.now;
    const notified = { ...state.notifiedPending };
    const newPending = { ...state.newPending };
    const items = [];
    for (const key of keys) {
        const item = state.pendingPermissions[key] || state.pendingForms[key];
        delete newPending[key];
        if (!item) continue;
        notified[key] = true;
        items.push(item);
    }
    next.notifiedPending = notified;
    next.newPending = newPending;
    if (items.length === 0) return next;
    if (state.demo || state.preferences.quiet) return next;
    const first = items[0];
    const owner = findSessionRecord(state, first.sessionId, first.directory);
    if (items.length === 1) {
        const project = projectName(first.directory);
        const title = `Review needed: ${project}`;
        const summary = first.kind === "form" ? first.summary : first.summary;
        const body = owner ? `${singleLine(owner.title || owner.id)} — ${summary}` : summary;
        addOutboxNotification(
            next,
            {
                id: "perch:pending:" + digest(first.key),
                title,
                body,
                sessionId: first.sessionId,
                server: "local",
                variant: "default",
            },
            `${title}. ${summary}`
        );
    } else {
        const projects = [];
        for (const item of items) {
            const p = projectName(item.directory);
            if (projects.indexOf(p) < 0) projects.push(p);
        }
        const title = `${items.length} requests need review`;
        const body = projects.slice(0, 3).join(", ") + (projects.length > 3 ? "…" : "");
        addOutboxNotification(
            next,
            {
                id: "perch:pending:" + digest(keys.slice().sort().join("|")),
                title,
                body,
                server: "local",
                variant: "default",
            },
            `${title}: ${body}`
        );
    }
    return next;
}

function selectPendingItems(state) {
    const items = [];
    const sessions = state.sessions;
    function ownerInfo(sessionId, directory) {
        const rec = findSessionRecord(state, sessionId, directory);
        let root = rec;
        const seen = {};
        while (root && root.parentId && !seen[root.key]) {
            seen[root.key] = true;
            const parent = findSessionRecord(state, root.parentId, root.location.directory);
            if (!parent) break;
            root = parent;
        }
        return {
            sessionTitle: rec ? rec.title || rec.id : sessionId,
            rootKey: root ? root.key : rec ? rec.key : null,
            rootTitle: root ? root.title || root.id : sessionId,
            project: singleLine(projectName(directory)),
            childLabel: root && rec && root.key !== rec.key ? rec.title || rec.id : null,
        };
    }
    for (const key of Object.keys(state.pendingPermissions)) {
        const p = state.pendingPermissions[key];
        const info = ownerInfo(p.sessionId, p.directory);
        items.push({
            ...p,
            kind: "permission",
            requestId: p.requestId,
            ...info,
            fullTarget: summarizePermission(p),
        });
    }
    for (const key of Object.keys(state.pendingForms)) {
        const f = state.pendingForms[key];
        const info = ownerInfo(f.sessionId, f.directory);
        items.push({
            ...f,
            kind: "form",
            requestId: f.formId,
            ...info,
            fullTarget: summarizeForm(f),
        });
    }
    items.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return items;
}

function selectRows(state) {
    let sessions = state.sessions;
    // Synthetic rows keep unpinned pending items visible even before their owner detail arrives.
    const missingPending = {};
    const pendingAll = selectPendingItems(state);
    for (const item of pendingAll) {
        if (!findSessionRecord(state, item.sessionId, item.directory)) {
            const key = sessionKey("local", item.directory, item.sessionId);
            missingPending[key] = {
                key,
                id: item.sessionId,
                server: "local",
                directory: item.directory,
                location: { directory: item.directory },
                parentId: undefined,
                projectId: "",
                agent: undefined,
                model: undefined,
                title: item.sessionId,
                cost: 0,
                outcome: undefined,
                status: { type: "idle" },
                time: { created: item.askedAt || state.now, updated: item.askedAt || state.now },
                archived: false,
                open: false,
                observedRunning: false,
                runningSince: null,
            };
        }
    }
    if (Object.keys(missingPending).length) sessions = { ...sessions, ...missingPending };
    const recs = Object.keys(sessions).map((k) => sessions[k]);
    const byKey = {};
    for (const rec of recs) byKey[rec.key] = rec;
    function parentOf(rec) {
        if (!rec.parentId) return null;
        const sameDir = byKey[sessionKey("local", rec.location.directory, rec.parentId)];
        if (sameDir) return sameDir;
        for (const other of recs) {
            if (other.id === rec.parentId) return other;
        }
        return null;
    }
    function rootOf(rec) {
        let cur = rec;
        const seen = {};
        while (cur && cur.parentId && !seen[cur.key]) {
            seen[cur.key] = true;
            const parent = parentOf(cur);
            if (!parent) break;
            cur = parent;
        }
        return cur;
    }
    const groups = {};
    for (const rec of recs) {
        const root = rootOf(rec);
        if (!groups[root.key]) groups[root.key] = { root, members: {} };
        groups[root.key].members[rec.key] = rec;
    }
    const pendingByOwner = {};
    for (const item of pendingAll) {
        const ownerKey = sessionKey("local", item.directory, item.sessionId);
        if (!pendingByOwner[ownerKey]) pendingByOwner[ownerKey] = [];
        pendingByOwner[ownerKey].push(item);
    }
    const pinIndex = {};
    state.pins.forEach((pin, index) => {
        pinIndex[sessionKey(pin.server || "local", pin.directory, pin.sessionId)] = index;
    });
    const rows = [];
    for (const rootKey of Object.keys(groups)) {
        const group = groups[rootKey];
        const root = group.root;
        const members = Object.keys(group.members).map((k) => group.members[k]);
        const memberPending = [];
        let pinned = false;
        let pinOrder = Number.MAX_SAFE_INTEGER;
        let isOpen = false;
        for (const rec of members) {
            const items = pendingByOwner[rec.key] || [];
            for (const item of items) memberPending.push(item);
            if (pinIndex[rec.key] !== undefined) {
                pinned = true;
                if (pinIndex[rec.key] < pinOrder) pinOrder = pinIndex[rec.key];
            }
            if (rec.open) isOpen = true;
        }
        memberPending.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
        let runningMember = null;
        let retryMember = null;
        let failed = false;
        let interrupted = false;
        let completed = false;
        let runningSince = null;
        let completedElapsed = undefined;
        let latestActivity = null;
        let lastRun = 0;
        for (const rec of members) {
            // Viewing an old tab can bump updated without running a turn.
            const t = rec.time || {};
            const end = t.idle || t.busy || (rec.outcome ? t.updated : t.created);
            lastRun = Math.max(lastRun, end || 0);
            if (rec.status && rec.status.type === "busy" && !runningMember) runningMember = rec;
            if (rec.status && rec.status.type === "retry" && !retryMember) retryMember = rec;
            if (rec.outcome === "failed") failed = true;
            if (rec.outcome === "interrupted") interrupted = true;
            if (rec.outcome === "succeeded") completed = true;
            if (isNum(rec.runningSince) && (runningSince === null || rec.runningSince < runningSince)) runningSince = rec.runningSince;
            if (isNum(rec.completedElapsed)) completedElapsed = completedElapsed === undefined ? rec.completedElapsed : Math.max(completedElapsed, rec.completedElapsed);
            const acts = state.activity[rec.key] || [];
            const lastAct = acts.length ? acts[acts.length - 1] : null;
            if (lastAct && (!latestActivity || (lastAct.endedAt || lastAct.startedAt || 0) >= (latestActivity.endedAt || latestActivity.startedAt || 0))) {
                latestActivity = lastAct;
            }
        }
        let rowState = "unknown";
        if (memberPending.length > 0) rowState = "pending";
        else if (runningMember) rowState = "running";
        else if (retryMember) rowState = "retrying";
        else if (failed) rowState = "failed";
        else if (interrupted) rowState = "interrupted";
        else if (completed) rowState = "completed";
        else if (members.some((m) => m.status && m.status.type === "idle")) rowState = "idle";
        if (latestActivity) lastRun = Math.max(lastRun, latestActivity.endedAt || latestActivity.startedAt || 0);
        if (!memberPending.length && !runningMember && !retryMember && !pinned && lastRun < state.now - RECENT_MS) continue;
        if (root.archived) {
            if (memberPending.length === 0) continue;
        } else if (memberPending.length === 0 && !runningMember && !retryMember && !failed && !interrupted && !completed && !pinned && !isOpen && !members.some((m) => m.observedRunning)) {
            continue;
        }
        let activityText = STATE_LABEL[rowState];
        let statusText = "";
        if (rowState === "pending") {
            const first = memberPending[0];
            activityText = first.kind === "form" ? first.summary : first.summary;
        } else if (rowState === "running") {
            activityText = latestActivity ? latestActivity.summary : "Running";
        } else if (rowState === "retrying") {
            statusText = `Retry ${retryMember.status.attempt}: ${singleLine(retryMember.status.message)}`;
            activityText = statusText;
        } else if (rowState === "failed") activityText = "Build failed";
        else if (rowState === "interrupted") activityText = "Interrupted";
        else if (rowState === "completed") activityText = "Completed";
        let elapsedMs;
        if (rowState === "running" || rowState === "retrying") {
            if (isNum(runningSince)) elapsedMs = Math.max(0, state.now - runningSince);
        } else if (rowState === "completed" || rowState === "failed" || rowState === "interrupted") {
            elapsedMs = completedElapsed;
        }
        const firstPending = memberPending[0];
        let childLabel = null;
        if (firstPending) {
            const ownerRec = findSessionRecord(state, firstPending.sessionId, firstPending.directory);
            if (ownerRec && ownerRec.key !== root.key) childLabel = ownerRec.title || ownerRec.id;
        } else {
            for (const rec of members) {
                if (rec.key !== root.key && rec.status && (rec.status.type === "busy" || rec.status.type === "retry")) {
                    childLabel = rec.title || rec.id;
                    break;
                }
            }
        }
        let groupRank = 3;
        if (rowState === "pending") groupRank = 0;
        else if (rowState === "running" || rowState === "retrying") groupRank = 1;
        else if (pinned) groupRank = 2;
        const row = {
            key: root.key,
            sessionId: root.id,
            directory: root.location.directory,
            project: singleLine(projectName(root.location.directory)),
            title: singleLine(root.title || root.id),
            fullTitle: safeText(root.title || root.id),
            modelLabel: root.model ? singleLine(root.model.id + (root.model.variant ? " · " + root.model.variant : "")) : "",
            session: root,
            state: rowState,
            stateLabel: STATE_LABEL[rowState],
            glyph: GLYPH[rowState],
            activityText,
            statusText,
            elapsedMs,
            runningSince: isNum(runningSince) ? runningSince : undefined,
            pending: memberPending,
            childLabel: childLabel ? singleLine(childLabel) : null,
            fullChildLabel: childLabel ? safeText(childLabel) : null,
            pinned,
            pinOrder,
            isOpen,
            updated: lastRun,
            groupRank,
            activities: state.activity[root.key] || [],
        };
        rows.push(row);
    }
    rows.sort((a, b) => {
        if (a.groupRank !== b.groupRank) return a.groupRank - b.groupRank;
        if (a.groupRank === 2) {
            if (a.pinOrder !== b.pinOrder) return a.pinOrder - b.pinOrder;
            return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
        }
        if (a.groupRank === 3) {
            if (a.updated !== b.updated) return b.updated - a.updated;
            return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
        }
        return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    });
    let frozen = state.ui.frozenOrder;
    if (Array.isArray(frozen) && frozen.length) {
        const index = {};
        frozen.forEach((key, i) => {
            index[key] = i;
        });
        rows.sort((a, b) => {
            const ai = index[a.key];
            const bi = index[b.key];
            if (ai !== undefined && bi !== undefined) return ai - bi;
            if (ai !== undefined) return -1;
            if (bi !== undefined) return 1;
            return 0;
        });
    }
    return rows;
}

function selectHeader(state) {
    const rows = selectRows(state);
    const pendingCount = Object.keys(state.pendingPermissions).length + Object.keys(state.pendingForms).length;
    return {
        running: rows.filter((r) => r.state === "running").length,
        retrying: rows.filter((r) => r.state === "retrying").length,
        review: pendingCount,
        pending: pendingCount,
        idle: rows.filter((r) => r.state === "idle").length,
        failed: rows.filter((r) => r.state === "failed" || r.state === "interrupted").length,
        completed: rows.filter((r) => r.state === "completed").length,
        marks: rows.slice(0, 5).map((r) => ({ key: r.key, glyph: r.glyph, state: r.state, label: `${r.project}: ${r.stateLabel}` })),
    };
}

function selectBadge(state) {
    return Object.keys(state.pendingPermissions).length + Object.keys(state.pendingForms).length;
}

function selectReview(state) {
    const review = state.ui.review;
    if (!review) return null;
    const items = selectPendingItems(state);
    let index = -1;
    for (let i = 0; i < items.length; i += 1) {
        if (items[i].key === review.key) {
            index = i;
            break;
        }
    }
    const current = index >= 0 ? items[index] : null;
    return {
        ...review,
        index: index >= 0 ? index : null,
        total: items.length,
        current,
    };
}

function selectRunDetail(state, key) {
    const rec = state.sessions[key];
    if (!rec) return null;
    const rows = selectRows(state);
    const row = rows.find((r) => r.key === key) || null;
    const all = state.activity[key] || [];
    return {
        key,
        session: rec,
        row,
        activities: all.slice(-5),
        allActivities: all,
    };
}

function selectEmptyState(state) {
    if (state.demo) return null;
    const conn = state.connection.state;
    if (conn === "unauthorized") {
        return { kind: "unauthorized", title: "OpenCode needs authorization", detail: "Sign in to OpenCode, then retry.", canRetry: true };
    }
    if (conn === "unavailable") {
        return { kind: "unavailable", title: "OpenCode service unavailable", detail: "Start OpenCode's background service, then retry.", canRetry: true };
    }
    if (conn === "malformed") {
        return { kind: "malformed", title: "Unexpected response from OpenCode", detail: "The service answered with data Perch could not read. Retry or update OpenCode.", canRetry: true };
    }
    if (conn === "connecting") {
        return { kind: "connecting", title: "Connecting to OpenCode…", detail: "Loading local sessions.", canRetry: false };
    }
    if (conn === "stale") {
        return null;
    }
    const rows = selectRows(state);
    const pending = selectBadge(state);
    if ((conn === "live" || conn === "empty") && rows.length === 0 && pending === 0) {
        return { kind: "empty", title: "No recent runs", detail: "Showing the last 2 hours. Pin a session to keep it here.", canRetry: true };
    }
    return null;
}

function canWrite(state) {
    return !state.demo && state.initialized && state.connection.state === "live" && state.streamUp !== false;
}

function normalizePins(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seen = {};
    for (const item of raw) {
        if (!isObj(item) || !isStr(item.directory) || !isStr(item.sessionId)) continue;
        const server = isStr(item.server) ? item.server : "local";
        if (server !== "local") continue;
        const key = sessionKey(server, item.directory, item.sessionId);
        if (seen[key]) continue;
        seen[key] = true;
        out.push({ server, directory: item.directory, sessionId: item.sessionId });
        if (out.length >= PIN_LIMIT) break;
    }
    return out;
}

function isPrefName(name) {
    return PREF_NAMES.indexOf(name) >= 0;
}

function normalizePreferences(raw) {
    const out = { quiet: false, compact: false };
    if (isObj(raw)) {
        for (const name of PREF_NAMES) {
            if (typeof raw[name] === "boolean") out[name] = raw[name];
        }
    }
    return out;
}

function createDemoState(now, preferences, pins) {
    const s = createInitialState(now);
    s.preferences = normalizePreferences(preferences);
    s.pins = normalizePins(pins);
    s.demo = true;
    s.initialized = true;
    s.connection = { state: "demo", lastSync: now, detail: "", degraded: [] };
    const dirs = ["C:\\Demo\\Billing API", "C:\\Demo\\Search", "C:\\Demo\\Tax rounding", "C:\\Demo\\Importer", "C:\\Demo\\Docs"];
    const rawSessions = [
        { id: "demo_billing", projectID: "demo1", title: "Billing API", agent: "build", model: { providerID: "demo", id: "model-a" }, location: { directory: dirs[0] }, time: { created: now - 120000, updated: now, busy: now - 9000 }, status: { type: "busy" }, outcome: undefined },
        { id: "demo_search", projectID: "demo2", title: "Search", agent: "build", model: { providerID: "demo", id: "model-b" }, location: { directory: dirs[1] }, time: { created: now - 200000, updated: now, busy: now - 81000 }, status: { type: "busy" }, outcome: undefined },
        { id: "demo_tax", projectID: "demo3", title: "Tax rounding", agent: "build", model: { providerID: "demo", id: "model-a" }, location: { directory: dirs[2] }, time: { created: now - 300000, updated: now - 30000, idle: now - 30000 }, status: { type: "idle" }, outcome: undefined },
        { id: "demo_importer", projectID: "demo4", title: "Importer", agent: "build", model: { providerID: "demo", id: "model-b" }, location: { directory: dirs[3] }, time: { created: now - 400000, updated: now - 12000, busy: now - 24000, idle: now - 12000 }, status: { type: "idle" }, outcome: "failed" },
        { id: "demo_docs", projectID: "demo5", title: "Docs", agent: "build", model: { providerID: "demo", id: "model-a" }, location: { directory: dirs[4] }, time: { created: now - 500000, updated: now - 60000 }, status: { type: "idle" }, outcome: undefined, open: true },
    ];
    for (const raw of rawSessions) {
        const rec = normalizeSessionRecord(raw, now, null);
        rec.open = raw.open === true;
        s.sessions[rec.key] = rec;
    }
    const demoPermission = normalizePermission({
        id: "demo_perm",
        sessionID: "demo_tax",
        action: "shell",
        resources: ["npm test -- invoice"],
        message: "Run command in billing/",
        metadata: { command: "npm test -- invoice", cwd: "billing/" },
        directory: dirs[2],
    });
    const item = normalizePendingPermission({ ...demoPermission, directory: dirs[2], eventCreated: now - 1000 }, now);
    s.pendingPermissions[item.key] = item;
    s.notifiedPending[item.key] = true;
    s.activity[sessionKey("local", dirs[0], "demo_billing")] = [
        { callId: "demo_c1", kind: "tool", status: "success", tool: "read", summary: "Read 12 files", startedAt: now - 8000, endedAt: now - 1000, durationMs: 7000 },
        { callId: "demo_c2", kind: "tool", status: "running", tool: "bash", summary: "Shell npm test", startedAt: now - 900, endedAt: undefined, durationMs: undefined },
    ];
    s.activity[sessionKey("local", dirs[1], "demo_search")] = [
        { callId: "demo_c3", kind: "tool", status: "success", tool: "grep", summary: "Find 4 call sites", startedAt: now - 9000, endedAt: now - 7000, durationMs: 2000 },
    ];
    return s;
}

function reduce(state, action) {
    if (!action || typeof action.type !== "string") return state;
    const type = action.type;
    if (type === "SNAPSHOT_BEGIN") {
        const next = base(state);
        const reconnect = action.reconnect === true || action.generation === undefined || action.generation === state.generation;
        next.generation = action.generation !== undefined ? action.generation : state.generation;
        next.snapshotSeq = action.seq !== undefined ? action.seq : action.generation !== undefined ? action.generation : state.snapshotSeq + 1;
        next.now = isNum(action.now) ? action.now : state.now;
        next.connection = { ...next.connection };
        if (!state.initialized) next.connection.state = "connecting";
        else if (reconnect) next.connection.state = "stale";
        let review = state.ui.review;
        if (review && review.binding.generation !== next.generation) {
            next.ui.review = { ...review, status: "stale", message: "Connection refreshed. Review this request again." };
        }
        return next;
    }
    if (type === "SNAPSHOT_APPLY") return snapshotApply(state, action);
    if (type === "SNAPSHOT_DONE") return snapshotDone(state, action);
    if (type === "SNAPSHOT_ERROR") {
        if (action.seq !== undefined && action.seq !== state.snapshotSeq) return state;
        const next = base(state);
        next.now = isNum(action.now) ? action.now : state.now;
        const kind = ["unavailable", "unauthorized", "malformed"].includes(action.kind) ? action.kind : "unavailable";
        next.connection = { ...next.connection, state: state.initialized && kind === "unavailable" ? "stale" : kind, detail: typeof action.message === "string" ? action.message : kind };
        return next;
    }
    if (type === "STREAM_DOWN") {
        if (state.demo) return state;
        const next = base(state);
        next.now = isNum(action.now) ? action.now : state.now;
        next.streamUp = false;
        next.connection = { ...next.connection, state: state.initialized ? "stale" : "unavailable", detail: "Event stream disconnected" };
        return next;
    }
    if (type === "STREAM_UP") {
        const next = base(state);
        next.now = isNum(action.now) ? action.now : state.now;
        next.streamUp = true;
        return next;
    }
    if (type === "TICK") {
        const next = base(state);
        next.now = isNum(action.now) ? action.now : state.now;
        return next;
    }
    if (type === "EVENT") return applyEvent(state, action);
    if (type === "SESSION_UPSERT") return sessionUpsert(state, action);
    if (type === "FLUSH_NOTIFICATIONS") return flushNotifications(state, action);
    if (type === "OUTBOX_CLEAR") {
        const count = isNum(action.count) && action.count > 0 ? action.count : state.outbox.length;
        const next = base(state);
        next.outbox = state.outbox.slice(count);
        return next;
    }
    if (type === "SET_PREFERENCE") {
        if (!PREF_NAMES.includes(action.name) || typeof action.value !== "boolean") return state;
        if (state.preferences[action.name] === action.value) return state;
        const next = base(state);
        next.preferences[action.name] = action.value;
        return next;
    }
    if (type === "PIN_SET") {
        const pins = normalizePins(action.pins);
        const next = base(state);
        next.pins = pins;
        return next;
    }
    if (type === "SET_DEMO") {
        if (action.enabled === true) return createDemoState(isNum(action.now) ? action.now : state.now, state.preferences, state.pins);
        if (!state.demo) return state;
        const next = createInitialState(isNum(action.now) ? action.now : state.now);
        next.preferences = { ...state.preferences };
        next.pins = state.pins.slice();
        return next;
    }
    if (type === "PICKER_STATE") {
        const patch = isObj(action.patch) ? action.patch : {};
        const next = base(state);
        next.ui.picker = { ...next.ui.picker, ...patch };
        if (Array.isArray(patch.items)) next.ui.picker.items = patch.items.slice();
        return next;
    }
    if (type === "OPEN_PICKER") {
        const next = base(state);
        if (state.ui.level === "overview") next.ui.returnLevel = "overview";
        next.ui.level = "picker";
        next.ui.frozenOrder = state.ui.frozenOrder || selectRows(state).map((r) => r.key);
        next.ui.picker = { ...next.ui.picker, loading: false, error: null };
        next.ui.linkNotice = null;
        return next;
    }
    if (type === "OPEN_SESSION") {
        if (!state.sessions[action.key]) return state;
        const next = base(state);
        next.ui.level = "run";
        next.ui.returnLevel = "overview";
        next.ui.selectedSessionKey = action.key;
        next.ui.frozenOrder = state.ui.frozenOrder || selectRows(state).map((r) => r.key);
        next.ui.linkNotice = null;
        next.ui.notice = null;
        return next;
    }
    if (type === "REVIEW_OPEN") {
        const items = selectPendingItems(state);
        const item = items.find((x) => x.key === action.key);
        if (!item) return state;
        const binding = {
            generation: state.generation,
            location: item.directory,
            owner: item.sessionId,
            requestId: item.requestId,
            digest: item.digest,
        };
        const next = base(state);
        if (state.ui.level !== "review") {
            next.ui.returnLevel = state.ui.level === "overview" ? "overview" : state.ui.level;
        }
        next.ui.level = "review";
        next.ui.frozenOrder = state.ui.frozenOrder || selectRows(state).map((r) => r.key);
        next.ui.review = {
            key: item.key,
            kind: item.kind,
            binding,
            item: {
                ...item,
                fullTarget: item.kind === "permission" ? summarizePermission(item) : summarizeForm(item),
            },
            status: "ready",
            decision: null,
            message: "",
        };
        next.ui.linkNotice = null;
        return next;
    }
    if (type === "REVIEW_NEXT") {
        if (!state.ui.review) return state;
        const items = selectPendingItems(state);
        if (items.length < 2) return state;
        let idx = items.findIndex((x) => x.key === state.ui.review.key);
        const nextItem = items[(idx + 1 + items.length) % items.length];
        const next = reduce(state, { type: "REVIEW_OPEN", key: nextItem.key, now: action.now });
        if (next.ui.review) next.ui.returnLevel = state.ui.returnLevel;
        return next;
    }
    if (type === "REVIEW_BACK" || type === "BACK") {
        if (state.ui.level === "overview") return state;
        const next = base(state);
        if (state.ui.level === "review") {
            next.ui.review = null;
            const ret = state.ui.returnLevel && state.ui.returnLevel !== "review" ? state.ui.returnLevel : "overview";
            next.ui.level = ret;
            if (ret === "overview") next.ui.frozenOrder = null;
            if (ret === "overview") next.ui.selectedSessionKey = null;
            return next;
        }
        if (state.ui.level === "picker" || state.ui.level === "run") {
            next.ui.level = "overview";
            next.ui.selectedSessionKey = null;
            next.ui.frozenOrder = null;
            next.ui.notice = null;
            next.ui.linkNotice = null;
            return next;
        }
        return state;
    }
    if (type === "REVIEW_LOCK") {
        const review = state.ui.review;
        if (!review || review.kind !== "permission" || review.status !== "ready") return state;
        if (action.key !== review.key) return state;
        const b = action.binding;
        if (!isObj(b) || b.digest !== review.binding.digest || b.generation !== review.binding.generation || b.location !== review.binding.location || b.owner !== review.binding.owner || b.requestId !== review.binding.requestId) return state;
        if (!ALLOWED_DECISIONS.includes(action.decision)) return state;
        const next = base(state);
        next.ui.review = { ...review, status: "checking", decision: action.decision };
        return next;
    }
    if (type === "REVIEW_STATUS") {
        const review = state.ui.review;
        if (!review || typeof action.status !== "string") return state;
        const next = base(state);
        next.ui.review = { ...review, status: action.status };
        return next;
    }
    if (type === "REVIEW_RESULT") {
        const review = state.ui.review;
        if (!review || action.key !== review.key) return state;
        const b = action.binding;
        if (!isObj(b) || b.digest !== review.binding.digest || b.generation !== review.binding.generation || b.location !== review.binding.location || b.owner !== review.binding.owner || b.requestId !== review.binding.requestId) return state;
        const next = base(state);
        const status = action.kind === "accepted" ? "accepted" : action.kind === "conflict" ? "conflict" : action.kind === "resolved" ? "resolved" : action.kind === "changed" ? "changed" : action.kind === "stale" ? "stale" : action.kind === "refused" ? "refused" : action.kind === "unavailable" ? "unavailable" : "unknown";
        next.ui.review = { ...review, status, decision: action.decision || review.decision, message: typeof action.message === "string" ? action.message : "" };
        if (status === "accepted" || status === "conflict" || status === "resolved") {
            if (review.kind === "permission") {
                const perms = { ...state.pendingPermissions };
                delete perms[review.key];
                next.pendingPermissions = perms;
            } else {
                const forms = { ...state.pendingForms };
                delete forms[review.key];
                next.pendingForms = forms;
            }
            const notified = { ...state.notifiedPending };
            delete notified[review.key];
            next.notifiedPending = notified;
            const newPending = { ...state.newPending };
            delete newPending[review.key];
            next.newPending = newPending;
            if (status === "accepted" && !next.demo && !next.preferences.quiet) {
                const decision = action.decision || review.decision;
                const label = decision === "once" ? "Allowed once" : "Denied";
                next.outbox.push({
                    kind: "announce",
                    message: `${label}: ${review.item.summary || review.item.action}`,
                    politeness: "polite",
                });
            }
        }
        return next;
    }
    if (type === "PERMISSION_RECONCILE") {
        if (!isStr(action.directory) || !Array.isArray(action.items)) return state;
        const next = base(state);
        const perms = {};
        for (const key of Object.keys(state.pendingPermissions)) {
            if (state.pendingPermissions[key].directory !== action.directory) perms[key] = state.pendingPermissions[key];
        }
        const notified = { ...state.notifiedPending };
        for (const key of Object.keys(state.pendingPermissions)) {
            if (state.pendingPermissions[key].directory === action.directory) delete notified[key];
        }
        const now = isNum(action.now) ? action.now : state.now;
        for (const raw of action.items) {
            const item = normalizePendingPermission(raw, now);
            if (!item) continue;
            if (item.directory !== action.directory) continue;
            perms[item.key] = item;
            if (!state.pendingPermissions[item.key] && next.initialized && !state.notifiedPending[item.key]) {
                next.newPending = { ...next.newPending, [item.key]: true };
            }
            if (!state.pendingPermissions[item.key]) notified[item.key] = true;
        }
        next.pendingPermissions = perms;
        next.notifiedPending = notified;
        return next;
    }
    if (type === "PENDING_RECONCILE") {
        if (action.generation !== undefined && action.generation !== state.generation) return state;
        if (!isStr(action.directory)) return state;
        const now = isNum(action.now) ? action.now : state.now;
        const directory = action.directory;
        const next = base(state);
        next.now = now;
        const notified = { ...state.notifiedPending };
        const newPending = { ...state.newPending };
        if (Array.isArray(action.permissions)) {
            const perms = {};
            for (const key of Object.keys(state.pendingPermissions)) {
                if (state.pendingPermissions[key].directory === directory) {
                    notified && delete notified[key];
                    delete newPending[key];
                } else {
                    perms[key] = state.pendingPermissions[key];
                }
            }
            for (const raw of action.permissions) {
                const item = normalizePendingPermission(raw, now);
                if (!item || item.directory !== directory) continue;
                const existed = Boolean(state.pendingPermissions[item.key]);
                perms[item.key] = item;
                if (!existed && next.initialized && !state.notifiedPending[item.key]) {
                    newPending[item.key] = true;
                    next.newPending = { ...newPending };
                    // notify policy will mark it notified when flushed
                }
            }
            next.pendingPermissions = perms;
        }
        if (Array.isArray(action.forms)) {
            const forms = {};
            for (const key of Object.keys(state.pendingForms)) {
                if (state.pendingForms[key].directory === directory) {
                    delete notified[key];
                    delete newPending[key];
                } else {
                    forms[key] = state.pendingForms[key];
                }
            }
            for (const raw of action.forms) {
                const item = normalizePendingForm(raw, now);
                if (!item || item.directory !== directory) continue;
                const existed = Boolean(state.pendingForms[item.key]);
                forms[item.key] = item;
                if (!existed && next.initialized && !state.notifiedPending[item.key]) newPending[item.key] = true;
            }
            next.pendingForms = forms;
        }
        next.notifiedPending = notified;
        next.newPending = newPending;
        const review = state.ui.review;
        if (review && review.binding.location === directory) {
            const current = next.pendingPermissions[review.key] || next.pendingForms[review.key];
            if (!current) {
                if (review.status !== "accepted" && review.status !== "conflict" && review.status !== "resolved") {
                    next.ui.review = { ...review, status: "resolved", message: "Resolved in OpenCode" };
                }
            } else if (current.digest !== review.binding.digest) {
                next.ui.review = { ...review, status: "changed", message: "Request changed in OpenCode" };
            }
        }
        return next;
    }
    if (type === "SET_NOTICE") {
        const next = base(state);
        next.ui.notice = typeof action.message === "string" && action.message ? action.message : null;
        return next;
    }
    if (type === "LINK_NOTICE") {
        const next = base(state);
        next.ui.linkNotice = typeof action.message === "string" && action.message ? action.message : null;
        return next;
    }
    if (type === "REFRESH_CLEAR") {
        if (!state.refresh.inventory && Object.keys(state.refresh.locations).length === 0 && Object.keys(state.refresh.sessions).length === 0) return state;
        const next = base(state);
        next.refresh = { inventory: false, locations: {}, sessions: {} };
        return next;
    }
    return state;
}

module.exports = {
    PIN_LIMIT,
    ACTIVITY_LIMIT,
    ALLOWED_DECISIONS,
    isObj,
    isStr,
    isNum,
    STATE_LABEL,
    GLYPH,
    sessionKey,
    permissionKey,
    formKey,
    stableStringify,
    digest,
    permissionDigest,
    formDigest,
    safeText,
    singleLine,
    projectName,
    formatElapsed,
    formatClock,
    describeTool,
    normalizeSession,
    normalizeStatus,
    normalizePermission,
    normalizeForm,
    isPrefName,
    normalizePreferences,
    normalizePins,
    summarizePermission,
    summarizeForm,
    validateEvent,
    createInitialState,
    createDemoState,
    reduce,
    selectRows,
    selectHeader,
    selectBadge,
    selectPendingItems,
    selectReview,
    selectRunDetail,
    selectEmptyState,
    canWrite,
    terminalSignature,
};
