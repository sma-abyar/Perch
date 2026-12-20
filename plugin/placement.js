const snap = 32;

function axis(start, extent, size, value, release) {
    const min = start;
    const max = extent ? Math.max(min, start + extent - size) : Infinity;
    const n = Math.round(Math.max(min, Math.min(max, value)));
    if (release && n - min <= snap) return min;
    if (release && max - n <= snap) return max;
    return n;
}

function place(area, size, saved, release) {
    const x = saved && Number.isFinite(saved.x) ? saved.x : area.x;
    const y = saved && Number.isFinite(saved.y) ? saved.y : area.y;
    const right = area.width && (!saved || saved.right);
    const bottom = area.height && saved && saved.bottom;
    const farX = area.x + area.width - size.width;
    const farY = area.y + area.height - size.height;
    const left = axis(area.x, area.width, size.width, right ? farX : x, release);
    const top = axis(area.y, area.height, size.height, bottom ? farY : y, release);
    return { x: left, y: top, right: left === farX, bottom: top === farY };
}

function dock(area, pos, radius) {
    const left = pos && pos.x === area.x;
    const top = pos && pos.y === area.y;
    const right = pos && pos.right;
    const bottom = pos && pos.bottom;
    return {
        corners: [left || top, right || top, right || bottom, left || bottom].map(flat => flat ? 0 : radius),
        angle: bottom ? 180 : top ? 0 : left ? -90 : right ? 90 : 0,
        left, right, top, bottom,
    };
}

module.exports = { place, dock };
