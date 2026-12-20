const D = require("./domain.js");

function createView(ui) {
    let reduceMotion = false;
    function motion() {
        return !reduceMotion;
    }
    const C = {
        surface: ui.hex("#181A20"),
        outline: ui.hex("#363A45"),
        block: ui.hex("#111319"),
        hover: ui.hex("#303440"),
        press: ui.hex("#3B4050"),
        text: ui.hex("#F3F3F3"),
        secondary: ui.hex("#ADB4C4"),
        progress: ui.hex("#91B7FF"),
        success: ui.hex("#6CDDB7"),
        review: ui.hex("#FFC266"),
        failure: ui.hex("#FF8984"),
    };

    let edge;
    const ROOT = Object.freeze({
        w: "full",
        h: "full",
        fill: C.surface,
        border: C.outline,
        borderWidth: 1,
        radius: 20,
        clip: true,
        shadow: "floating",
        color: C.text,
        direction: "col",
    });

    const HEADER = Object.freeze({
        h: 44,
        px: 14,
        align: "center",
        gap: 6,
        shrink: false,
    });

    const ROW = Object.freeze({
        h: 38,
        px: 14,
        align: "center",
        gap: 8,
        focusable: true,
        role: "button",
        hover: C.hover,
        press: C.press,
        hoverTransition: 0.16,
    });

    const LABEL = Object.freeze({ size: 12, color: C.secondary });
    const TITLE = Object.freeze({ size: 14, weight: "medium", color: C.text });
    const SMALL = Object.freeze({ size: 12, color: C.secondary });
    const MUTED = Object.freeze({ size: 13, color: C.secondary });
    const BODY = Object.freeze({ w: "full", grow: 1, gap: 8, pad: 14 });
    const FOOTER = Object.freeze({ w: "full", px: 14, py: 10, align: "center", gap: 8, shrink: false });

    function stateColor(state) {
        if (state === "pending") return C.review;
        if (state === "running") return C.progress;
        if (state === "retrying") return C.review;
        if (state === "failed" || state === "interrupted") return C.failure;
        if (state === "completed") return C.success;
        return C.secondary;
    }

    function connectionInfo(state) {
        const conn = state.connection;
        if (state.demo) return { glyph: "◇", label: "Simulated demo data", color: C.review };
        if (conn.state === "live" || conn.state === "empty") return { glyph: "●", label: "Connected to local OpenCode", color: C.success };
        if (conn.state === "stale") return { glyph: "○", label: "Offline — last sync " + (D.formatClock(conn.lastSync) || "unknown"), color: C.secondary };
        if (conn.state === "unauthorized") return { glyph: "!", label: "OpenCode needs authorization", color: C.review };
        if (conn.state === "malformed") return { glyph: "?", label: "Unexpected response from OpenCode", color: C.review };
        if (conn.state === "connecting") return { glyph: "…", label: "Connecting to OpenCode", color: C.secondary };
        if (conn.state === "demo") return { glyph: "◇", label: "Simulated demo data", color: C.review };
        return { glyph: "×", label: "OpenCode service unavailable", color: C.failure };
    }

    function reviewTitle(review) {
        const status = review.status;
        if (review.kind === "permission") {
            if (status === "accepted") return review.decision === "reject" ? "Denied" : "Allowed once";
            if (status === "conflict" || status === "resolved") return "Resolved elsewhere";
            if (status === "changed") return "Request changed";
            if (status === "stale") return "Review again";
            if (status === "unavailable" || status === "refused") return "Couldn't send";
            if (status === "unknown") return "Delivery not confirmed";
            return "Permission needed";
        }
        if (status === "conflict" || status === "resolved") return "Resolved elsewhere";
        if (status === "changed") return "Question changed";
        if (status === "stale") return "Review again";
        return "Answer needed";
    }

    function textNode(content, props) {
        return ui.text(content, props || {});
    }

    function screenWrap(model, children) {
        const screen = model.transition ? model.transition.key : model.state.ui.level;
        const mode = model.state.preferences.compact ? "small" : "full";
        return ui.col({
            key: "perch-content-" + screen + "-" + mode,
            w: "full", h: "full", gap: 0,
            enter: motion() ? "fade" : undefined,
        }, children);
    }

    const icons = {
        "!": "circle-exclamation", "?": "help", "×": "circle-x", "✓": "circle-check",
        "◌": "refresh", "↻": "refresh", "⊘": "circle-ban-sign", "·": "clock",
        "◉": "status-active", "◇": "status", "○": "status", "…": "clock",
    };

    function glyphNode(glyph, color, label, extra = {}) {
        const size = extra.size || 16;
        if (glyph === "●") return ui.box({ w: 7, h: 7, radius: 4, fill: color, label }, []);
        return ui.box({ w: extra.w || 20, h: size, align: "center", justify: "center", label }, [
            ui.icon(icons[glyph] || "status", { size, color }),
        ]);
    }

    function buttonNode(spec) {
        const small = spec.size === "small";
        const ghost = spec.variant === "ghost";
        const text = spec.text || "";
        const disabled = spec.disabled === true;
        const props = {
            key: spec.key,
            role: "button",
            focusable: true,
            label: spec.label || text || spec.key || "Action",
            h: small ? 26 : 34,
            px: small ? 10 : 16,
            radius: small ? 13 : 17,
            align: "center",
            justify: "center",
            hover: C.hover,
            press: C.press,
            hoverTransition: motion() ? 0.16 : "instant",
            color: C.text,
            disabled,
            opacity: disabled ? 0.5 : 1,
            cursor: disabled ? "not-allowed" : "pointer",
            layout: motion(),
        };
        if (motion()) {
            props.pressScale = 0.97;
            props.bounce = 0.2;
        }
        if (!disabled && typeof spec.onPress === "function") props.onPress = spec.onPress;
        const arrow = spec.key === "expand" || spec.key === "compact";
        if (arrow || spec.key === "back") {
            return ui.box({ ...props, w: 26, px: 0, fill: C.block, help: props.label }, [
                ui.box({ rotate: arrow ? edge.angle + (spec.key === "compact" ? 180 : 0) : 0 }, [
                    ui.icon(arrow ? "chevron-down" : "arrow-left", { size: 16, color: C.text }),
                ]),
            ]);
        }
        const deny = spec.key === "deny";
        const allow = spec.key === "allow-once";
        if (!ghost) {
            props.fill = deny ? ui.hex("#342329") : allow ? ui.hex("#19332F") : C.hover;
            props.border = deny ? ui.hex("#60353D") : allow ? ui.hex("#27544B") : C.outline;
            props.hover = C.press;
            props.borderWidth = 1;
        }
        return ui.box(props, [
            ui.text(text, {
                size: small ? 12 : 13,
                weight: "medium",
                color: deny ? C.failure : allow ? C.success : ghost ? C.secondary : C.text,
                noWrap: true,
                dir: "auto",
            }),
        ]);
    }

    function backButton(view, actions, label) {
        return buttonNode({
            key: "back",
            label: label || "Back",
            variant: "ghost",
            size: "small",
            onPress: view.Handler(() => actions.back()),
        });
    }

    function headerNode(view, model, actions, opts) {
        const state = model.state;
        const header = model.header;
        const conn = connectionInfo(state);
        const compact = Boolean(opts && opts.compact);
        const grip = ui.box({
            key: "grip", w: 22, h: 26, align: "center", justify: "center",
            radius: 8, hover: C.hover, cursor: "grab", label: "Drag Perch",
            onDrag: view.Handler((event) => actions.dragGrip(event)),
        }, [ui.icon("dot-grid", { size: 16, color: C.secondary })]);
        const children = [grip];
        if (compact) {
            const active = model.rows.find((row) => row.state === "running");
            const timer = active && active.elapsedMs !== undefined ? D.formatElapsed(active.elapsedMs) : "";
            const summary = header.running + " running, " + header.review + " needs review";
            const marks = header.marks.map((mark) => ui.box({
                key: "mark-" + mark.key, w: 16, h: 22, align: "center", justify: "center",
                label: mark.label, help: mark.label, radius: 6, hover: C.hover, role: "button", focusable: true,
                loop: motion() && (mark.state === "running" || mark.state === "retrying") ? "spin:2.4" : undefined,
                onPress: view.Handler(() => actions.openRow(mark.key)),
            }, [glyphNode(mark.glyph, stateColor(mark.state), mark.label, { w: 16, size: 14 })]));
            children.push(ui.row({ key: "marks", gap: 3, shrink: true, minW: 0, clip: true }, marks));
            children.push(ui.spacer());
            if (state.demo) children.push(textNode("SIM", { size: 10, color: C.review }));
            const caption = header.review ? header.review + " review" : timer || (header.running ? header.running + " live" : header.retrying ? "Retrying" : "Idle");
            const offline = state.connection.state === "stale" || (model.empty && model.empty.kind !== "empty");
            children.push(textNode(offline ? (state.connection.state === "connecting" ? "Sync…" : "Offline") : caption, {
                size: 12, color: header.review ? C.review : C.text, tabular: true, truncate: true, label: summary,
            }));
            children.push(buttonNode({ key: "expand", label: "Expand overview", variant: "ghost", size: "small",
                onPress: view.Handler(() => actions.toggleCompact()) }));
            return ui.row({ ...HEADER, key: "header", h: 34, px: 6, gap: 3, label: summary + ", " + conn.label }, children);
        }
        children.push(glyphNode("◉", header.running > 0 ? C.progress : C.secondary, "Perch status"));
        children.push(textNode(`${header.running} running`, { size: 13, weight: "medium", color: C.text, tabular: true }));
        if (header.review > 0) {
            children.push(
                ui.box(
                    {
                        key: "review-link", fill: ui.hex("#372D20"),
                        role: "button",
                        focusable: true,
                        label: `${header.review} needs review`,
                        hover: C.hover,
                        press: C.press,
                        hoverTransition: motion() ? 0.16 : "instant",
                        pressScale: motion() ? 0.97 : undefined,
                        bounce: motion() ? 0.2 : undefined,
                        layout: motion(),
                        px: 8,
                        h: 26,
                        radius: 13,
                        align: "center",
                        onPress: view.Handler(() => actions.openFirstPending()),
                    },
                    [textNode(`${header.review} needs review`, { size: 12, weight: "medium", color: C.review, tabular: true })]
                )
            );
        }
        children.push(ui.spacer());
        if (state.demo) {
            children.push(textNode("SIM", { size: 11, weight: "semibold", color: C.review, label: "Simulated data" }));
        }
        children.push(glyphNode(conn.glyph, conn.color, conn.label));
        children.push(
            buttonNode({
                key: "compact",
                label: "Compact overview",
                variant: "ghost",
                size: "small",
                onPress: view.Handler(() => actions.toggleCompact()),
            })
        );
        const summary = `Perch overview: ${header.running} running, ${header.review} needs review, ${conn.label}`;
        return ui.row(
            {
                ...HEADER,
                key: "header",
                h: 44,
                gap: 6,
                label: summary,
                layout: motion(),
            },
            children
        );
    }

    function footerNode(view, model, actions) {
        const state = model.state;
        const children = [];
        if (state.demo) {
            children.push(textNode("SIMULATED · no requests are sent", { size: 12, color: C.review }));
        } else if (state.connection.state === "stale") {
            children.push(textNode("Offline · last sync " + (D.formatClock(state.connection.lastSync) || "unknown"), { size: 12, color: C.secondary, grow: 1, truncate: true }));
            children.push(buttonNode({ key: "retry", text: "Retry", size: "small", variant: "ghost", onPress: view.Handler(() => actions.retry()) }));
        } else if (state.connection.degraded && state.connection.degraded.length > 0) {
            children.push(textNode("Partial coverage: " + state.connection.degraded.map(D.singleLine).join(", "), { size: 12, color: C.review, grow: 1, truncate: true }));
        }
        return ui.row({ ...FOOTER, key: "footer", layout: motion() }, children);
    }

    function rowNode(view, row, actions, now) {
        const color = stateColor(row.state);
        const elapsed = row.elapsedMs !== undefined ? D.formatElapsed(row.elapsedMs) : "";
        const finished = ["failed", "completed", "interrupted"].includes(row.state);
        const minutes = Math.max(0, Math.floor((now - row.updated) / 60000));
        const age = minutes < 1 ? "now" : minutes < 60 ? minutes + "m" : Math.floor(minutes / 60) + "h";
        const clock = finished && row.updated ? age : elapsed;
        const child = row.childLabel ? `Child: ${row.childLabel}` : "";
        const label = `${row.project}. ${row.fullTitle}${child ? " (" + child + ")" : ""}. ${row.stateLabel}. ${row.activityText}${elapsed ? " " + elapsed : ""}`;
        const spinning = motion() && (row.state === "running" || row.state === "retrying");
        const glyph = spinning
            ? ui.box(
                  {
                      key: "glyph",
                      w: 20,
                      h: 20,
                      align: "center",
                      justify: "center",
                      shrink: false,
                      loop: row.state === "retrying" ? "spin:1.8" : "spin:2.4",
                  },
                  [glyphNode(row.glyph, color, row.stateLabel, { size: 14, w: 20 })]
              )
            : glyphNode(row.glyph, color, row.stateLabel, { size: 14 });
        const middle = [
            textNode(row.activityText, {
                size: 13,
                color: row.state === "pending" ? C.review : row.state === "failed" || row.state === "interrupted" ? C.failure : C.text,
                truncate: true,
                noWrap: true,
                dir: "auto",
            }),
        ];
        if (child) {
            middle.push(textNode(child, { size: 12, color: C.secondary, truncate: true, noWrap: true, dir: "auto" }));
        }
        const children = [
            glyph,
            textNode(row.project, { w: 104, size: 13, weight: "medium", color: C.text, truncate: true, dir: "auto" }),
            ui.col({ grow: 1, gap: 0, shrink: true, minW: 0 }, middle),
            textNode(clock, { w: 42, size: 12, color: C.secondary, tabular: true, textAlign: "end", label: elapsed ? `${row.stateLabel} ${elapsed}` : row.stateLabel }),
            ui.icon("chevron-right", { size: 14, color: C.secondary }),
        ];
        return ui.row(
            {
                ...ROW,
                key: row.key,
                label,
                onPress: view.Handler(() => actions.openRow(row.key)),
                layout: motion(),
                enter: motion() ? "fade slide-up" : undefined,
                exit: motion() ? "fade" : undefined,
                hoverTransition: motion() ? 0.16 : "instant",
                pressScale: motion() ? 0.985 : undefined,
                bounce: motion() ? 0.18 : undefined,
            },
            children
        );
    }

    function renderOverview(view, model, actions) {
        const compact = model.state.preferences.compact;
        if (compact) {
            return ui.frame(
                {
                    ...ROOT, corners: edge.corners,
                    h: 36,
                    minH: 36,
                    key: "perch-root",
                    label: `Perch overview: ${model.header.running} running, ${model.header.review} needs review`,
                    keys: ["Escape"],
                    onKey: view.Handler(() => actions.back()),
                    layout: motion(),
                },
                [screenWrap(model, [headerNode(view, model, actions, { compact: true })])]
            );
        }
        const rows = model.rows.map((row) => rowNode(view, row, actions, model.state.now));
        const body = ui.col({ key: "rows", w: "full", grow: 1, gap: 0, scrollY: true, py: 2, layout: motion() }, rows);
        return ui.frame(
            {
                ...ROOT, corners: edge.corners,
                key: "perch-root",
                label: `Perch overview: ${model.header.running} running, ${model.header.review} needs review`,
                keys: ["Escape"],
                onKey: view.Handler(() => actions.back()),
                layout: motion(),
            },
            [screenWrap(model, [headerNode(view, model, actions, { compact: false }), body, ...(model.state.demo || model.state.connection.state === "stale" || model.state.connection.degraded.length ? [footerNode(view, model, actions)] : [])])]
        );
    }

    function renderEmpty(view, model, actions) {
        const empty = model.empty;
        const conn = connectionInfo(model.state);
        const children = [
            glyphNode(conn.glyph, conn.color, empty.title, {size: 24, w: 24}),
            textNode(empty.title, { size: 14, weight: "medium", color: C.text, textAlign: "center" }),
            textNode(empty.detail, { size: 12, color: C.secondary, textAlign: "center", wrap: true }),
        ];
        const buttons = [];
        if (empty.kind === "empty") {
            buttons.push(ui.spacer());
            buttons.push(
                buttonNode({
                    key: "choose-sessions",
                    text: "Choose sessions",
                    variant: "outline",
                    size: "normal",
                    onPress: view.Handler(() => actions.openPicker()),
                })
            );
        }
        if (empty.canRetry) {
            if (empty.kind !== "empty") buttons.push(ui.spacer());
            buttons.push(
                buttonNode({
                    key: "retry",
                    text: "Retry",
                    variant: empty.kind === "empty" ? "ghost" : "outline",
                    size: "normal",
                    onPress: view.Handler(() => actions.retry()),
                })
            );
        }
        if (buttons.length) children.push(ui.row({ key: "empty-actions", w: "full", align: "center", gap: 8, layout: motion() }, buttons));
        const body = ui.col(
            {
                key: "empty-body",
                w: "full",
                grow: 1,
                pad: 20,
                gap: 10,
                align: "center",
                justify: "center",
                layout: motion(),
                enter: motion() ? "fade slide-up" : undefined,
            },
            children
        );
        return ui.frame(
            {
                ...ROOT, corners: edge.corners,
                key: "perch-root",
                label: empty.title,
                keys: ["Escape"],
                onKey: view.Handler(() => actions.back()),
                layout: motion(),
            },
            [screenWrap(model, [headerNode(view, model, actions, { compact: false }), body])]
        );
    }

    function renderRun(view, model, actions) {
        const run = model.run;
        const row = run.row;
        if (!run || !row) return renderOverview(view, model, actions);
        const color = stateColor(row.state);
        const elapsed = row.elapsedMs !== undefined ? D.formatElapsed(row.elapsedMs) : "";
        const headerChildren = [
            backButton(view, actions, "Back to overview"),
            glyphNode(row.glyph, color, row.stateLabel, { size: 16, w: 22 }),
        ];
        if ((row.state === "running" || row.state === "retrying") && motion()) {
            headerChildren.push(ui.loader({ size: 14, label: "Unknown progress" }));
        }
        if (model.state.demo) {
            headerChildren.push(textNode("SIMULATED", { size: 11, weight: "semibold", color: C.review, label: "Simulated data" }));
        }
        headerChildren.push(
            ui.col({ grow: 1, gap: 0, shrink: true, minW: 0 }, [
                textNode(row.activityText, { size: 14, weight: "medium", color: C.text, truncate: true, noWrap: true, dir: "auto" }),
                textNode(row.fullTitle, { size: 12, color: C.secondary, truncate: true, noWrap: true, dir: "auto" }),
            ])
        );
        if (elapsed) headerChildren.push(textNode(elapsed, { size: 12, color: C.secondary, tabular: true }));
        const header = ui.row({ ...HEADER, key: "run-header", h: 52, layout: motion() }, headerChildren);

        const bodyChildren = [];
        bodyChildren.push(textNode(row.fullTitle, { size: 13, color: C.text, wrap: true, selectable: true, dir: "auto" }));
        bodyChildren.push(textNode(`Model: ${row.modelLabel || "Unknown"}`, { size: 12, color: C.secondary, truncate: true }));
        bodyChildren.push(textNode(row.stateLabel, { size: 12, color, weight: "medium" }));
        if (row.state === "completed") {
            bodyChildren.push(textNode(elapsed ? `Verified successful turn · ${elapsed}` : "Verified successful turn", { size: 12, color: C.success }));
        } else if (row.state === "failed" || row.state === "interrupted") {
            bodyChildren.push(textNode(elapsed ? `${row.stateLabel} · ${elapsed}` : row.stateLabel, { size: 12, color: C.failure }));
        }
        bodyChildren.push(ui.divider({ color: C.outline }));
        const activities = run.activities || [];
        if (activities.length === 0) {
            bodyChildren.push(textNode("No tool activity yet.", { ...SMALL }));
        } else {
            for (const act of activities) {
                const actColor = act.status === "success" ? C.success : act.status === "failed" ? C.failure : C.progress;
                const actGlyph = act.status === "success" ? "✓" : act.status === "failed" ? "×" : "◌";
                const dur = act.durationMs !== undefined ? D.formatElapsed(act.durationMs) : "";
                const actGlyphNode =
                    act.status === "running" && motion()
                        ? ui.box({ w: 16, h: 16, align: "center", justify: "center", shrink: false, loop: "spin:1.8" }, [
                              glyphNode(actGlyph, actColor, act.status, { w: 16, size: 14 }),
                          ])
                        : glyphNode(actGlyph, actColor, act.status, { w: 16, size: 14 });
                bodyChildren.push(
                    ui.row(
                        {
                            key: "act-" + act.callId,
                            w: "full",
                            align: "center",
                            gap: 8,
                            h: 24,
                            layout: motion(),
                            enter: motion() ? "fade slide-up" : undefined,
                        },
                        [
                            actGlyphNode,
                            textNode(act.summary, { grow: 1, size: 13, color: C.text, truncate: true, noWrap: true, dir: "auto" }),
                            textNode(dur, { size: 12, color: C.secondary, tabular: true }),
                        ]
                    )
                );
            }
        }
        if (!model.canOpenLink) {
            bodyChildren.push(textNode("OpenCode couldn't verify a direct session link here. Copy the session ID and select the session in OpenCode.", { size: 12, color: C.secondary, wrap: true }));
        }
        if (model.linkNotice) {
            bodyChildren.push(textNode(D.safeText(model.linkNotice), { size: 12, color: C.review, wrap: true }));
        }
        const body = ui.col(
            { ...BODY, key: "run-body", scrollY: true, layout: motion(), enter: motion() ? "fade slide-up" : undefined },
            bodyChildren
        );
        const footerChildren = [
            buttonNode({ key: "all-sessions", text: "All sessions", variant: "outline", size: "normal", onPress: view.Handler(() => actions.back()) }),
            ui.spacer(),
        ];
        if (model.canOpenLink) {
            footerChildren.push(
                buttonNode({
                    key: "open-run",
                    text: "Open run ↗",
                    variant: "outline",
                    size: "normal",
                    label: "Open run in OpenCode",
                    onPress: view.Handler(() => actions.openInOpenCode(row.sessionId, row.directory)),
                })
            );
        } else {
            footerChildren.push(
                buttonNode({
                    key: "copy-id",
                    text: "Copy session ID",
                    variant: "outline",
                    size: "normal",
                    onPress: view.Handler(() => actions.copySessionId(row.sessionId)),
                })
            );
        }
        return ui.frame(
            {
                ...ROOT, corners: edge.corners,
                key: "perch-root",
                label: `${row.stateLabel}: ${row.fullTitle}`,
                keys: ["Escape"],
                onKey: view.Handler(() => actions.back()),
                layout: motion(),
            },
            [screenWrap(model, [header, body, ui.row({ ...FOOTER, key: "run-footer", layout: motion() }, footerChildren)])]
        );
    }

    function fieldBlock(label, value, opts) {
        if (!value) return null;
        const style = opts && opts.mono
            ? { size: 12, color: C.text, mono: true, wrap: true, selectable: true, dir: "ltr", lineHeight: 18 }
            : { size: 13, color: C.text, wrap: true, selectable: true, dir: "auto" };
        return ui.col({ w: "full", gap: 2 }, [
            textNode(label, { size: 12, color: C.secondary }),
            textNode(value, style),
        ]);
    }

    function renderReview(view, model, actions) {
        const review = model.review;
        const item = review.item;
        const ft = item.fullTarget || (review.kind === "permission" ? D.summarizePermission(item) : D.summarizeForm(item));
        const color = C.review;
        const headerChildren = [
            backButton(view, actions, "Back"),
            glyphNode(review.kind === "form" ? "?" : "!", color, review.kind === "form" ? "Answer needed" : "Permission needed", { size: 16, w: 22 }),
            textNode(reviewTitle(review), { ...TITLE, grow: 1, truncate: true }),
        ];
        if (model.state.demo) {
            headerChildren.push(textNode("SIMULATED", { size: 11, weight: "semibold", color: C.review, label: "Simulated data" }));
        }
        if (review.total > 1) {
            headerChildren.push(textNode(`${review.index !== null && review.index !== undefined ? review.index + 1 : "–"} of ${review.total}`, { size: 12, color: C.secondary, tabular: true }));
        }
        if (review.status === "ready" && review.total > 1) {
            headerChildren.push(
                buttonNode({
                    key: "next-review",
                    text: "Next",
                    variant: "ghost",
                    size: "small",
                    label: "Next pending request",
                    onPress: view.Handler(() => actions.nextReview()),
                })
            );
        }
        const header = ui.row({ ...HEADER, key: "review-header", h: 44, layout: motion() }, headerChildren);
        const bodyChildren = [];
        bodyChildren.push(textNode(item.project || D.projectName(item.directory), { size: 12, color: C.secondary, truncate: true, dir: "auto" }));
        bodyChildren.push(textNode(D.safeText(item.sessionTitle || item.sessionId), { size: 14, weight: "medium", color: C.text, wrap: true, selectable: true, dir: "auto" }));
        if (item.childLabel) {
            bodyChildren.push(textNode(`Child owner: ${D.safeText(item.fullChildLabel || item.childLabel)}`, { size: 12, color: C.review, wrap: true, dir: "auto" }));
        }
        bodyChildren.push(ui.divider({ color: C.outline }));

        if (review.kind === "form") {
            bodyChildren.push(fieldBlock("Question", ft.fullTitle || D.safeText(item.title)));
            if (ft.fieldCount !== undefined) {
                bodyChildren.push(textNode(ft.fieldCount === 1 ? "1 question" : `${ft.fieldCount} questions`, { size: 12, color: C.secondary }));
            }
            if (Array.isArray(ft.fullLabels)) {
                for (const label of ft.fullLabels) {
                    bodyChildren.push(textNode("• " + label, { size: 13, color: C.text, wrap: true, dir: "auto" }));
                }
            }
            bodyChildren.push(textNode("Answer this in OpenCode. Perch never submits form answers.", { size: 12, color: C.secondary, wrap: true }));
            if (!model.canOpenLink) {
                bodyChildren.push(textNode("OpenCode couldn't verify a direct link. Copy the session ID and select this session in OpenCode.", { size: 12, color: C.secondary, wrap: true }));
            }
            if (model.linkNotice) bodyChildren.push(textNode(D.safeText(model.linkNotice), { size: 12, color: C.review, wrap: true }));
            const footerChildren = [
                buttonNode({ key: "all-sessions", text: "All sessions", variant: "outline", size: "normal", onPress: view.Handler(() => actions.back()) }),
                ui.spacer(),
            ];
            if (model.canOpenLink) {
                footerChildren.push(
                    buttonNode({
                        key: "answer-open",
                        text: "Answer in OpenCode",
                        variant: "outline",
                        size: "normal",
                        onPress: view.Handler(() => actions.openInOpenCode(item.sessionId, item.directory)),
                    })
                );
            }
            footerChildren.push(
                buttonNode({
                    key: "copy-session",
                    text: "Copy session ID",
                    variant: "outline",
                    size: "normal",
                    onPress: view.Handler(() => actions.copySessionId(item.sessionId)),
                })
            );
            const body = ui.col(
                { ...BODY, key: "review-body", scrollY: true, layout: motion(), enter: motion() ? "fade slide-up" : undefined },
                bodyChildren
            );
            return ui.frame(
                {
                    ...ROOT, corners: edge.corners,
                    key: "perch-root",
                    label: "Answer needed in OpenCode",
                    keys: ["Escape"],
                    onKey: view.Handler(() => actions.back()),
                    layout: motion(),
                },
                [screenWrap(model, [header, body, ui.row({ ...FOOTER, key: "review-footer", layout: motion() }, footerChildren)])]
            );
        }

        const target = ft.action ? D.safeText(ft.action) : "";
        bodyChildren.push(fieldBlock("Tool", target));
        if (ft.command) {
            bodyChildren.push(
                ui.col({ w: "full", gap: 2 }, [
                    textNode("Target / command", { size: 12, color: C.secondary }),
                    textNode(ft.command, {
                        size: 12,
                        color: C.text,
                        mono: true,
                        wrap: true,
                        selectable: true,
                        dir: "ltr",
                        lineHeight: 18,
                    }),
                ])
            );
        } else {
            bodyChildren.push(textNode("(no target listed)", { size: 12, color: C.secondary }));
        }
        if (ft.message) bodyChildren.push(fieldBlock("Message", ft.message));
        if (ft.source) bodyChildren.push(fieldBlock("Source", ft.source));
        if (ft.save) {
            const saveBlock = fieldBlock("Scope patterns", ft.save, { mono: true });
            if (saveBlock) bodyChildren.push(saveBlock);
        }
        if (ft.metadata) {
            const metaBlock = fieldBlock("Metadata", ft.metadata, { mono: true });
            if (metaBlock) bodyChildren.push(metaBlock);
        }
        if (model.linkNotice) bodyChildren.push(textNode(D.safeText(model.linkNotice), { size: 12, color: C.review, wrap: true }));

        let footerNode;
        let bodyNotice = null;
        if (review.status === "checking") {
            bodyNotice = "Checking status…";
        } else if (review.status === "sending") {
            bodyNotice = "Sending…";
        } else if (review.status === "accepted") {
            bodyNotice = review.decision === "reject" ? "Denied." : "Allowed once.";
        } else if (review.status === "conflict" || review.status === "resolved") {
            bodyNotice = "Resolved elsewhere in OpenCode.";
        } else if (review.status === "changed") {
            bodyNotice = "This request changed in OpenCode. Review it again before deciding.";
        } else if (review.status === "stale") {
            bodyNotice = "Connection state changed. Review this request again.";
        } else if (review.status === "unavailable" || review.status === "refused") {
            bodyNotice = "Couldn't send the decision. It was not retried; review the request again if it is still pending.";
        } else if (review.status === "unknown") {
            bodyNotice = "Delivery could not be confirmed. It was not retried automatically; check OpenCode and review again if still pending.";
        }

        if (bodyNotice) {
            bodyChildren.push(
                textNode(bodyNotice, {
                    size: 12,
                    color: review.status === "accepted" ? C.success : review.status === "conflict" || review.status === "resolved" ? C.secondary : C.review,
                    wrap: true,
                })
            );
        }
        if (ft.ambiguous) {
            bodyChildren.push(textNode("Scope is incomplete. Review this request in OpenCode before deciding.", { size: 12, color: C.review, wrap: true }));
        }
        if (review.status === "ready" && ft.ambiguous) {
            footerNode = ui.row({ ...FOOTER, key: "review-footer", layout: motion() }, [
                buttonNode({ key: "all-sessions", text: "All sessions", variant: "outline", size: "normal", onPress: view.Handler(() => actions.back()) }),
                ui.spacer(),
                buttonNode({ key: "copy-session", text: "Copy session ID", variant: "outline", size: "normal", onPress: view.Handler(() => actions.copySessionId(item.sessionId)) }),
            ]);
        } else if (review.status === "ready") {
            if (!model.writable) {
                bodyChildren.push(textNode(model.writeReason || "Decisions are disabled while offline or read-only.", { size: 12, color: C.review, wrap: true }));
            }
            footerNode = ui.row({ ...FOOTER, key: "review-footer", layout: motion() }, [
                buttonNode({
                    key: "deny",
                    text: "Deny",
                    variant: "outline",
                    size: "normal",
                    disabled: !model.writable,
                    onPress: view.Handler(() => actions.deny()),
                }),
                ui.spacer(),
                buttonNode({
                    key: "allow-once",
                    text: "Allow once",
                    variant: "outline",
                    size: "normal",
                    disabled: !model.writable,
                    onPress: view.Handler(() => actions.allow()),
                }),
            ]);
        } else if (review.status === "checking" || review.status === "sending") {
            footerNode = ui.row({ ...FOOTER, key: "review-footer", layout: motion() }, [
                textNode(review.status === "checking" ? "Checking status…" : "Sending…", { size: 13, color: C.secondary }),
            ]);
        } else {
            footerNode = ui.row({ ...FOOTER, key: "review-footer", layout: motion() }, [
                buttonNode({ key: "all-sessions", text: "All sessions", variant: "outline", size: "normal", onPress: view.Handler(() => actions.back()) }),
                ui.spacer(),
                buttonNode({ key: "copy-session", text: "Copy session ID", variant: "outline", size: "normal", onPress: view.Handler(() => actions.copySessionId(item.sessionId)) }),
            ]);
        }
        const body = ui.col(
            { ...BODY, key: "review-body", scrollY: true, layout: motion(), enter: motion() ? "fade slide-up" : undefined },
            bodyChildren
        );
        return ui.frame(
            {
                ...ROOT, corners: edge.corners,
                key: "perch-root",
                label: reviewTitle(review),
                keys: ["Escape"],
                onKey: view.Handler(() => actions.back()),
                layout: motion(),
            },
            [screenWrap(model, [header, body, footerNode])]
        );
    }

    function renderPicker(view, model, actions) {
        const state = model.state;
        const picker = model.picker || state.ui.picker;
        const headerChildren = [
            backButton(view, actions, "Back to overview"),
            textNode("Pin sessions", { ...TITLE, grow: 1 }),
            ...(state.demo ? [textNode("SIMULATED", { size: 11, weight: "semibold", color: C.review, label: "Simulated data" })] : []),
            textNode(`${state.pins.length}/${D.PIN_LIMIT} pinned`, { size: 12, color: state.pins.length >= D.PIN_LIMIT ? C.review : C.secondary, tabular: true }),
        ];
        const header = ui.row({ ...HEADER, key: "picker-header", layout: motion() }, headerChildren);
        const searchProps = {
            key: "picker-search",
            editor: model.editor,
            placeholder: "Search sessions",
            icon: "search",
            size: "small",
            label: "Search sessions",
            clearable: Boolean(model.editor && typeof model.editor.Text === "function" && model.editor.Text()),
            onSubmit: view.Handler((event) => {
                const text = event && event.text !== undefined ? event.text : model.editor && typeof model.editor.Text === "function" ? model.editor.Text() : "";
                actions.searchSubmit(text);
            }),
        };
        const search = ui.field(searchProps);
        const bodyChildren = [];
        const pins = Array.isArray(state.pins) ? state.pins : [];
        if (pins.length > 0) {
            bodyChildren.push(textNode("Pinned", { size: 12, color: C.secondary }));
            for (const pin of pins) {
                const key = D.sessionKey(pin.server || "local", pin.directory, pin.sessionId);
                const rec = state.sessions && state.sessions[key];
                const title = rec ? rec.title || rec.id : pin.sessionId;
                bodyChildren.push(
                    ui.row({ key: "pin-" + key, w: "full", align: "center", gap: 8, h: 34, layout: motion(), enter: motion() ? "fade slide-up" : undefined }, [
                        textNode(D.singleLine(D.projectName(pin.directory)), { size: 13, weight: "medium", color: C.text, w: 104, truncate: true, dir: "auto" }),
                        textNode(D.safeText(title), { grow: 1, size: 13, color: C.secondary, truncate: true, noWrap: true, dir: "auto" }),
                        buttonNode({ key: "unpin-" + key, text: "Unpin", variant: "ghost", size: "small", onPress: view.Handler(() => actions.togglePin(pin)) }),
                    ])
                );
            }
            bodyChildren.push(ui.divider({ color: C.outline }));
        }
        if (picker.loading && (!picker.items || picker.items.length === 0)) {
            bodyChildren.push(ui.row({ w: "full", align: "center", gap: 8 }, [ui.loader({ size: 14, label: "Loading sessions" }), textNode("Loading sessions…", { ...SMALL })]));
        }
        if (picker.error) {
            bodyChildren.push(textNode(D.safeText(picker.error), { size: 12, color: C.failure, wrap: true }));
        }
        const items = Array.isArray(picker.items) ? picker.items : [];
        for (const item of items) {
            const key = item.key || D.sessionKey("local", item.directory, item.sessionId);
            const isPinned = pins.some((p) => p.directory === item.directory && p.sessionId === item.sessionId);
            const atLimit = state.pins.length >= D.PIN_LIMIT && !isPinned;
            bodyChildren.push(
                ui.row({ key: "pick-" + key, w: "full", align: "center", gap: 8, h: 34, layout: motion(), enter: motion() ? "fade slide-up" : undefined }, [
                    textNode(D.singleLine(D.projectName(item.directory)), { size: 13, weight: "medium", color: C.text, w: 104, truncate: true, dir: "auto" }),
                    ui.col({ grow: 1, gap: 0, shrink: true, minW: 0 }, [
                        textNode(D.safeText(item.title || item.sessionId), { size: 13, color: C.text, truncate: true, noWrap: true, dir: "auto" }),
                    ]),
                    buttonNode({
                        key: (isPinned ? "unpin-" : "pin-") + key,
                        text: isPinned ? "Unpin" : "Pin",
                        variant: "outline",
                        size: "small",
                        disabled: atLimit,
                        onPress: view.Handler(() => actions.togglePin(item)),
                    }),
                ])
            );
        }
        if (!picker.loading && picker.loaded && items.length === 0) {
            bodyChildren.push(textNode(picker.query ? "No sessions match." : "No sessions found.", { ...SMALL }));
        }
        if (picker.nextCursor) {
            bodyChildren.push(
                ui.row({ w: "full", justify: "center", py: 4 }, [
                    buttonNode({
                        key: "load-more",
                        text: "Load more",
                        variant: "ghost",
                        size: "small",
                        disabled: picker.loading === true,
                        onPress: view.Handler(() => actions.loadMore()),
                    }),
                ])
            );
        }
        const body = ui.col(
            { ...BODY, key: "picker-body", scrollY: true, gap: 2, layout: motion(), enter: motion() ? "fade slide-up" : undefined },
            bodyChildren
        );
        return ui.frame(
            {
                ...ROOT, corners: edge.corners,
                key: "perch-root",
                label: "Choose sessions to pin",
                keys: ["Escape"],
                onKey: view.Handler(() => actions.back()),
                layout: motion(),
            },
            [
                screenWrap(model, [
                    header,
                    ui.box({ key: "picker-search-wrap", w: "full", px: 14, pb: 6, layout: motion() }, [search]),
                    body,
                ]),
            ]
        );
    }

    function render(viewArg, model, actions, props) {
        reduceMotion = Boolean(viewArg && viewArg.reducedMotion);
        edge = props?.edge || { angle: 0 };
        const state = model.state;
        const level = state.ui.level;
        if (level === "review" && model.review) return renderReview(viewArg, model, actions);
        if (level === "picker") return renderPicker(viewArg, model, actions);
        if (level === "run" && model.run) return renderRun(viewArg, model, actions);
        if (state.preferences.compact) return renderOverview(viewArg, model, actions);
        if (model.empty) return renderEmpty(viewArg, model, actions);
        return renderOverview(viewArg, model, actions);
    }

    function revealCard(card, frame, dock = {}, bounds, compression) {
        if (compression && !frame) {
            // Clip only the free sides. Keep the layout and hit targets stationary.
            const dw = dock.left || dock.right ? Math.round(14 * compression) : 0;
            const dh = dock.top || dock.bottom ? Math.round(9 * compression) : 0;
            frame = {
                from: { width: bounds.width - dw, height: bounds.height - dh },
                to: bounds, dx: dock.right ? dw : 0, dy: dock.bottom ? dh : 0, progress: 0,
            };
        }
        // Preserve this tree after the last frame to avoid replaying enter effects.
        const { from, to, dx, dy, progress } = frame || { progress: 1 };
        const w = frame ? Math.round(from.width + (to.width - from.width) * progress) : "full";
        const h = frame ? Math.round(from.height + (to.height - from.height) * progress) : "full";
        // An undocked bar can be clamped on expansion. Keep its exact screen
        // position on frame zero, even when neither edge was snapped.
        const x = frame ? Math.round(dx * (1 - progress)) : 0;
        const y = frame ? Math.round(dy * (1 - progress)) : 0;
        // Keep the inner layout at final size so labels never rewrap during expansion.
        return ui.col({ key: "reveal-anchor", w: "full", h: "full", align: "start" }, [
            ui.col({ key: "reveal-mask", w, h, shrink: false, clip: Boolean(frame), corners: dock.corners, radius: 20,
                offset: frame ? { x, y } : undefined, fill: frame ? C.surface : undefined }, [
                ui.col({ key: "reveal-card", w: frame ? to.width : "full", h: frame ? to.height : "full", shrink: false,
                    offset: frame ? { x: -x, y: -y } : undefined,
                    opacity: compression ? 1 : Math.min(1, Math.max(0, (progress - 0.08) / 0.86)) }, [card]),
            ]),
        ]);
    }

    return { render, revealCard, colors: C };
}

module.exports = { createView };
