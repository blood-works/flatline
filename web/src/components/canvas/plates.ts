import type { Point } from "./paths.ts";

type Pen = CanvasRenderingContext2D;
type Finish = readonly [string, string, string, string];
export type SymbolName =
  | "inbox"
  | "layers"
  | "card"
  | "truck"
  | "bank"
  | "copy"
  | "page"
  | "plus"
  | "minus"
  | "swap"
  | "chip"
  | "scan"
  | "fault"
  | "pick"
  | "pair"
  | "parts"
  | "stock"
  | "warehouse"
  | "shop"
  | "market"
  | "parcel";

const silver: Finish = ["#f9fafb", "#bac2ca", "#9ba4ae", "#535c65"];
const paper: Finish = ["#ffffff", "#eff1f3", "#c3c9ce", "#a4aeb5"];
const graphite: Finish = ["#59616b", "#252a31", "#383e47", "#16191e"];
const red: Finish = ["#ff4250", "#da0024", "#c60825", "#940117"];

// Draw each part once at 3× resolution. Movement separates the three
// plates and their load without repainting the etched surfaces every frame.
const pieces = new Map<string, HTMLCanvasElement>();
const project = (x: number, y: number, z: number): Point => [
  x * 0.97 - y * 0.77,
  x * 0.36 + y * 0.45 - z,
];

function paintPart(c: Pen, key: SymbolName | "base" | "pulse" | "lid") {
  const face = (points: Point[], colour: string | CanvasGradient, edge = "") => {
    c.beginPath();
    for (const p of points) c.lineTo(...p);
    c.closePath();
    c.fillStyle = colour;
    c.fill();
    if (edge) {
      c.strokeStyle = edge;
      c.lineWidth = 0.65;
      c.stroke();
    }
  };
  const rule = (p: Point, q: Point, col: string, w = 0.65) => {
    c.beginPath();
    c.moveTo(...p);
    c.lineTo(...q);
    c.strokeStyle = col;
    c.lineWidth = w;
    c.stroke();
  };
  const shading = (from: Point, to: Point, ...stops: string[]) => {
    const g = c.createLinearGradient(...from, ...to);
    stops.forEach((v, i) => g.addColorStop(i / (stops.length - 1), v));
    return g;
  };
  function block(
    x: number,
    y: number,
    z: number,
    w: number,
    d: number,
    h: number,
    metal: Finish,
    plate = false,
  ) {
    const a = project(x, y, z + h),
      b = project(x + w, y, z + h),
      f = project(x + w, y + d, z + h),
      e = project(x, y + d, z + h);
    const edge = metal === red ? "#9b031a" : "#394149";
    for (const [p, q, col] of [
      [e, f, metal[2]],
      [f, b, metal[3]],
    ] as const) {
      face(
        [p, q, [q[0], q[1] + h], [p[0], p[1] + h]],
        plate ? shading(p, q, col, metal[1], col) : col,
        edge,
      );
      if (plate)
        for (let i = 1; i < 24; i++) {
          const u = i / 24,
            X = p[0] + (q[0] - p[0]) * u,
            Y = p[1] + (q[1] - p[1]) * u;
          rule([X, Y], [X, Y + h], "#ffffff88", 0.73);
        }
    }
    face([a, b, f, e], shading(e, b, metal[1], metal[0], metal[1]), edge);
    rule(e, f, "#ffffff99", 0.7);
  }
  const stripe = (x: number, y: number, z: number, w: number, d: number, colour: string) => {
    face(
      [project(x, y, z), project(x + w, y, z), project(x + w, y + d, z), project(x, y + d, z)],
      colour,
    );
  };
  function sheet(x: number, y: number, z: number) {
    block(x, y, z, 26, 36, 1.8, paper);
    stripe(x + 3, y + 4, z + 2, 9, 2, red[1]);
    for (let i = 0; i < 5; i++)
      stripe(x + 3, y + 10 + i * 4, z + 2, i === 4 ? 12 : 20, 1.35, graphite[0]);
  }
  function parcel(x: number, y: number, z: number, size: number) {
    block(x, y, z, size, size, size * 0.82, silver);
    stripe(x + size * 0.41, y, z + size * 0.82, size * 0.18, size, graphite[1]);
    rule(
      project(x + size * 0.5, y + size, z + size * 0.82),
      project(x + size * 0.5, y + size, z + size * 0.6),
      graphite[1],
      size * 0.18,
    );
  }
  switch (key) {
    case "base":
    case "pulse":
    case "lid": {
      const hot = key === "pulse";
      block(-31, -31, 0, 62, 62, 3.3, hot ? red : silver, true);
      if (key !== "base")
        for (let i = -28; i <= 28; i += 3.1)
          rule(project(i, -29, 3.3), project(i, 29, 3.3), hot ? "#ffffff44" : "#535d663b");
      return;
    }
    case "warehouse":
      block(-21, -17, 0, 42, 34, 19, silver);
      block(-22, -18, 19, 44, 36, 3, paper);
      for (let x = -19; x < 22; x += 3) rule(project(x, -17, 22), project(x, 17, 22), "#78818a", 0.55);
      rule(project(-22, 18, 19), project(22, 18, 19), red[1], 2.4);
      for (let x = -17; x < 16; x += 13) {
        block(x, 17, 0, 9, 1, 12, graphite);
        for (let z = 5; z < 11; z += 2) rule(project(x, 18, z), project(x + 9, 18, z), silver[2]);
      }
      parcel(-14, 19, 0, 8);
      parcel(-5, 19, 0, 8);
      return;
    case "shop":
      block(-20, -14, 0, 40, 29, 2, silver);
      block(-20, -14, 2, 40, 2, 23, graphite);
      block(-18, -12, 5, 36, 1, 18, paper);
      rule(project(-18, -11, 21), project(18, -11, 21), red[1], 2.5);
      for (let x = -14; x <= 9; x += 11) block(x, -11, 9, 7, 1, 7, silver);
      for (let y = -7; y < 7; y += 3) stripe(-16, y, 2, 32, 2, graphite[0]);
      stripe(-6, 7, 2, 12, 6, silver[2]);
      return;
    case "market":
      block(-20, -13, 0, 40, 29, 15, graphite);
      block(-18, 16, 3, 19, 1, 10, silver);
      block(5, 16, 0, 10, 1, 13, silver);
      block(-20, -13, 15, 40, 29, 3, paper);
      for (let x = -20; x < 20; x += 5) block(x, -1, 18, 5, 22, 4, x % 10 ? paper : red);
      return;
    case "inbox":
      block(-19, -21, 0, 38, 39, 5, graphite);
      sheet(-13, -21, 5);
      block(-19, -21, 5, 4, 39, 8, silver);
      block(15, -21, 5, 4, 39, 8, silver);
      block(-19, 15, 5, 38, 4, 3, silver);
      return;
    case "layers":
      for (let i = 0; i < 3; i++) {
        block(-18, -17, i * 8, 36, 34, 6, i === 1 ? graphite : silver);
        rule(project(-14, 17, i * 8 + 3), project(-5, 17, i * 8 + 3), i === 1 ? "white" : "#343a41", 1.6);
        for (let j = 8; j < 15; j += 3)
          rule(project(j, 17, i * 8 + 2), project(j, 17, i * 8 + 4), "#1a1c20", 1.5);
      }
      for (let i = -14; i < 17; i += 3) rule(project(i, -13, 22), project(i, 13, 22), "#77818a");
      return;
    case "card":
      block(-21, -13, 0, 40, 27, 3, graphite);
      block(-17, -18, 5, 40, 27, 3, silver);
      stripe(-17, -13, 8, 40, 5, graphite[1]);
      for (let x = -13; x < 18; x += 8) stripe(x, 3, 8, 5, 1.7, graphite[1]);
      return;
    case "truck":
      block(-24, -11, 4, 49, 22, 5, graphite);
      block(9, -10, 9, 14, 20, 9, silver);
      block(9, -10, 13, 11, 20, 8, graphite);
      block(9, -10, 21, 12, 20, 2, silver);
      block(-24, -12, 9, 31, 24, 18, paper);
      for (let i = -22; i < 6; i += 3) rule(project(i, 12, 10), project(i, 12, 26), "#9098a1", 0.85);
      for (const x of [-15, 14]) {
        c.save();
        c.translate(...project(x, 12, 5));
        c.transform(1, 0.36, 0, 1, 0, 0);
        for (const r of [5, 2.5]) {
          c.fillStyle = r === 5 ? graphite[3] : silver[1];
          c.beginPath();
          c.arc(0, 0, r, 0, Math.PI * 2);
          c.fill();
        }
        c.restore();
      }
      return;
    case "page":
    case "copy":
    case "scan":
      if (key === "copy") for (let i = 0; i < 3; i++) sheet(-18 + 2 * i, -13 - 2 * i, 4 * i);
      if (key === "scan") block(-17, -21, 0, 34, 42, 4, graphite);
      sheet(-13, -18, key === "copy" ? 12 : key === "scan" ? 4 : 0);
      if (key === "scan") {
        block(-18, -2, 5, 36, 5, 5, silver);
        stripe(-16, 3, 6, 32, 2, red[1]);
      }
      return;
    case "swap":
      sheet(-20, -12, 0);
      sheet(-5, -24, 5);
      return;
    case "bank":
      block(-22, -14, 0, 44, 28, 4, silver);
      for (let i = -19; i < 19; i += 10) block(i, -10, 4, 5, 20, 16, silver);
      block(-22, -14, 20, 44, 28, 4, paper);
      return;
    case "minus":
    case "plus":
      for (let i = 0; i < 4; i++) block(-18, -15, i * 3, 36, 30, 2.5, silver);
      stripe(-10, -2.5, 12, 20, 5, graphite[1]);
      if (key === "plus") stripe(-2.5, -10, 12, 5, 20, graphite[1]);
      return;
    case "stock":
      // Reserve a group of cartons. Paint the back row first.
      for (const y of [-18, 1]) for (const x of [-18, 1]) parcel(x, y, 0, 17);
      parcel(-18, -18, 14, 17);
      return;
    case "parts":
      parcel(-21, -10, 0, 20);
      parcel(1, -10, 0, 20);
      parcel(-10, -10, 16.4, 20);
      return;
    case "pair":
    case "pick":
      block(-23, -14, 0, 46, 28, 3, graphite);
      for (const x of [-20, 2]) parcel(x, -9, 3, 18);
      if (key === "pick") stripe(-21, -1, 18, 42, 1.8, red[1]);
      return;
    case "parcel":
      parcel(-16, -15, 0, 31);
      return;
    case "fault":
      // A broken signal trace through the interrupted service.
      block(-20, -15, 0, 40, 30, 13, graphite);
      block(-20, -15, 13, 40, 30, 2, silver);
      for (const x of [-16, -11, -6]) rule(project(x, 15, 4), project(x, 15, 9), silver[1], 1.6);
      for (const [x, y, u, v] of [
        [-18, 1, -10, 1],
        [-10, 1, -6, -8],
        [-6, -8, -1, 10],
        [5, 8, 9, 1],
        [9, 1, 18, 1],
      ])
        rule(project(x, y, 15), project(u, v, 15), red[1], 2);
      return;
    case "chip":
      block(-21, -19, 0, 42, 38, 4, graphite);
      for (let i = -12; i <= 12; i += 4) {
        for (const j of [-1, 1]) {
          rule(project(j * 14, i, 4), project(j * 24, i, 4), silver[2], 2);
          rule(project(i, j * 13, 4), project(i, j * 22, 4), silver[2], 2);
        }
      }
      block(-14, -13, 4, 28, 26, 7, silver);
      block(-11, -10, 11, 22, 20, 1, graphite);
      for (let x = -7; x < 8; x += 5) for (let y = -7; y < 8; y += 5) stripe(x, y, 12, 3, 3, silver[1]);
      return;
  }
}

function piece(c: Pen, key: Parameters<typeof paintPart>[1], x: number, y: number) {
  let image = pieces.get(key);
  if (!image) {
    image = document.createElement("canvas");
    image.width = 120 * 3;
    image.height = 88 * 3;
    const pen = image.getContext("2d");
    if (!pen) return;
    pen.setTransform(3, 0, 0, 3, 180, 156);
    paintPart(pen, key);
    pieces.set(key, image);
  }
  c.drawImage(image, x - 60, y - 52, 120, 88);
}

export function stackState(
  c: Pen,
  x: number,
  y: number,
  mark: SymbolName,
  progress: number,
  visited: boolean,
  phone: boolean,
) {
  c.save();
  c.translate(x, y);
  const scale = phone ? 1 : 1.16;
  c.scale(scale, scale);
  const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
  g.addColorStop(0, "#1a1c203f");
  g.addColorStop(1, "#1a1c2000");
  c.save();
  c.translate(0, 15);
  c.scale(63, 23);
  c.fillStyle = g;
  c.fillRect(-1, -1, 2, 2);
  c.restore();
  piece(c, "base", 0, 8);
  piece(c, visited || progress > 0 ? "pulse" : "base", -5 * progress, 4 - 3 * progress);
  const lift = -11 * progress;
  piece(c, "lid", 0, lift);
  if (progress > 0) {
    c.save();
    c.globalAlpha *= progress;
    piece(c, "pulse", 0, lift);
    c.restore();
  }
  piece(c, mark, 0, lift - 3.5);
  c.restore();
}
