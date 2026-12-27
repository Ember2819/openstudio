// Intersect a continuous pointer path with time spans in a grid of unit rows.
// A horizontal stroke touches only its own row and a clip's right edge is open.
export function sweepTest(from, to) {
  const dx = to.step - from.step, dy = to.row - from.row;
  return (row, start, length) => {
    let a = 0, b = 1;
    if (dy) {
      a = Math.max(a, (row + (dy < 0 ? 1 : 0) - from.row) / dy);
      b = Math.min(b, (row + (dy < 0 ? 0 : 1) - from.row) / dy);
    } else if (Math.floor(from.row) !== row) return false;
    if (a > b) return false;
    const left = from.step + dx * (dx < 0 ? b : a);
    const right = from.step + dx * (dx < 0 ? a : b);
    return right >= start && left < start + length;
  };
}
