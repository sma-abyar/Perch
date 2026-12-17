const margin = 12;
const snap = 32;

function axis(start, extent, size, value, release) {
    const min = start + margin;
    const max = extent ? Math.max(min, start + extent - size - margin) : Infinity;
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
    const farX = area.x + area.width - size.width - margin;
    const farY = area.y + area.height - size.height - margin;
    const left = axis(area.x, area.width, size.width, right ? farX : x, release);
    const top = axis(area.y, area.height, size.height, bottom ? farY : y, release);
    return { x: left, y: top, right: left === farX, bottom: top === farY };
}

module.exports = { place };
