// Walk the grid cells crossed between samples, including at fractional zoom.
// Clip in screen space first so pointer capture never erases off-screen notes.
export function walkStroke(view, start, end, visit) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  let first = 0;
  let last = 1;
  for (const [p, step, low, high] of [
    [start.x, dx, view.left, view.width],
    [start.y, dy, view.top, view.height],
  ]) {
    if (!step) {
      if (p < low || p >= high) return;
      continue;
    }
    const a = (low - p) / step;
    const b = (high - p) / step;
    first = Math.max(first, Math.min(a, b));
    last = Math.min(last, Math.max(a, b));
    if (first > last) return;
  }
  const { scale, ox, oy } = view;
  const grid = (value, origin, low, high) =>
    Math.floor((Math.max(low, Math.min(value, high - 1e-6)) - origin) / scale);
  let x = grid(start.x + first * dx, ox, view.left, view.width);
  let z = grid(start.y + first * dy, oy, view.top, view.height);
  const endX = grid(start.x + last * dx, ox, view.left, view.width);
  const endZ = grid(start.y + last * dy, oy, view.top, view.height);
  const sx = Math.sign(dx);
  const sz = Math.sign(dy);
  visit(x, z);
  while (x !== endX || z !== endZ) {
    // When the segment passes exactly through a corner, skip the two cells it only touches.
    const tx = x === endX ? Infinity : (ox + (x + (sx > 0 ? 1 : 0)) * scale - start.x) / dx;
    const tz = z === endZ ? Infinity : (oy + (z + (sz > 0 ? 1 : 0)) * scale - start.y) / dy;
    if (tx <= tz) x += sx;
    if (tz <= tx) z += sz;
    visit(x, z);
  }
}
