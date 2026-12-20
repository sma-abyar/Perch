import test from "node:test";
import assert from "node:assert/strict";
import { place, dock } from "../plugin/placement.js";

const area = { x: 0, y: 40, width: 1536, height: 872 };
const bar = {width: 229, height: 36};
const full = {width: 376, height: 320};

test("default top right respects the taskbar and preserves edge on expansion", () => {
    const pos = place(area, bar, null, false);
    assert.deepEqual(pos, {x:1307, y:40, right:true, bottom:false});
    assert.deepEqual(place(area, full, pos, false), {x:1160, y:40, right:true, bottom:false});
});

test("snap on release only, pin bottom edge across resize, clamp stale positions", () => {
    const near = {x:1275, y:844};
    assert.equal(place(area, bar, near, false).x, 1275);
    const snapped = place(area, bar, near, true);
    assert.deepEqual(snapped, {x:1307, y:876, right:true, bottom:true});
    assert.equal(place(area, full, snapped, false).y, 592);
    assert.deepEqual(place(area, full, {x:-400, y:7000}, true), {x:0, y:592, right:false, bottom:true});
});

test("uncalibrated archive uses a safe origin and allows free movement", () => {
    const basic = { x:0, y:0 };
    assert.equal(place(basic, bar, null, false).x, 0);
    assert.equal(place(basic, bar, {x:250, y:111}, true).x, 250);
});

test("only corners touching work area edges flatten", () => {
    for (const [x,y,angle,corners] of [
        [0,200,-90,[0,18,18,0]], [1307,200,90,[18,0,0,18]],
        [200,40,0,[0,0,18,18]], [200,876,180,[18,18,0,0]],
        [1307,876,180,[18,0,0,0]], [500,300,0,[18,18,18,18]],
    ]) {
        const edge = dock(area, place(area, bar, {x,y}, true), 18);
        assert.equal(edge.angle, angle);
        assert.deepEqual(edge.corners, corners);
    }
});
