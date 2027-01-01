import type { Point, Route } from "../../../components/canvas/paths.ts";
import type { Fleet } from "../model";
import { phases, type ChartKind } from "../timeline.ts";

export type Pen = CanvasRenderingContext2D;

const { min, max, PI } = Math;
export const clamp = (v: number, a = 0, b = 1) => min(b, max(a, v));
export const ease = (x: number) => x * x * (3 - 2 * x);
export const WHITE = "#ffffff";
export const INK = "#171a1f";
export const GREY = "#535a62";
export const RED = "#d30b29";

export function line(c: Pen, pts: Point[], col: string, w = 1) {
  c.beginPath();
  for (const p of pts) c.lineTo(...p);
  c.strokeStyle = col;
  c.lineWidth = w;
  c.stroke();
}

export function dot(c: Pen, x: number, y: number, r: number, col: string, edge = "", w = 1) {
  c.beginPath();
  c.arc(x, y, r, 0, 2 * PI);
  if (col) {
    c.fillStyle = col;
    c.fill();
  }
  if (edge) {
    c.strokeStyle = edge;
    c.lineWidth = w;
    c.stroke();
  }
}

export function txt(
  c: Pen,
  v: string,
  x: number,
  y: number,
  size: number,
  col: string,
  align: CanvasTextAlign = "center",
  weight = 500,
  mono = false,
) {
  c.letterSpacing = mono ? "0px" : -size * 0.018 + "px";
  c.font = weight + " " + size + "px " + (mono ? "Menlo,monospace" : '"Public Sans",sans-serif');
  c.fillStyle = col;
  c.textAlign = align;
  c.textBaseline = "middle";
  c.fillText(String(v), x, y);
}

export function arrow(c: Pen, r: Route, color: string, unit: number) {
  const p = r.at(1),
    from = r.at(0.97),
    theta = Math.atan2(p[1] - from[1], p[0] - from[0]);
  c.save();
  c.translate(...p);
  c.rotate(theta);
  c.scale(unit, unit);
  line(
    c,
    [
      [-8, -5],
      [0, 0],
      [-8, 5],
    ],
    color,
    1.7,
  );
  c.restore();
}

// Short packets use the same vertical traces as the performance waveform.
// Orient them to the local tangent so they follow curves and return paths.
export function pulse(c: Pen, path: Route, u: number, color: string, height: number, alpha: number) {
  const [x, y] = path.at(u),
    before = path.at(u - 0.02),
    next = path.at(u + 0.02);
  c.save();
  c.translate(x, y);
  c.rotate(Math.atan2(next[1] - before[1], next[0] - before[0]));
  c.fillStyle = color;
  const n = Math.min(Math.floor((path.d * u) / 3.5), 5);
  for (let i = 0; i <= n; i++) {
    const t = 1 - i * 0.16;
    c.globalAlpha = alpha * t;
    c.fillRect(-2 - i * 3.5, -height * t * 0.5, 2, height * t);
  }
  c.restore();
}

export function gate(
  c: Pen,
  x: number,
  y: number,
  strength: number,
  visited: boolean,
  name: string,
  status: string,
) {
  c.save();
  c.translate(x, y);
  for (const i of [2, 1, 0]) {
    c.save();
    c.translate(0, (i - 1) * (4 + strength * 4));
    c.beginPath();
    c.moveTo(0, -60);
    c.lineTo(91, 0);
    c.lineTo(0, 60);
    c.lineTo(-91, 0);
    c.closePath();
    const metal = c.createLinearGradient(-90, 0, 90, 0);
    metal.addColorStop(0, "#c1c8cd");
    metal.addColorStop(0.38, "#fff");
    metal.addColorStop(0.72, "#f2f4f6");
    metal.addColorStop(1, "#b5bdc5");
    c.fillStyle = i === 0 ? metal : i === 1 && visited ? RED : GREY;
    c.fill();
    c.strokeStyle = i === 0 && strength > 0.5 ? RED : GREY;
    c.lineWidth = 0.85;
    c.stroke();
    c.clip();
    // Restrict the machining marks to the rim so the decision stays readable.
    if (i === 0) {
      for (const sign of [-1, 1]) {
        for (let x = 52; x < 92; x += 3)
          line(
            c,
            [
              [x * sign, -33],
              [x * sign, 33],
            ],
            "#535d663b",
            0.75,
          );
      }
    } else
      for (let x = -90; x < 91; x += 3)
        line(
          c,
          [
            [x, 0],
            [x, 61],
          ],
          "#ffffff88",
          0.8,
        );
    c.restore();
  }
  txt(c, name, 0, -14 - strength * 4, 19, strength > 0.5 ? RED : INK, "center", 610);
  txt(c, status, 0, 9 - strength * 4, 15, GREY);
  c.restore();
}

export function jobState(
  c: Pen,
  x: number,
  y: number,
  w: number,
  name: string,
  status: string,
  active: boolean,
  done: boolean,
) {
  c.save();
  c.translate(x - w / 2, y - 22);
  c.fillStyle = active ? RED : GREY;
  c.fillRect(0, 0, w, 45);
  for (let i = 1; i < w; i += 3)
    line(
      c,
      [
        [i, 35],
        [i, 45],
      ],
      "#ffffff77",
      0.75,
    );
  const surface = c.createLinearGradient(0, 0, w, 0);
  surface.addColorStop(0, "#d3d8dd");
  surface.addColorStop(0.3, "#fafafa");
  surface.addColorStop(1, "#e3e7eb");
  const lift = active ? 5 : 0;
  if (done && !active) {
    c.fillStyle = RED;
    c.fillRect(0, 41, w, 2);
  }
  c.translate(0, -lift);
  c.fillStyle = surface;
  c.fillRect(0, 0, w, 41);
  c.strokeStyle = active ? RED : "#8c969f";
  c.lineWidth = 0.9;
  c.strokeRect(0, 0, w, 41);
  for (let i = 0; i < 4; i++)
    line(
      c,
      [
        [7 + i * 3, 7],
        [7 + i * 3, 34],
      ],
      active ? RED : done ? INK : "#abb1b7",
      1.25,
    );
  txt(c, name, status ? 29 : w / 2 + 7, 21, 16, active ? RED : INK, status ? "left" : "center", 580);
  if (status) txt(c, status, w - 12, 21, 15, active ? RED : GREY, "right");
  c.restore();
}

export function traffic(family: ChartKind, fleet: Fleet) {
  const group =
      family === "supply" || family === "stock" ? "shop" : family === "enrichment" ? "document" : family,
    raw = fleet[group],
    frequency = fleet.meta[group].ticks;
  const data: [number, number, number][] = [];
  for (let j = 0; j < raw.length; j++) {
    const item = raw[j],
      path = item.path;
    // Stagger the recorded paths across the cycle so there is always traffic in view.
    // Keep the order of each path, compress long gaps between its events.
    const start = (10.4 * j) / raw.length;
    const emit = (n: number, t: number) => {
      const delay = n < 0 ? 0 : 1.02 + n * 0.94 + (0.78 * (t - item.start)) / frequency;
      data.push([n, start + delay, j]);
    };
    emit(-1, item.start);
    let prev = group === "trade" || group === "shop" ? 0 : -1;
    for (const [time, state] of path) {
      let dest = phases[group][state];
      if (dest === undefined) continue;
      if (dest === prev) continue;
      if (group === "batch" && dest === 2) {
        emit(0, item.start + time);
        for (const [, end] of item.childTicks || []) {
          emit(1, item.start + end);
        }
      } else if (group === "batch" && dest === 4) {
        emit(2, item.finish - 0.7);
        emit(3, item.finish);
      } else if (dest === prev + 1 && dest > 0) emit(dest - 1, item.start + time);
      else if (group === "document" && dest === 3) emit(2, item.start + time);
      prev = dest;
    }
  }
  return data;
}
