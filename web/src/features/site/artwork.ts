export { river } from "./river";
type Point = [number, number];
type Painter = (c: CanvasRenderingContext2D, width: number, height: number, time: number) => void;
const { sin, cos, min } = Math;
function grad(c: CanvasRenderingContext2D, a: Point, b: Point, ...stops: string[]) {
  let g = c.createLinearGradient(...a, ...b);
  stops.forEach((color, i) => g.addColorStop(i / (stops.length - 1), color));
  return g;
}
export const stack: Painter = (c, w, h, t) => {
  c.clearRect(0, 0, w, h);
  c.save();
  c.translate(0.5 * w, 0.5 * h);
  const S = min(w * 0.257, h * 0.34),
    a = 0.61 + 0.1 * sin(0.72 * t);
  const path = (pts: Point[], col: CanvasGradient | null, edge: string) => {
    c.beginPath();
    pts.forEach((p) => c.lineTo(...p));
    c.closePath();
    if (col) {
      c.fillStyle = col;
      c.fill();
    }
    if (edge) {
      c.strokeStyle = edge;
      c.lineWidth = 0.72;
      c.stroke();
    }
  };

  let unit = S * 0.042,
    pop = 0.5 - 0.5 * cos(0.96 * t);
  const pos = (x: number, y: number, z: number): Point => [
    S * (x * cos(a) - y * sin(a)),
    S * 0.43 * (x * sin(a) + y * cos(a)) + z,
  ];
  for (let j = 8; j >= 0; j--) {
    const hot = j === 4,
      Y = (j - 4) * unit * 2.66 + Math.sign(j - 4) * pop * S * 0.22;
    const offset = hot ? -0.38 * pop : 0;
    let a1 = pos(-1 + offset, -1, Y),
      b = pos(1 + offset, -1, Y),
      d = pos(1 + offset, 1, Y),
      e = pos(-1 + offset, 1, Y);
    for (const [q, f, k] of [
      [e, d, 1],
      [d, b, 0],
    ] as const) {
      path(
        [q, f, [f[0], f[1] + unit], [q[0], q[1] + unit]],
        hot
          ? grad(c, q, f, "#fb3349", "#9f061b", "#ff092d")
          : grad(
              c,
              q,
              f,
              k ? "#535d65" : "#282d33",
              k ? "#a7afb4" : "#5c6569",
              k ? "#616970" : "#282f34",
            ),
        hot ? "#ba0c23" : "#41484d",
      );
      for (let n = 1; n < 47; n++) {
        let u = n / 47,
          x = q[0] + (f[0] - q[0]) * u,
          y = q[1] + (f[1] - q[1]) * u;
        path(
          [
            [x, y],
            [x, y + unit],
          ],
          null,
          "#ffffff77",
        );
      }
    }
    path(
      [a1, b, d, e],
      hot
        ? grad(c, a1, d, "#970418", "#e30021", "#ff4338")
        : grad(c, e, b, "#c1c8cd", "#fafbfc", "#e3e7eb", "#a6afb8"),
      hot ? "#ff1b24" : "#49525a",
    );
    if (j === 0 || hot) {
      for (let n = -0.91; n <= 0.91; n += 0.045) {
        path(
          [pos(n + offset, -0.92, Y), pos(n + offset, 0.92, Y)],
          null,
          hot ? "#ff95863d" : "#616a7338",
        );
      }
      const k = ((t * 0.5) % 2) - 1;
      path([pos(k + offset, -1, Y), pos(k + offset, 1, Y)], null, hot ? "#ffedde" : "#de1828");
    }
  }
  c.restore();
};
