// Shared canvas paths use distance along the line to keep movement at a steady speed.
export type Point = [number, number];
export type Route = ReturnType<typeof route>;
const clamp = (v: number) => Math.min(1, Math.max(0, v));
export function curve(p0: Point, p1: Point, p2: Point, p3: Point, steps = 42): Point[] {
  const a: Point[] = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps,
      v = 1 - u;
    const axis = (k: number) =>
      v * v * v * p0[k] + 3 * u * v * v * p1[k] + 3 * u * u * v * p2[k] + u * u * u * p3[k];
    a.push([axis(0), axis(1)]);
  }
  return a;
}
export function route(points: Point[]) {
  let d = 0,
    dist = [0];
  for (let j = 1; j < points.length; j++) {
    d += Math.hypot(points[j][0] - points[j - 1][0], points[j][1] - points[j - 1][1]);
    dist.push(d);
  }
  function at(u: number): Point {
    let z = clamp(u) * d;
    let l = 1,
      r = dist.length - 1;
    while (l < r) {
      let mid = (l + r) >> 1;
      if (dist[mid] < z) l = mid + 1;
      else r = mid;
    }
    let v = (z - dist[l - 1]) / (dist[l] - dist[l - 1] || 1);
    const a = points[l - 1],
      b = points[l];
    return [a[0] + (b[0] - a[0]) * v, a[1] + (b[1] - a[1]) * v];
  }
  return { d, points, at };
}
