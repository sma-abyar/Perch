import test from "node:test";
import assert from "node:assert/strict";
import { place } from "../plugin/placement.js";

const area = { x: 0, y: 40, width: 1536, height: 872 };
const bar = {width: 229, height: 36};
const full = {width: 376, height: 320};

test("default top right respects the taskbar and preserves edge on expansion", () => {
    const pos = place(area, bar, null, false);
    assert.deepEqual(pos, {x:1295, y:52, right:true, bottom:false});
    assert.deepEqual(place(area, full, pos, false), {x:1148, y:52, right:true, bottom:false});
});

test("snap on release only, pin bottom edge across resize, clamp stale positions", () => {
    const near = {x:1275, y:840};
    assert.equal(place(area, bar, near, false).x, 1275);
    const snapped = place(area, bar, near, true);
    assert.deepEqual(snapped, {x:1295, y:864, right:true, bottom:true});
    assert.equal(place(area, full, snapped, false).y, 580);
    assert.deepEqual(place(area, full, {x:-400, y:7000}, true), {x:12, y:580, right:false, bottom:true});
});

test("uncalibrated archive uses a safe origin and allows free movement", () => {
    const basic = { x:0, y:0 };
    assert.equal(place(basic, bar, null, false).x, 12);
    assert.equal(place(basic, bar, {x:250, y:111}, true).x, 250);
});
