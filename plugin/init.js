const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const D = require("./domain.js");
const T = require("./transport.js");
const { createView } = require("./view.js");

const { place, dock } = require("./placement.js");
const area = require("./display.js");
const viewRenderer = createView(ui);
const WINDOW_PRIMARY = "perch";
const MAX_SNAPSHOT_PAGES = 20;
const OWNER_LEASE_MS = 5000;
const WINDOW_WIDTH = 376;
const OVERVIEW_HEIGHT_MAX = 320;
const OVERVIEW_CHROME = 54;
const OVERVIEW_ROW = 38;
const DETAIL_HEIGHT = 320;
const MESSAGE_HEIGHT = 220;

module.exports = plugin.defineWindow((ctx) => {
    const taskApi = task;
    let monitorOnly = false;
    try {
        const mode = require("./mode.js");
        monitorOnly = Boolean(mode && mode.monitorOnly === true);
    } catch (error) {
        monitorOnly = false;
    }
    const { Sessions, Server, Servers, Store, Notifications, Tabs, App, System, Toast, Windows } = ctx.services;

    const prefsStore = Store.Value("preferences", { quiet: false, compact: false });
    const pinsStore = Store.Value("pinned", []);
    const ownerMem =
        typeof Store.Memory === "function"
            ? Store.Memory("monitorOwner", { token: "", at: 0 })
            : { Get: () => ({ token, at: System.Now() }), Set: () => {} };
    const token = System.RandomId();
    const searchEditor = ctx.CreateEditor("");
    const changed = ctx.CreateSignal();

    const transport = T.createTransport({ Server, Servers });

    let state = D.createInitialState(System.Now());
    state.preferences = D.normalizePreferences(prefsStore.Get());
    state.pins = D.normalizePins(pinsStore.Get());

    let disposed = false;
    let isOwner = false;
    let streamUp = true;
    let generation = 0;
    let snapshotSeq = 0;
    let activeSnapshot = 0;
    let snapshotInProgress = false;
    let buffering = false;
    const bufferedEvents = [];

    let lastPublishAt = 0;
    let lastBadge = 0;
    let lastWindowHeight = null;
    const placementStore = Store.Value("placement", {});
    const saved = placementStore.Get();
    // Preserve left/top attachments saved by builds with a 12-point inset.
    let position = saved && Number.isFinite(saved.x) ? {
        ...saved,
        x: saved.x === area.x + 12 ? area.x : saved.x,
        y: saved.y === area.y + 12 ? area.y : saved.y,
    } : null;
    let drag = null;
    let moveTimer = null;
    let lastWidth = null;
    let reveal = null;
    let revealTimer = null;
    let reducedMotion = false;
    let publishTimer = null;
    let notifyTimer = null;
    let dirtyTimer = null;
    let detailTimer = null;
    let pickerDebounce = null;

    let nextReconcile = 0;
    let nextPollActive = 0;
    let nextPollIdle = 0;
    let nextInventory = 0;
    let refreshActiveInFlight = false;
    let refreshIdleInFlight = false;

    let inflightReviewKey = null;
    let pickerReqSeq = 0;
    let pickerSeenCursors = {};
    let detailQueue = {};
    const timers = new Set();

    let unsubscribeEvents = null;
    const editorConnections = [];

    function schedule(seconds, fn) {
        const entry = { done: false, handle: null, token: null };
        const run = () => {
            if (entry.done || disposed) return;
            entry.done = true;
            timers.delete(entry);
            fn();
        };
        const handle = taskApi.delay(seconds, run);
        entry.handle = handle;
        timers.add(entry);
        entry.token = {
            cancel() {
                if (entry.done) return;
                entry.done = true;
                timers.delete(entry);
                try {
                    taskApi.cancel(handle);
                } catch (error) {
                    // already finished
                }
            },
        };
        return entry.token;
    }

    function runAsync(fn) {
        if (disposed) return;
        return taskApi.spawn(async () => {
            try {
                await fn();
            } catch (error) {
                // Unexpected async failure is isolated; state remains recoverable.
            }
        });
    }

    function hasRefreshWork() {
        return Boolean(state.refresh.inventory) || Object.keys(state.refresh.locations).length > 0 || Object.keys(state.refresh.sessions).length > 0;
    }

    function syncBadge() {
        const badge = state.demo ? 0 : D.selectBadge(state);
        if (badge === lastBadge) return;
        lastBadge = badge;
        try {
            if (App && typeof App.SetBadge === "function") App.SetBadge(badge > 0 ? badge : null);
        } catch (error) {
            // badge is optional
        }
    }

    function firePublish() {
        publishTimer = null;
        if (disposed) return;
        lastPublishAt = System.Now();
        syncBadge();
        applyWindowSize(false);
        try {
            changed.Fire();
        } catch (error) {
            // host went away
        }
    }

    function schedulePublish(immediate) {
        if (disposed) return;
        const now = System.Now();
        if (immediate) {
            if (publishTimer) {
                publishTimer.cancel();
                publishTimer = null;
            }
            firePublish();
            return;
        }
        const elapsed = lastPublishAt > 0 ? now - lastPublishAt : 1000;
        if (elapsed >= 100) {
            firePublish();
            return;
        }
        if (!publishTimer) {
            publishTimer = schedule((100 - elapsed) / 1000, () => {
                publishTimer = null;
                firePublish();
            });
        }
    }

    function isUrgentAction(action) {
        if (!action || typeof action.type !== "string") return false;
        const type = action.type;
        if (
            type === "REVIEW_OPEN" ||
            type === "REVIEW_LOCK" ||
            type === "REVIEW_STATUS" ||
            type === "REVIEW_RESULT" ||
            type === "REVIEW_NEXT" ||
            type === "REVIEW_BACK" ||
            type === "BACK" ||
            type === "OPEN_SESSION" ||
            type === "OPEN_PICKER" ||
            type === "PICKER_STATE" ||
            type === "PIN_SET" ||
            type === "SET_PREFERENCE" ||
            type === "SET_DEMO" ||
            type === "STREAM_DOWN" ||
            type === "SNAPSHOT_ERROR"
        ) {
            return true;
        }
        if (type === "EVENT" && action.event && typeof action.event.type === "string") {
            return action.event.type.indexOf("permission.") === 0 || action.event.type.indexOf("form.") === 0;
        }
        return false;
    }

    function isPendingEventType(type) {
        return typeof type === "string" && (type.indexOf("permission.") === 0 || type.indexOf("form.") === 0);
    }

    function flushOutbox() {
        if (!state.outbox.length) return;
        const items = state.outbox.slice();
        state = D.reduce(state, { type: "OUTBOX_CLEAR", count: items.length });
        for (const item of items) {
            if (item.kind === "notify") {
                try {
                    if (Notifications && typeof Notifications.Notify === "function") {
                        Notifications.Notify({
                            id: item.id,
                            title: item.title,
                            body: item.body,
                            sessionId: item.sessionId,
                            server: "local",
                            variant: item.variant || "default",
                        });
                    }
                } catch (error) {
                    // host refused notifications
                }
            } else if (item.kind === "announce") {
                try {
                    if (App && typeof App.Announce === "function") App.Announce(item.message, item.politeness || "polite");
                } catch (error) {
                    // announcements are best effort
                }
            }
        }
    }

    function dispatch(action, options) {
        if (disposed) return state;
        const opts = options || {};
        const prev = state;
        state = D.reduce(state, action);
        if (state === prev) {
            flushOutbox();
            return state;
        }
        if (opts.persist !== false) {
            if (state.preferences !== prev.preferences) {
                try {
                    prefsStore.Set({ ...state.preferences });
                } catch (error) {
                    // store write failed; in-memory preference still applies
                }
            }
            if (state.pins !== prev.pins) {
                try {
                    pinsStore.Set(state.pins.map((pin) => ({ ...pin })));
                } catch (error) {
                    // store write failed
                }
            }
        }
        flushOutbox();
        schedulePublish(opts.immediate === true || isUrgentAction(action));
        return state;
    }

    function ownerRecord() {
        const cur = ownerMem.Get();
        return D.isObj(cur) ? cur : { token: "", at: 0 };
    }

    function claimOwnership() {
        if (disposed) return false;
        const now = System.Now();
        const cur = ownerRecord();
        if (cur.token === token) {
            isOwner = true;
            if (now - (D.isNum(cur.at) ? cur.at : 0) >= 1000) {
                try {
                    ownerMem.Set({ token, at: now });
                } catch (error) {
                    // ignore
                }
            }
            return true;
        }
        if (!cur.token || now - (D.isNum(cur.at) ? cur.at : 0) > OWNER_LEASE_MS) {
            try {
                ownerMem.Set({ token, at: now });
            } catch (error) {
                // ignore
            }
            const check = ownerRecord();
            if (check.token === token) {
                isOwner = true;
                return true;
            }
        }
        isOwner = false;
        return false;
    }

    function immediateHostSessions() {
        const map = {};
        const openSet = {};
        function add(list, markOpen) {
            if (!Array.isArray(list)) return;
            for (const rec of list) {
                if (!rec || !D.isStr(rec.id) || !D.isStr(rec.directory)) continue;
                if (rec.serverId && rec.serverId !== "local") continue;
                const key = D.sessionKey("local", rec.directory, rec.id);
                map[key] = { id: rec.id, directory: rec.directory, title: rec.title || rec.id };
                if (markOpen) openSet[key] = true;
            }
        }
        try {
            add(Sessions.List({ server: "local" }), true);
        } catch (error) {
            // host list unavailable
        }
        try {
            add(Sessions.Open(), true);
        } catch (error) {
            // open tabs unavailable
        }
        return { map, openKeys: Object.keys(openSet) };
    }

    function addOrReplaceSession(sessionMap, raw) {
        let norm = raw;
        if (!norm || !norm.location || !D.isStr(norm.location.directory) || !D.isStr(norm.id)) {
            norm = D.normalizeSession(raw);
        }
        if (!norm || !norm.location || !D.isStr(norm.location.directory) || !D.isStr(norm.id)) return;
        sessionMap[D.sessionKey("local", norm.location.directory, norm.id)] = norm;
    }

    function uniqueDegraded(list) {
        const out = [];
        const seen = {};
        for (const item of list || []) {
            if (!D.isStr(item)) continue;
            const text = D.singleLine(item);
            if (seen[text]) continue;
            seen[text] = true;
            out.push(text);
            if (out.length >= 4) break;
        }
        return out;
    }

    async function mapTask(task) {
        if (task.kind === "pin") return { task, res: await transport.getSession(task.pin.sessionId, task.pin.directory) };
        if (task.kind === "hostSession") return { task, res: await transport.getSession(task.session.id, task.session.directory) };
        if (task.kind === "permLoc") return { task, res: await transport.listLocationPermissions(task.loc) };
        if (task.kind === "session") return { task, res: await transport.getSession(task.sessionId, task.directory) };
        return { task, res: await transport.listLocationForms(task.loc) };
    }

    async function reconcileRefresh(gen, myToken) {
        const refresh = state.refresh;
        const tasks = [];
        for (const loc of Object.keys(refresh.locations)) {
            tasks.push({ kind: "permLoc", loc });
            tasks.push({ kind: "formLoc", loc });
        }
        for (const sid of Object.keys(refresh.sessions)) {
            const target = refresh.sessions[sid];
            if (target && D.isStr(target.sessionId)) tasks.push({ kind: "session", sessionId: target.sessionId, directory: target.directory || "" });
        }
        if (refresh.inventory) {
            nextReconcile = 0;
        }
        if (!tasks.length) return;
        const results = await T.mapLimit(tasks, 2, mapTask);
        if (disposed || gen !== generation) return;
        if (myToken !== undefined && myToken !== activeSnapshot) return;
        for (const item of results) {
            if (item.res && item.res.ok) {
                if (item.task.kind === "session") {
                    dispatch({ type: "SESSION_UPSERT", generation: gen, session: item.res.data, now: System.Now() }, { persist: false });
                } else if (item.task.kind === "permLoc") {
                    dispatch(
                        {
                            type: "PENDING_RECONCILE",
                            generation: gen,
                            directory: item.task.loc,
                            permissions: item.res.data.items,
                            now: System.Now(),
                        },
                        { persist: false }
                    );
                } else if (item.task.kind === "formLoc") {
                    dispatch(
                        {
                            type: "PENDING_RECONCILE",
                            generation: gen,
                            directory: item.task.loc,
                            forms: item.res.data.items,
                            now: System.Now(),
                        },
                        { persist: false }
                    );
                }
            }
        }
    }

    async function startSnapshot(options) {
        const reconnect = Boolean(options && options.reconnect);
        if (disposed) return;
        const myToken = ++activeSnapshot;
        snapshotInProgress = true;
        buffering = true;
        const prevGen = state.generation;
        if (generation === 0 || reconnect) generation += 1;
        else if (state.generation > generation) generation = state.generation;
        const gen = generation;
        const seq = ++snapshotSeq;
        dispatch(
            {
                type: "SNAPSHOT_BEGIN",
                generation: gen,
                seq,
                now: System.Now(),
                reconnect: reconnect || generation > prevGen,
            },
            { immediate: reconnect, persist: false }
        );

        const isCurrent = () => !disposed && myToken === activeSnapshot && gen === generation;
        const degraded = [];

        function releaseBufferedLive() {
            buffering = false;
            const pending = bufferedEvents.splice(0);
            for (const ev of pending) {
                if (!isCurrent()) return;
                dispatch({ type: "EVENT", event: ev, now: System.Now(), reconcile: false }, { persist: false });
            }
        }

        const sessions = [];
        const seenCursors = {};
        let cursor = null;
        let pageNo = 0;
        let firstError = null;
        while (pageNo < MAX_SNAPSHOT_PAGES) {
            const res = await transport.listSessions({ limit: 50, order: "desc", archived: false, cursor });
            if (!isCurrent()) return;
            if (!res.ok) {
                if (pageNo === 0) {
                    firstError = res;
                    break;
                }
                degraded.push("session page " + (pageNo + 1));
                break;
            }
            for (const s of res.data.sessions) sessions.push(s);
            pageNo += 1;
            const next = res.data.next;
            if (!next) break;
            if (seenCursors[next]) {
                degraded.push("repeated session cursor");
                break;
            }
            seenCursors[next] = true;
            cursor = next;
            if (pageNo >= MAX_SNAPSHOT_PAGES) {
                degraded.push("more sessions available");
                break;
            }
        }

        if (firstError) {
            if (!isCurrent()) return;
            const kind = firstError.kind === "unauthorized" ? "unauthorized" : firstError.kind === "malformed" ? "malformed" : "unavailable";
            dispatch(
                { type: "SNAPSHOT_ERROR", seq, now: System.Now(), kind, message: firstError.error || firstError.kind },
                { immediate: true, persist: false }
            );
            snapshotInProgress = false;
            releaseBufferedLive();
            return;
        }

        const hostContext = immediateHostSessions();
        const sessionByKey = {};
        for (const s of sessions) addOrReplaceSession(sessionByKey, s);

        const locationsMap = {};
        function addLocation(dir) {
            if (D.isStr(dir)) locationsMap[dir] = true;
        }
        for (const key of Object.keys(sessionByKey)) addLocation(sessionByKey[key].location.directory);
        for (const pin of state.pins) addLocation(pin.directory);
        for (const key of Object.keys(state.sessions)) addLocation(state.sessions[key].location.directory);
        for (const key of Object.keys(state.pendingPermissions)) addLocation(state.pendingPermissions[key].directory);
        for (const key of Object.keys(state.pendingForms)) addLocation(state.pendingForms[key].directory);
        for (const key of Object.keys(hostContext.map)) addLocation(hostContext.map[key].directory);
        const locations = Object.keys(locationsMap);

        const tasks = [];
        for (const pin of state.pins) tasks.push({ kind: "pin", pin });
        for (const key of Object.keys(hostContext.map)) {
            if (!sessionByKey[key]) tasks.push({ kind: "hostSession", session: hostContext.map[key] });
        }
        for (const loc of locations) {
            tasks.push({ kind: "permLoc", loc });
            tasks.push({ kind: "formLoc", loc });
        }
        const results = await T.mapLimit(tasks, 2, mapTask);
        if (!isCurrent()) return;

        const permissionItems = [];
        const formItems = [];
        for (const item of results) {
            const task = item.task;
            const res = item.res;
            if (task.kind === "pin") {
                if (res && res.ok) {
                    addOrReplaceSession(sessionByKey, res.data);
                } else {
                    const existing = state.sessions[D.sessionKey("local", task.pin.directory, task.pin.sessionId)];
                    if (existing) addOrReplaceSession(sessionByKey, existing);
                    degraded.push("pinned session");
                }
            } else if (task.kind === "hostSession") {
                if (res && res.ok) addOrReplaceSession(sessionByKey, res.data);
            } else if (task.kind === "permLoc") {
                if (res && res.ok) {
                    for (const perm of res.data.items) permissionItems.push(perm);
                } else {
                    degraded.push("review list: " + D.projectName(task.loc));
                }
            } else if (task.kind === "formLoc") {
                if (res && res.ok) {
                    for (const form of res.data.items) formItems.push(form);
                } else {
                    degraded.push("questions: " + D.projectName(task.loc));
                }
            }
        }

        const missingOwners = {};
        function noteOwner(sessionID, directory) {
            if (!D.isStr(sessionID) || !D.isStr(directory)) return;
            const key = D.sessionKey("local", directory, sessionID);
            if (!sessionByKey[key]) missingOwners[key] = { id: sessionID, directory };
        }
        for (const p of permissionItems) noteOwner(p.sessionID, p.directory);
        for (const f of formItems) noteOwner(f.sessionID, f.directory);

        async function fetchMissingOwners(map, depth) {
            const keys = Object.keys(map);
            if (!keys.length) return;
            const fetched = await T.mapLimit(keys, 2, async (key) => {
                const target = map[key];
                return { target, res: await transport.getSession(target.id, target.directory) };
            });
            if (!isCurrent()) return;
            const parents = {};
            for (const item of fetched) {
                if (item.res && item.res.ok) {
                    addOrReplaceSession(sessionByKey, item.res.data);
                    const parentId = item.res.data.parentID || item.res.data.parentId;
                    const dir = item.res.data.location && item.res.data.location.directory;
                    if (D.isStr(parentId) && D.isStr(dir)) {
                        const pk = D.sessionKey("local", dir, parentId);
                        if (!sessionByKey[pk]) parents[pk] = { id: parentId, directory: dir };
                    }
                } else {
                    degraded.push("session detail");
                }
            }
            if (depth < 2 && Object.keys(parents).length > 0) await fetchMissingOwners(parents, depth + 1);
        }
        await fetchMissingOwners(missingOwners, 0);
        if (!isCurrent()) return;

        const finalSessions = Object.keys(sessionByKey).map((key) => sessionByKey[key]);
        dispatch(
            {
                type: "SNAPSHOT_APPLY",
                generation: gen,
                seq,
                now: System.Now(),
                sessions: finalSessions,
                permissions: permissionItems,
                forms: formItems,
                openKeys: hostContext.openKeys,
                degraded: uniqueDegraded(degraded),
            },
            { persist: false }
        );

        const pendingEvents = bufferedEvents.splice(0);
        buffering = false;
        for (const ev of pendingEvents) {
            if (!isCurrent()) return;
            dispatch(
                { type: "EVENT", event: ev, now: System.Now(), reconcile: true },
                { persist: false, immediate: isPendingEventType(ev && ev.type) }
            );
        }

        let needInventoryRefresh = false;
        if (state.refresh.inventory) {
            // unknown inventory-level event: a full resnapshot follows after this pass
            needInventoryRefresh = true;
            dispatch({ type: "REFRESH_CLEAR" }, { persist: false });
        } else {
            await reconcileRefresh(gen, myToken);
            if (!isCurrent()) return;
            dispatch({ type: "REFRESH_CLEAR" }, { persist: false });
        }

        const now = System.Now();
        dispatch(
            {
                type: "SNAPSHOT_DONE",
                seq,
                now,
                streamUp,
                degraded: uniqueDegraded(degraded),
            },
            { immediate: true, persist: false }
        );
        snapshotInProgress = false;
        nextReconcile = needInventoryRefresh ? 0 : now + 30000;
        nextPollActive = now + 3000;
        nextPollIdle = now + 10000;
        nextInventory = now + 30000;
    }

    async function safeStartSnapshot(options) {
        const before = activeSnapshot;
        try {
            await startSnapshot(options);
        } catch (error) {
            if (activeSnapshot === before + 1) {
                snapshotInProgress = false;
                buffering = false;
                bufferedEvents.length = 0;
                dispatch(
                    {
                        type: "SNAPSHOT_ERROR",
                        seq: snapshotSeq,
                        now: System.Now(),
                        kind: "unavailable",
                        message: "Unexpected snapshot failure",
                    },
                    { immediate: true, persist: false }
                );
            }
        }
    }

    function resnapshot(options) {
        if (disposed) return;
        if (snapshotInProgress && !(options && options.reconnect)) return;
        if (state.demo) return;
        runAsync(() => safeStartSnapshot(options));
    }

    function scheduleNextDueReset(now) {
        nextReconcile = now + 30000;
        nextPollActive = now + 3000;
        nextPollIdle = now + 10000;
        nextInventory = now + 30000;
    }

    function trackedLocations() {
        const map = {};
        function add(dir) {
            if (D.isStr(dir)) map[dir] = true;
        }
        for (const key of Object.keys(state.sessions)) add(state.sessions[key].location.directory);
        for (const pin of state.pins) add(pin.directory);
        for (const key of Object.keys(state.pendingPermissions)) add(state.pendingPermissions[key].directory);
        for (const key of Object.keys(state.pendingForms)) add(state.pendingForms[key].directory);
        return Object.keys(map);
    }

    async function refreshActive() {
        if (refreshActiveInFlight) return;
        refreshActiveInFlight = true;
        try {
            const gen = generation;
            const tasks = [];
            for (const loc of trackedLocations()) {
                tasks.push({ kind: "permLoc", loc });
                tasks.push({ kind: "formLoc", loc });
            }
            for (const row of D.selectRows(state)) {
                if (row.state === "running" || row.state === "retrying" || row.state === "pending") {
                    tasks.push({ kind: "session", sessionId: row.sessionId, directory: row.directory });
                }
            }
            if (!tasks.length) return;
            const results = await T.mapLimit(tasks, 2, mapTask);
            if (disposed || gen !== generation) return;
            for (const item of results) {
                if (!item.res || !item.res.ok) continue;
                if (item.task.kind === "session") {
                    dispatch({ type: "SESSION_UPSERT", generation: gen, session: item.res.data, now: System.Now() }, { persist: false });
                } else if (item.task.kind === "permLoc") {
                    dispatch(
                        {
                            type: "PENDING_RECONCILE",
                            generation: gen,
                            directory: item.task.loc,
                            permissions: item.res.data.items,
                            now: System.Now(),
                        },
                        { persist: false }
                    );
                } else if (item.task.kind === "formLoc") {
                    dispatch(
                        {
                            type: "PENDING_RECONCILE",
                            generation: gen,
                            directory: item.task.loc,
                            forms: item.res.data.items,
                            now: System.Now(),
                        },
                        { persist: false }
                    );
                }
            }
        } finally {
            refreshActiveInFlight = false;
        }
    }

    async function refreshIdle() {
        if (refreshIdleInFlight) return;
        refreshIdleInFlight = true;
        try {
            const gen = generation;
            const tasks = [];
            for (const row of D.selectRows(state)) {
                if (row.state === "idle" || row.state === "completed" || row.state === "failed" || row.state === "interrupted") {
                    tasks.push({ kind: "session", sessionId: row.sessionId, directory: row.directory });
                }
            }
            if (!tasks.length) return;
            const results = await T.mapLimit(tasks, 2, mapTask);
            if (disposed || gen !== generation) return;
            for (const item of results) {
                if (item.res && item.res.ok && item.task.kind === "session") {
                    dispatch({ type: "SESSION_UPSERT", generation: gen, session: item.res.data, now: System.Now() }, { persist: false });
                }
            }
        } finally {
            refreshIdleInFlight = false;
        }
    }

    function queueSessionDetail(sessionId, directory) {
        if (!D.isStr(sessionId) || !D.isStr(directory)) return;
        detailQueue[sessionId + "|" + directory] = { sessionId, directory };
        if (detailTimer) return;
        detailTimer = schedule(0.2, () => {
            detailTimer = null;
            if (disposed || !isOwner || state.demo) return;
            const items = Object.keys(detailQueue).map((key) => detailQueue[key]);
            detailQueue = {};
            if (!items.length) return;
            const gen = generation;
            runAsync(async () => {
                const results = await T.mapLimit(items, 2, async (target) => ({
                    target,
                    res: await transport.getSession(target.sessionId, target.directory),
                }));
                if (disposed || gen !== generation) return;
                for (const item of results) {
                    if (item.res && item.res.ok) {
                        dispatch({ type: "SESSION_UPSERT", generation: gen, session: item.res.data, now: System.Now() }, { persist: false });
                    }
                }
            });
        });
    }

    function scheduleNotifyFlush() {
        if (notifyTimer) return;
        notifyTimer = schedule(0.15, () => {
            notifyTimer = null;
            if (disposed) return;
            dispatch({ type: "FLUSH_NOTIFICATIONS", now: System.Now() }, { immediate: true, persist: false });
        });
    }

    function scheduleDirtyRefresh() {
        if (dirtyTimer) return;
        dirtyTimer = schedule(0.15, () => {
            dirtyTimer = null;
            if (disposed || !isOwner || state.demo) return;
            if (state.refresh.inventory) {
                resnapshot({ reconnect: false });
                return;
            }
            const gen = generation;
            const myToken = activeSnapshot;
            runAsync(async () => {
                await reconcileRefresh(gen, myToken);
                if (disposed || gen !== generation) return;
                dispatch({ type: "REFRESH_CLEAR" }, { persist: false });
            });
        });
    }

    function handleHostEvent(hostEvent) {
        if (disposed || !isOwner || state.demo) return;
        if (buffering) {
            bufferedEvents.push(hostEvent);
            return;
        }
        const type = hostEvent && hostEvent.type;
        dispatch(
            { type: "EVENT", event: hostEvent, now: System.Now(), reconcile: false },
            { immediate: isPendingEventType(type), persist: false }
        );
        if (Object.keys(state.newPending).length > 0) scheduleNotifyFlush();
        if (hasRefreshWork()) scheduleDirtyRefresh();
    }

    function onStreamConnected(up) {
        if (disposed || !isOwner || state.demo) return;
        const now = System.Now();
        if (up) {
            streamUp = true;
            dispatch({ type: "STREAM_UP", now }, { persist: false });
            resnapshot({ reconnect: true });
        } else {
            streamUp = false;
            dispatch({ type: "STREAM_DOWN", now }, { immediate: true, persist: false });
            nextPollActive = now;
            nextPollIdle = now;
            nextInventory = now;
        }
    }

    function onOwnerTick(now) {
        if (state.demo) {
            const open = Windows.IsOpen(WINDOW_PRIMARY);
            if (open) dispatch({ type: "TICK", now }, { persist: false });
            else state = D.reduce(state, { type: "TICK", now });
            return;
        }
        const open = Windows.IsOpen(WINDOW_PRIMARY);
        const hasRunning = D.selectRows(state).some((row) => row.state === "running" || row.state === "retrying");
        if (open && (hasRunning || Math.floor(now / 60000) !== Math.floor(state.now / 60000))) dispatch({ type: "TICK", now }, { persist: false });
        else state = D.reduce(state, { type: "TICK", now });
        const liveStreaming = streamUp && (state.connection.state === "live" || state.connection.state === "empty");
        if (liveStreaming) {
            if (now >= nextReconcile && !snapshotInProgress) {
                nextReconcile = now + 30000;
                resnapshot({ reconnect: false });
            }
            return;
        }
        if (snapshotInProgress) return;
        if (now >= nextPollActive && !refreshActiveInFlight) {
            nextPollActive = now + 3000;
            runAsync(refreshActive);
        }
        if (now >= nextPollIdle && !refreshIdleInFlight) {
            nextPollIdle = now + 10000;
            runAsync(refreshIdle);
        }
        if (now >= nextInventory) {
            nextInventory = now + 30000;
            resnapshot({ reconnect: false });
        }
    }

    function onBecameOwner() {
        schedulePublish(true);
        if (!state.demo) {
            nextReconcile = 0;
            nextPollActive = 0;
            nextPollIdle = 0;
            nextInventory = 0;
            runAsync(() => safeStartSnapshot({ reconnect: false }));
        }
    }

    function ownerTick() {
        if (disposed) return;
        const now = System.Now();
        if (isOwner) {
            const cur = ownerRecord();
            if (cur.token === token) {
                try {
                    ownerMem.Set({ token, at: now });
                } catch (error) {
                    // memory store is ephemeral
                }
            } else {
                isOwner = false;
                schedulePublish(true);
            }
            if (isOwner) onOwnerTick(now);
        } else if (claimOwnership()) {
            onBecameOwner();
        }
        schedule(1, ownerTick);
    }

    function connectionReason() {
        const conn = state.connection.state;
        if (conn === "stale") return "OpenCode stream is offline. Decisions are disabled until reconnected.";
        if (conn === "unauthorized") return "OpenCode needs authorization.";
        if (conn === "unavailable") return "OpenCode service is unavailable.";
        if (conn === "malformed") return "OpenCode returned an unexpected response.";
        if (conn === "connecting") return "Still connecting to OpenCode.";
        return "Decisions are disabled.";
    }

    function writeGateState() {
        if (state.demo) return { ok: true, reason: "Simulated — no request is sent." };
        if (monitorOnly) return { ok: false, reason: "Monitoring-only build: replies are disabled." };
        if (!isOwner) return { ok: false, reason: "Another OpenCode window owns monitoring." };
        if (!D.canWrite(state)) return { ok: false, reason: connectionReason() };
        const gate = T.checkWriteGate({
            Server,
            Servers,
            generation: state.generation,
            expectedGeneration: state.generation,
            demo: false,
        });
        if (!gate.ok) return { ok: false, reason: gate.reason };
        return { ok: true, reason: "" };
    }

    function canOpenSession(sessionId, directory) {
        if (state.demo) return false;
        if (Sessions && typeof Sessions.Get === "function") {
            try {
                const session = Sessions.Get(sessionId, "local");
                if (session) return true;
            } catch (error) {
                // fall through to our verified local snapshot
            }
        }
        if (D.isStr(directory)) {
            const key = D.sessionKey("local", directory, sessionId);
            if (state.sessions[key]) return true;
        }
        return false;
    }

    function connectionSummary(conn) {
        const last = D.formatClock(conn.lastSync);
        const tail = last ? " Last sync " + last + "." : "";
        let base;
        if (conn.state === "live" || conn.state === "empty") base = "Connected to local OpenCode." + tail;
        else if (conn.state === "stale") base = "Offline — event stream disconnected. Polling reads remain active; decisions are disabled until resync." + (last ? " Last sync " + last + "." : "");
        else if (conn.state === "unauthorized") base = "OpenCode needs authorization (HTTP 401).";
        else if (conn.state === "malformed") base = "Unexpected response from OpenCode.";
        else if (conn.state === "connecting") base = "Connecting to local OpenCode…";
        else base = "OpenCode service unavailable.";
        if (conn.degraded && conn.degraded.length > 0) base += " Partial coverage: " + conn.degraded.join(", ") + ".";
        return base;
    }

    function statusDescription() {
        if (state.demo) return "Simulated demo — no requests are sent.";
        if (monitorOnly) return "Monitoring-only build: replies are disabled. " + connectionSummary(state.connection);
        return connectionSummary(state.connection);
    }

    function currentScreenKey() {
        const level = state.ui.level;
        if (level === "review" && state.ui.review) return "review:" + state.ui.review.key;
        if (level === "picker") return "picker";
        if (level === "run" && state.ui.selectedSessionKey && D.selectRunDetail(state, state.ui.selectedSessionKey)) {
            return "run:" + state.ui.selectedSessionKey;
        }
        if (!isOwner && !state.demo) return "empty:owned";
        const empty = D.selectEmptyState(state);
        if (empty) return "empty:" + empty.kind;
        return "overview";
    }

    function windowSize() {
        const level = state.ui.level;
        if (level !== "overview") return { width: WINDOW_WIDTH, height: DETAIL_HEIGHT };
        if (state.preferences.compact) {
            const header = D.selectHeader(state);
            const count = state.initialized ? header.marks.length : 5;
            const width = (count ? 134 + 19 * count : 142) + (state.demo ? 30 : 0);
            return { width, height: 36 };
        }
        if ((!isOwner && !state.demo) || D.selectEmptyState(state)) return { width: WINDOW_WIDTH, height: MESSAGE_HEIGHT };
        const rows = D.selectRows(state);
        const extra = state.demo || state.connection.state === "stale" || state.connection.degraded.length ? 38 : 0;
        return { width: WINDOW_WIDTH, height: Math.min(OVERVIEW_HEIGHT_MAX, OVERVIEW_CHROME + extra + rows.length * OVERVIEW_ROW) };
    }

    function stopReveal() {
        if (revealTimer) revealTimer.cancel();
        revealTimer = null;
        reveal = null;
    }

    // Resize the native surface once. Only the clipped card moves after that.
    function beginReveal(from, to, origin) {
        reveal = { from, to, dx: origin.x - position.x, dy: origin.y - position.y, progress: 0, ready: false };
        let start = null;
        const deadline = System.Now() + 350;
        const advance = () => {
            revealTimer = null;
            if (!reveal || disposed) return;
            const now = System.Now();
            if (start === null && !reveal.ready && now < deadline) {
                revealTimer = schedule(0.016, advance);
                return;
            }
            if (start === null) start = now;
            const t = Math.min(1, Math.max(0, (now - start) / 260));
            if (reducedMotion || t >= 1) stopReveal();
            else {
                // Both endpoints have zero velocity, including after a slow resize frame.
                reveal.progress = t * t * (3 - 2 * t);
                revealTimer = schedule(0.016, advance);
            }
            changed.Fire();
        };
        revealTimer = schedule(0.016, advance);
    }

    let compression = 0;
    function stopMove() {
        if (compression) {
            compression = 0;
            changed.Fire();
        }
        if (moveTimer) moveTimer.cancel();
        moveTimer = null;
    }

    function moveTo(next) {
        if (position.x === next.x && position.y === next.y) return;
        const edgeChanged = position.right !== next.right || position.bottom !== next.bottom ||
            (position.x === area.x) !== (next.x === area.x) || (position.y === area.y) !== (next.y === area.y);
        position = next;
        if (edgeChanged) changed.Fire();
        Windows.Open(WINDOW_PRIMARY, { width: lastWidth, height: lastWindowHeight, x: next.x, y: next.y });
    }

    function showAt(size, target, release, from) {
        stopMove();
        stopReveal();
        const origin = position;
        position = place(area, size, target, release);
        lastWindowHeight = size.height;
        lastWidth = size.width;
        if (from) beginReveal(from, size, origin);
        changed.Fire();
        Windows.Open(WINDOW_PRIMARY, { ...size, x: position.x, y: position.y });
    }

    function settleGrip() {
        const origin = position;
        const target = place(area, drag.size, drag.target, true);
        drag = null;
        stopMove();
        placementStore.Set(target);
        const size = windowSize();
        if (size.width !== lastWidth || size.height !== lastWindowHeight) {
            showAt(size, target, false);
            return;
        }
        const attached = target.right || target.bottom || target.x === area.x || target.y === area.y;
        if (reducedMotion || !attached || !windowFocused(WINDOW_PRIMARY)) {
            moveTo(target);
            return;
        }
        const start = System.Now();
        const tick = () => {
            moveTimer = null;
            if (disposed || !Windows.IsOpen(WINDOW_PRIMARY)) return;
            if (!windowFocused(WINDOW_PRIMARY)) { stopMove(); return; }
            const t = Math.min(1, Math.max(0, (System.Now() - start) / 96));
            const k = t * (2 - t);
            moveTo(t === 1 ? target : place(area, size, {
                x: origin.x + (target.x - origin.x) * k,
                y: origin.y + (target.y - origin.y) * k,
            }, false));
            // Compress the free face after contact and damp the rebound.
            const phase = Math.max(0, Math.min(1, (System.Now() - start - 96) / 272));
            compression = phase === 1 ? 0 : Math.abs(Math.sin(phase * Math.PI * 2)) * (1 - phase) ** 2;
            if (t === 1) changed.Fire();
            if (phase < 1) moveTimer = schedule(0.016, tick);
        };
        moveTimer = schedule(0.016, tick);
    }

    function dragGrip(event) {
        if (disposed || !position || !event) return;
        if (event.phase === "down") {
            stopMove();
            drag = { size: { width: lastWidth, height: lastWindowHeight }, target: position };
            return;
        }
        if (!drag) return;
        if (event.cancelled) { stopMove(); drag = null; return; }
        if (event.phase === "move") {
            // Rune reports the pointer relative to the grip in the moving window.
            // Several samples can refer to the same origin before the OS moves it.
            drag.target = place(area, drag.size, {
                x: position.x + (event.dx || 0),
                y: position.y + (event.dy || 0),
            }, false);
            if (!moveTimer) moveTimer = schedule(0.012, () => {
                moveTimer = null;
                if (drag && Windows.IsOpen(WINDOW_PRIMARY)) moveTo(drag.target);
            });
        } else if (event.phase === "up") {
            settleGrip();
        }
    }

    function windowFocused(id) {
        try {
            if (!Windows || typeof Windows.List !== "function") return false;
            const list = Windows.List();
            if (!Array.isArray(list)) return false;
            const info = list.find((item) => item && item.id === id);
            return Boolean(info && info.focused);
        } catch (error) {
            return false;
        }
    }

    function applyWindowSize(force) {
        if (disposed) return;
        if (!Windows.IsOpen(WINDOW_PRIMARY)) return;
        if (drag) return;
        const size = windowSize();
        if (size.height === lastWindowHeight && size.width === lastWidth) return;
        if (!force && !windowFocused(WINDOW_PRIMARY)) return;
        try {
            const from = { width: lastWidth, height: lastWindowHeight };
            const expanding = from.height === 36 && size.height > 36 && !reducedMotion;
            showAt(size, position, false, expanding ? from : null);
        } catch (error) {
            stopReveal();
            lastWindowHeight = null;
        }
    }

    function openPerchWindow() {
        if (Windows.IsOpen(WINDOW_PRIMARY)) return;
        showAt(windowSize(), position, false);
    }

    function togglePerchWindow() {
        if (Windows.IsOpen(WINDOW_PRIMARY)) {
            stopMove();
            drag = null;
            stopReveal();
            lastWindowHeight = null;
            Windows.Close(WINDOW_PRIMARY);
        } else {
            openPerchWindow();
        }
    }

    function setPreference(name, value) {
        if (!D.isPrefName(name)) return;
        const next = Boolean(value);
        if (state.preferences[name] === next) return;
        dispatch({ type: "SET_PREFERENCE", name, value: next }, { immediate: true });
        if (name === "compact") applyWindowSize(true);
    }

    function toggleDemo() {
        if (disposed) return;
        if (state.demo) {
            dispatch({ type: "SET_DEMO", enabled: false, now: System.Now() }, { immediate: true });
            if (isOwner) {
                generation = 0;
                snapshotSeq = 0;
                activeSnapshot += 1;
                snapshotInProgress = false;
                buffering = false;
                bufferedEvents.length = 0;
                resnapshot({ reconnect: false });
            } else {
                schedulePublish(true);
            }
            return;
        }
        dispatch({ type: "SET_DEMO", enabled: true, now: System.Now() }, { immediate: true });
        openPerchWindow();
    }

    function loadPickerPage(query, options) {
        const opts = options || {};
        const reset = opts.reset !== false;
        const q = typeof query === "string" ? query : "";
        if (state.demo) {
            if (reset) dispatch({ type: "PICKER_STATE", patch: { query: q, loading: false, error: null, loaded: true, nextCursor: null } }, { immediate: true });
            return;
        }
        let cursor = null;
        let reqId;
        if (reset) {
            reqId = ++pickerReqSeq;
            pickerSeenCursors = {};
        } else {
            cursor = opts.cursor || null;
            reqId = state.ui.picker.requestId;
            if (!cursor || state.ui.picker.loading === true || pickerSeenCursors[cursor]) return;
            pickerSeenCursors[cursor] = true;
        }
        const patch = { query: q, loading: true, error: null, requestId: reqId };
        if (reset) {
            patch.items = [];
            patch.nextCursor = null;
            patch.loaded = false;
        }
        dispatch({ type: "PICKER_STATE", patch }, { immediate: true });
        runAsync(async () => {
            const res = await transport.listSessions({
                limit: 20,
                order: "desc",
                archived: false,
                search: q || undefined,
                cursor,
            });
            if (disposed || state.ui.picker.requestId !== reqId) return;
            if (!res.ok) {
                dispatch({ type: "PICKER_STATE", patch: { loading: false, loaded: true, error: res.error || res.kind } }, { immediate: true });
                return;
            }
            const mapped = [];
            for (const s of res.data.sessions) {
                mapped.push({
                    key: D.sessionKey("local", s.location.directory, s.id),
                    sessionId: s.id,
                    directory: s.location.directory,
                    title: s.title || s.id,
                    project: D.projectName(s.location.directory),
                    updated: s.time && D.isNum(s.time.updated) ? s.time.updated : 0,
                });
            }
            const items = reset ? mapped : state.ui.picker.items.concat(mapped);
            let next = res.data.next;
            if (!reset && next && (next === cursor || pickerSeenCursors[next])) next = null;
            dispatch({ type: "PICKER_STATE", patch: { items, loading: false, nextCursor: next, loaded: true, error: null } }, { immediate: true });
        });
    }

    function schedulePickerSearch(text) {
        if (disposed || state.ui.level !== "picker" || state.demo) return;
        if (pickerDebounce) {
            pickerDebounce.cancel();
            pickerDebounce = null;
        }
        const query = typeof text === "string" ? text : "";
        pickerDebounce = schedule(0.25, () => {
            pickerDebounce = null;
            if (disposed || state.ui.level !== "picker" || state.demo) return;
            loadPickerPage(query, { reset: true });
        });
    }

    function togglePin(item) {
        if (!item || !D.isStr(item.sessionId) || !D.isStr(item.directory)) return;
        const existing = state.pins;
        const idx = existing.findIndex((pin) => pin.directory === item.directory && pin.sessionId === item.sessionId);
        let pins;
        if (idx >= 0) {
            pins = existing.slice(0, idx).concat(existing.slice(idx + 1));
        } else {
            if (existing.length >= D.PIN_LIMIT) {
                if (Toast && typeof Toast.Info === "function") Toast.Info("Pin limit", "Perch can pin up to five sessions.");
                return;
            }
            pins = existing.concat([{ server: "local", directory: item.directory, sessionId: item.sessionId }]);
        }
        dispatch({ type: "PIN_SET", pins }, { immediate: true });
        if (!state.demo && idx < 0) {
            const key = D.sessionKey("local", item.directory, item.sessionId);
            if (!state.sessions[key] && isOwner) {
                const gen = generation;
                runAsync(async () => {
                    const res = await transport.getSession(item.sessionId, item.directory);
                    if (!disposed && res.ok && gen === generation) {
                        dispatch({ type: "SESSION_UPSERT", generation: gen, session: res.data, now: System.Now() }, { persist: false });
                    }
                });
            }
        }
    }

    function simulateDemoDecision(decision) {
        const review = state.ui.review;
        if (!review || review.kind !== "permission" || review.status !== "ready") return;
        if (!D.ALLOWED_DECISIONS.includes(decision)) return;
        dispatch(
            { type: "REVIEW_LOCK", key: review.key, binding: review.binding, decision, now: System.Now() },
            { immediate: true, persist: false }
        );
        if (!state.ui.review || state.ui.review.status !== "checking") return;
        dispatch({ type: "REVIEW_STATUS", status: "sending" }, { immediate: true, persist: false });
        dispatch(
            {
                type: "REVIEW_RESULT",
                key: review.key,
                binding: review.binding,
                kind: "accepted",
                decision,
                message: "Simulated decision",
                now: System.Now(),
            },
            { immediate: true, persist: false }
        );
    }

    function reconcileLocationPermissions(directory) {
        if (disposed || state.demo || !D.isStr(directory)) return;
        const gen = generation;
        runAsync(async () => {
            const res = await transport.listLocationPermissions(directory);
            if (disposed || gen !== generation) return;
            if (res.ok) {
                dispatch(
                    {
                        type: "PENDING_RECONCILE",
                        generation: gen,
                        directory,
                        permissions: res.data.items,
                        now: System.Now(),
                    },
                    { persist: false }
                );
            }
        });
    }

    function submitReview(decision) {
        if (disposed) return;
        if (state.demo) {
            simulateDemoDecision(decision);
            return;
        }
        const review = state.ui.review;
        if (!review || review.kind !== "permission" || review.status !== "ready") return;
        if (inflightReviewKey) return;
        if (!D.ALLOWED_DECISIONS.includes(decision)) return;
        const binding = review.binding;
        if (binding.generation !== state.generation) {
            dispatch(
                { type: "REVIEW_RESULT", key: review.key, binding, kind: "stale", decision, message: "Connection refreshed.", now: System.Now() },
                { immediate: true, persist: false }
            );
            return;
        }
        const current = state.pendingPermissions[review.key];
        if (!current) {
            dispatch(
                { type: "REVIEW_RESULT", key: review.key, binding, kind: "resolved", decision, message: "Resolved elsewhere in OpenCode.", now: System.Now() },
                { immediate: true, persist: false }
            );
            return;
        }
        if (current.digest !== binding.digest || current.directory !== binding.location || current.sessionId !== binding.owner || current.requestId !== binding.requestId) {
            dispatch(
                { type: "REVIEW_RESULT", key: review.key, binding, kind: "changed", decision, message: "Request changed in OpenCode.", now: System.Now() },
                { immediate: true, persist: false }
            );
            return;
        }
        const preGate = writeGateState();
        if (!preGate.ok) {
            dispatch(
                { type: "REVIEW_RESULT", key: review.key, binding, kind: "unavailable", decision, message: preGate.reason, now: System.Now() },
                { immediate: true, persist: false }
            );
            return;
        }
        dispatch(
            { type: "REVIEW_LOCK", key: review.key, binding, decision, now: System.Now() },
            { immediate: true, persist: false }
        );
        if (!state.ui.review || state.ui.review.status !== "checking") return;
        inflightReviewKey = review.key;
        const gen = state.generation;

        runAsync(async () => {
            let result = null;
            try {
                const fresh = await transport.getPermission(binding.owner, binding.requestId, binding.location);
                if (disposed) return;
                if (gen !== state.generation || binding.generation !== state.generation) {
                    result = { kind: "stale", message: "Connection refreshed. Review this request again." };
                } else if (!fresh.ok) {
                    if (fresh.kind === "notFound") result = { kind: "conflict", message: "Resolved elsewhere in OpenCode." };
                    else if (fresh.kind === "unauthorized" || fresh.kind === "unavailable") result = { kind: "unavailable", message: "OpenCode is unavailable or read-only." };
                    else result = { kind: "unknown", message: "Could not verify the request state." };
                } else {
                    const norm = fresh.data;
                    if (
                        norm.digest !== binding.digest ||
                        norm.id !== binding.requestId ||
                        norm.sessionID !== binding.owner ||
                        norm.directory !== binding.location
                    ) {
                        result = { kind: "changed", message: "Request changed in OpenCode. Review it again." };
                    } else {
                        const gate = writeGateState();
                        if (!gate.ok) {
                            result = { kind: "unavailable", message: gate.reason };
                        } else {
                            dispatch({ type: "REVIEW_STATUS", status: "sending" }, { immediate: true, persist: false });
                            const reply = await transport.replyPermission({
                                sessionId: binding.owner,
                                requestId: binding.requestId,
                                directory: binding.location,
                                decision,
                                generation: state.generation,
                                expectedGeneration: binding.generation,
                                demo: false,
                                guard: () => {
                                    if (disposed) return { ok: false, reason: "Perch closed." };
                                    if (state.generation !== binding.generation) return { ok: false, reason: "Connection refreshed; review this request again." };
                                    const g = writeGateState();
                                    return g.ok ? { ok: true } : { ok: false, reason: g.reason };
                                },
                            });
                            if (disposed) return;
                            if (reply.ok) result = { kind: "accepted", message: "" };
                            else if (reply.kind === "conflict") result = { kind: "conflict", message: reply.reason || "Resolved elsewhere in OpenCode." };
                            else if (reply.kind === "unknown") result = { kind: "unknown", message: reply.reason || "Delivery could not be confirmed." };
                            else result = { kind: reply.kind === "unavailable" ? "unavailable" : "unknown", message: reply.reason || "Couldn't send the decision." };
                        }
                    }
                }
            } catch (error) {
                result = { kind: "unknown", message: "Delivery could not be confirmed." };
            }
            if (disposed) {
                inflightReviewKey = null;
                return;
            }
            if (!result) result = { kind: "unknown", message: "Delivery could not be confirmed." };
            if (gen !== state.generation) {
                if (state.ui.review && state.ui.review.binding && state.ui.review.binding.generation === binding.generation) {
                    dispatch(
                        {
                            type: "REVIEW_RESULT",
                            key: review.key,
                            binding,
                            kind: "stale",
                            decision,
                            message: "Connection refreshed. Review this request again.",
                            now: System.Now(),
                        },
                        { immediate: true, persist: false }
                    );
                }
                inflightReviewKey = null;
                return;
            }
            dispatch(
                {
                    type: "REVIEW_RESULT",
                    key: review.key,
                    binding,
                    kind: result.kind,
                    decision,
                    message: result.message,
                    now: System.Now(),
                },
                { immediate: true, persist: false }
            );
            inflightReviewKey = null;
            if (result.kind === "accepted" || result.kind === "conflict" || result.kind === "resolved") {
                reconcileLocationPermissions(binding.location);
            }
        });
    }

    const actions = {
        dragGrip,
        back() {
            dispatch({ type: "BACK", now: System.Now() }, { immediate: true, persist: false });
        },
        openRow(key) {
            const row = D.selectRows(state).find((item) => item.key === key);
            if (!row) return;
            if (row.state === "pending" && row.pending.length > 0) {
                actions.openReview(row.pending[0].key);
            } else {
                dispatch({ type: "OPEN_SESSION", key, now: System.Now() }, { immediate: true, persist: false });
            }
        },
        openReview(key) {
            dispatch({ type: "REVIEW_OPEN", key, now: System.Now() }, { immediate: true, persist: false });
        },
        openFirstPending() {
            const items = D.selectPendingItems(state);
            if (items.length > 0) actions.openReview(items[0].key);
        },
        nextReview() {
            dispatch({ type: "REVIEW_NEXT", now: System.Now() }, { immediate: true, persist: false });
        },
        allow() {
            submitReview("once");
        },
        deny() {
            submitReview("reject");
        },
        openInOpenCode(sessionId, directory) {
            void directory;
            if (state.demo) {
                dispatch({ type: "LINK_NOTICE", message: "Simulated preview: no OpenCode session is opened." }, { immediate: true, persist: false });
                return;
            }
            let opened = null;
            try {
                if (Tabs && typeof Tabs.Open === "function") {
                    opened = Tabs.Open({ server: "local", sessionId, focus: true });
                }
            } catch (error) {
                opened = null;
            }
            if (typeof opened === "string" && opened.length > 0) {
                dispatch({ type: "LINK_NOTICE", message: null }, { immediate: true, persist: false });
                dispatch({ type: "SET_NOTICE", message: null }, { immediate: true, persist: false });
            } else {
                dispatch(
                    { type: "LINK_NOTICE", message: "OpenCode couldn't open this session. Copy the session ID and select it in OpenCode." },
                    { immediate: true, persist: false }
                );
            }
        },
        copySessionId(sessionId) {
            try {
                System.CopyText(sessionId);
            } catch (error) {
                // clipboard unavailable
            }
            try {
                if (Toast && typeof Toast.Info === "function") Toast.Info("Session ID copied", "Find the session in OpenCode with this ID.");
            } catch (error) {
                // toast unavailable
            }
        },
        openPicker() {
            if (disposed) return;
            if (state.demo) {
                const items = Object.keys(state.sessions).map((key) => {
                    const rec = state.sessions[key];
                    return {
                        key,
                        sessionId: rec.id,
                        directory: rec.location.directory,
                        title: rec.title || rec.id,
                        project: D.projectName(rec.location.directory),
                        updated: rec.time && D.isNum(rec.time.updated) ? rec.time.updated : 0,
                    };
                });
                dispatch({ type: "OPEN_PICKER", now: System.Now() }, { immediate: true, persist: false });
                dispatch(
                    { type: "PICKER_STATE", patch: { items, query: "", nextCursor: null, loading: false, error: null, loaded: true } },
                    { immediate: true, persist: false }
                );
                return;
            }
            dispatch({ type: "OPEN_PICKER", now: System.Now() }, { immediate: true, persist: false });
            loadPickerPage("", { reset: true });
        },
        togglePin(item) {
            togglePin(item);
        },
        searchSubmit(text) {
            if (pickerDebounce) {
                pickerDebounce.cancel();
                pickerDebounce = null;
            }
            loadPickerPage(text, { reset: true });
        },
        searchChanged(text) {
            schedulePickerSearch(text);
        },
        loadMore() {
            if (state.demo) return;
            const cursor = state.ui.picker.nextCursor;
            if (!cursor || state.ui.picker.loading) return;
            loadPickerPage(state.ui.picker.query, { reset: false, cursor });
        },
        toggleCompact() {
            setPreference("compact", !state.preferences.compact);
        },
        toggleQuiet() {
            setPreference("quiet", !state.preferences.quiet);
        },
        retry() {
            if (state.demo) return;
            if (!isOwner) {
                if (claimOwnership()) onBecameOwner();
                return;
            }
            resnapshot({ reconnect: state.initialized });
        },
    };

    function buildModel(ownedElsewhere) {
        if (ownedElsewhere) {
            const baseState = {
                ...state,
                ui: { ...state.ui, level: "overview", review: null, selectedSessionKey: null },
            };
            return {
                state: baseState,
                rows: [],
                header: { ...D.selectHeader(state), running: 0, review: 0, pending: 0, marks: [] },
                review: null,
                run: null,
                empty: {
                    kind: "owned",
                    title: "Perch is active in another OpenCode window",
                    detail: "Only one window monitors local sessions. Close that window or use it to hand over.",
                    canRetry: false,
                },
                editor: searchEditor,
                picker: state.ui.picker,
                writable: false,
                writeReason: "Another OpenCode window owns monitoring.",
                canOpenLink: false,
                linkNotice: null,
                transition: { key: currentScreenKey() },
            };
        }
        const rows = D.selectRows(state);
        const header = D.selectHeader(state);
        const review = D.selectReview(state);
        const run = state.ui.selectedSessionKey ? D.selectRunDetail(state, state.ui.selectedSessionKey) : null;
        const empty = D.selectEmptyState(state);
        const gate = writeGateState();
        let canOpenLink = false;
        if (review && review.item) canOpenLink = canOpenSession(review.item.sessionId, review.item.directory);
        else if (run && run.session) canOpenLink = canOpenSession(run.session.id, run.session.location.directory);
        return {
            state,
            rows,
            header,
            review,
            run,
            empty,
            editor: searchEditor,
            picker: state.ui.picker,
            writable: gate.ok,
            writeReason: gate.reason,
            canOpenLink,
            linkNotice: state.ui.linkNotice,
            transition: { key: currentScreenKey() },
        };
    }

    function renderPerch(view, props, windowId) {
        // Read the signal so the host invalidates this surface; keep the returned tree reconciled
        // directly instead of behind a Memo so keyed presence transitions can play.
        changed.Version();
        reducedMotion = Boolean(view.reducedMotion);
        if (reveal && Math.abs(props.width - reveal.to.width) < 2 && Math.abs(props.height - reveal.to.height) < 2) {
            reveal.ready = true;
        }
        const ownedElsewhere = !isOwner && !state.demo;
        const edge = dock(area, position, props.height <= 36 ? 18 : 20);
        const card = viewRenderer.render(view, buildModel(ownedElsewhere), actions, { ...props, edge });
        return viewRenderer.revealCard(card, reducedMotion ? null : reveal, edge, props, reducedMotion ? 0 : compression);
    }

    // One frameless floating window; the native OS frame would add unwanted titlebar chrome.
    ctx.AddWindow({
        id: WINDOW_PRIMARY,
        title: "Perch",
        width: WINDOW_WIDTH,
        height: windowSize().height,
        minWidth: 130,
        minHeight: 36,
        resizable: false,
        alwaysOnTop: true,
        frameless: true,
        transparent: true,
        clickThrough: false,
        render: (view, props) => renderPerch(view, props, WINDOW_PRIMARY),
        onClose: () => {
            stopMove();
            stopReveal();
            drag = null;
            lastWindowHeight = null;
        },
    });

    ctx.AddCommand({
        id: "reset-position",
        title: "Perch: Reset position",
        run: () => {
            drag = null;
            showAt(windowSize(), null, true);
            placementStore.Set(position);
        },
    });

    if (area.width && area.height) {
        for (const side of ["top-left", "top-right", "bottom-left", "bottom-right"]) {
            ctx.AddCommand({
                id: "dock-" + side,
                title: "Perch: Move to " + side,
                description: "Keep this corner fixed when Perch expands",
                run: () => {
                    drag = null;
                    showAt(windowSize(), { x: area.x, y: area.y, right: side.endsWith("right"), bottom: side.startsWith("bottom") }, true);
                    placementStore.Set(position);
                },
            });
        }
    }

    const demoTitle = "Perch: Toggle simulated demo";
    ctx.AddCommand({
        id: "toggle",
        title: "Perch: Show / Hide Perch",
        description: "Show or hide the Perch session overview window",
        run: () => togglePerchWindow(),
    });
    ctx.AddCommand({
        id: "pin",
        title: "Perch: Pin sessions…",
        description: "Open Perch and choose up to five sessions to pin",
        run: () => {
            openPerchWindow();
            actions.openPicker();
        },
    });
    ctx.AddCommand({
        id: "quiet",
        title: "Perch: Toggle quiet mode",
        description: "Keep the review badge without system notifications",
        run: () => setPreference("quiet", !state.preferences.quiet),
    });
    ctx.AddCommand({
        id: "status",
        title: "Perch: Connection status",
        description: "Show local OpenCode connection and coverage status",
        run: () => {
            try {
                if (Toast && typeof Toast.Info === "function") Toast.Info("Perch connection", statusDescription());
            } catch (error) {
                // toast unavailable
            }
        },
    });
    ctx.AddCommand({
        id: "demo",
        title: demoTitle,
        description: "Toggle a read-only simulated preview; never appears automatically",
        run: () => toggleDemo(),
    });

    ctx.AddSettingsPage({
        id: "perch-settings",
        title: "Perch",
        description: "Watch five local OpenCode sessions and review permission requests.",
        render: (view) =>
            view.Memo(
                "perch-settings",
                `${changed.Version()}:${state.preferences.quiet ? 1 : 0}:${state.preferences.compact ? 1 : 0}:${state.demo ? 1 : 0}`,
                () => {
                    const rows = [
                        ui.settingsRow(
                            {
                                id: "settings-perch-quiet",
                                title: "Quiet mode",
                                description: "Keep the review badge without system notifications.",
                            },
                            ui.switch({
                                key: "perch-quiet-switch",
                                label: "Quiet mode",
                                checked: state.preferences.quiet,
                                onChange: view.Handler((event) => setPreference("quiet", event && event.checked === true)),
                            })
                        ),
                        ui.settingsRow(
                            {
                                id: "settings-perch-compact",
                                title: "Compact overview",
                                description: "Collapse the card to its header with five status marks.",
                            },
                            ui.switch({
                                key: "perch-compact-switch",
                                label: "Compact overview",
                                checked: state.preferences.compact,
                                onChange: view.Handler((event) => setPreference("compact", event && event.checked === true)),
                            })
                        ),
                        ui.settingsRow(
                            {
                                id: "settings-perch-status",
                                title: "Connection status",
                                description: statusDescription(),
                            },
                            ui.button({
                                key: "perch-settings-retry",
                                text: "Retry",
                                variant: "outline",
                                size: "small",
                                onPress: view.Handler(() => actions.retry()),
                            })
                        ),
                    ];
                    return ui.col({ w: "full", gap: 12, pad: 16 }, [
                        ui.settingsList({ title: "Perch" }, rows),
                        ui.text(
                            "Replies use the local server only and require the server-write capability and host consent. Perch sends only single-use Allow once or Deny decisions and never stores allow rules. Session IDs, preferences and pinned identifiers stay on this device; no telemetry, network calls, process launches or raw event logs.",
                            { size: 12, color: "text-weak", wrap: true }
                        ),
                    ]);
                }
            ),
    });

    // Subscriptions: subscribe first, buffer while snapshotting, only local server events.
    unsubscribeEvents = T.subscribeHostEvents(Server, handleHostEvent);
    try {
        const conn = Server.Connected.Connect((up) => onStreamConnected(up === true));
        if (conn) editorConnections.push(conn);
    } catch (error) {
        // optional signal
    }
    try {
        const conn = Servers.Changed.Connect(() => {
            if (disposed || !isOwner || state.demo) return;
            if (state.connection.state !== "live" && state.connection.state !== "empty" && state.connection.state !== "connecting") {
                nextReconcile = 0;
                scheduleDirtyRefresh();
            }
        });
        if (conn) editorConnections.push(conn);
    } catch (error) {
        // optional signal
    }
    try {
        const conn = Sessions.Changed.Connect((session) => {
            if (disposed || !isOwner || state.demo || !session) return;
            if (session.serverId && session.serverId !== "local") return;
            queueSessionDetail(session.id, session.directory);
        });
        if (conn) editorConnections.push(conn);
    } catch (error) {
        // optional signal
    }
    try {
        const conn = App.VisibilityChanged.Connect((visible) => {
            if (disposed || !isOwner || state.demo) return;
            if (visible === true && state.initialized) resnapshot({ reconnect: true });
        });
        if (conn) editorConnections.push(conn);
    } catch (error) {
        // optional signal
    }
    try {
        if (Windows && Windows.Changed && typeof Windows.Changed.Connect === "function") {
            const conn = Windows.Changed.Connect(() => {
                if (disposed) return;
                applyWindowSize(false);
            });
            if (conn) editorConnections.push(conn);
        }
    } catch (error) {
        // optional signal
    }
    try {
        const conn = searchEditor.Changed.Connect((text) => {
            if (disposed) return;
            if (state.ui.level === "picker") schedulePickerSearch(text);
        });
        editorConnections.push(conn);
        const submitted = searchEditor.Submitted.Connect((text) => {
            if (disposed || state.ui.level !== "picker") return;
            if (pickerDebounce) {
                pickerDebounce.cancel();
                pickerDebounce = null;
            }
            loadPickerPage(text, { reset: true });
        });
        editorConnections.push(submitted);
    } catch (error) {
        // editor signals optional
    }
    try {
        const conn = prefsStore.Changed.Connect(() => {
            if (disposed) return;
            const norm = D.normalizePreferences(prefsStore.Get());
            for (const name of ["quiet", "compact"]) {
                if (state.preferences[name] !== norm[name]) {
                    dispatch({ type: "SET_PREFERENCE", name, value: norm[name] }, { persist: false, immediate: true });
                }
            }
        });
        if (conn) editorConnections.push(conn);
        const pinsConn = pinsStore.Changed.Connect(() => {
            if (disposed) return;
            const pins = D.normalizePins(pinsStore.Get());
            dispatch({ type: "PIN_SET", pins }, { persist: false, immediate: true });
        });
        if (pinsConn) editorConnections.push(pinsConn);
    } catch (error) {
        // store signals optional
    }

    ctx.Disposing.Connect(() => {
        if (disposed) return;
        disposed = true;
        for (const entry of Array.from(timers)) {
            if (entry && entry.token) entry.token.cancel();
        }
        timers.clear();
        if (publishTimer) {
            publishTimer.cancel();
            publishTimer = null;
        }
        if (notifyTimer) {
            notifyTimer.cancel();
            notifyTimer = null;
        }
        if (dirtyTimer) {
            dirtyTimer.cancel();
            dirtyTimer = null;
        }
        if (detailTimer) {
            detailTimer.cancel();
            detailTimer = null;
        }
        if (pickerDebounce) {
            pickerDebounce.cancel();
            pickerDebounce = null;
        }
        try {
            if (typeof unsubscribeEvents === "function") unsubscribeEvents();
        } catch (error) {
            // already removed
        }
        for (const connection of editorConnections) {
            try {
                if (connection && typeof connection.Disconnect === "function") connection.Disconnect();
            } catch (error) {
                // already gone
            }
        }
        if (isOwner) {
            try {
                const cur = ownerRecord();
                if (cur.token === token) ownerMem.Set({ token: "", at: 0 });
            } catch (error) {
                // ignore
            }
        }
        isOwner = false;
    });

    // Ownership: exactly one host window runs the monitor; the lease hands over if it closes.
    if (claimOwnership()) onBecameOwner();
    schedule(1, ownerTick);
});
