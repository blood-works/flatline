import { type ChartKind, picking, packing, capture } from "./timeline.ts";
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

type Edge = {
  a: number;
  b: number;
  path: Route;
  label: string;
  caption?: Point;
  channel?: number;
  job?: number;
};
type Side = "left" | "right" | "top" | "bottom";
const sides: Record<Side, Point> = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };

// Each layout has its own ports, including on narrow screens. The moving record,
// arrowhead and hit point of a lost reply all follow the same arc-length path.
export function layout(family: ChartKind, w: number, h: number) {
  const phone = w < 725,
    W = phone ? 490 : 1280,
    H = phone ? (family === "shop" ? 884 : 792) : family === "shop" ? 560 : 474;
  const scale = Math.min(w / W, h / H);
  // Positions are the centre of each plate. Leave a separate exit below
  // its two-line caption, including when the chart turns vertical.
  const jobWidth = 175;
  const side = phone ? 62 : 70;
  const top = phone ? 54 : 61;
  const bottom = phone ? 86 : 96;
  const decision = family === "stock" ? 1 : family === "document" || family === "enrichment" ? 2 : -1;
  let P: Point[] = [];
  const routes: Edge[] = [];
  const inputs: Route[] = [];

  function port(n: number, s: Side, offset = 0): Point {
    const [x, y] = P[n],
      [dx, dy] = sides[s];
    const end = n === 4,
      gate = n === decision;
    const compact = family === "batch" && n >= 5;
    const halfWidth = end ? 21 : gate ? 96 : compact ? jobWidth / 2 : side;
    const height = end ? 21 : gate ? 70 : compact ? 26 : dy === 1 ? bottom : top;
    return [x + dx * halfWidth + (dy ? offset : 0), y + dy * height + (dx ? offset : 0)];
  }
  function add(
    a: number,
    b: number,
    pts: Point[],
    label = "",
    caption?: Point,
    channel?: number,
    job?: number,
  ) {
    routes.push({ a, b, path: route(pts), label, caption, channel, job });
  }
  function link(a: number, b: number, label = "", channel?: number, position?: Point) {
    const [x, y] = P[a],
      [X, Y] = P[b];
    const horizontal = Math.abs(X - x) > Math.abs(Y - y);
    const start = port(a, horizontal ? (X > x ? "right" : "left") : Y > y ? "bottom" : "top");
    const end = port(b, horizontal ? (X > x ? "left" : "right") : Y > y ? "top" : "bottom");
    const midX = (start[0] + end[0]) / 2,
      midY = (start[1] + end[1]) / 2;
    const pts =
      x === X || y === Y
        ? [start, end]
        : horizontal
          ? curve(start, [midX, start[1]], [midX, end[1]], end)
          : curve(start, [start[0], midY], [end[0], midY], end);
    add(a, b, pts, label, position, channel);
  }
  let first = 1;
  if (family === "stock") {
    P = phone
      ? [
          [125, 72],
          [125, 259],
          [125, 453],
          [125, 618],
          [125, 759],
          [364, 259],
          [364, 453],
        ]
      : [
          [155, 136],
          [440, 136],
          [739, 136],
          [1026, 136],
          [1202, 136],
          [304, 350],
          [621, 350],
        ];
    link(0, 1, "order", 0);
    link(1, 2, "in stock", 1);
    link(2, 3, "allocate", 2);
    link(3, 4, "send", 3);
    if (phone) {
      link(1, 5, "empty");
      link(5, 6, "delivery");
      add(6, 1, curve(port(6, "left"), [205, 461], [243, 356], [169, 297]), "recheck", [265, 368]);
    } else {
      add(1, 5, curve([404, 179], [375, 248], [304, 225], port(5, "top")), "out of stock", [236, 255]);
      link(5, 6, "delivery");
      add(6, 1, curve(port(6, "top"), [621, 225], [529, 251], [476, 179]), "recheck", [658, 253]);
    }
  } else if (family === "enrichment") {
    first = 3;
    P = phone
      ? [
          [125, 87],
          [365, 87],
          [365, 297],
          [125, 297],
          [125, 700],
          [125, 502],
          [365, 502],
          [365, 700],
        ]
      : [
          [161, 130],
          [474, 130],
          [787, 130],
          [1100, 130],
          [161, 348],
          [1100, 348],
          [787, 348],
          [474, 348],
        ];
    link(0, 1, phone ? "" : "extract", 0);
    link(1, 2, "< 90%", 1);
    link(2, 3, phone ? "" : "approve", 2);
    link(3, 5, "offline");
    link(5, 6, phone ? "" : "restart");
    link(6, 7, "retry");
    link(7, 4, "save", 3);
  } else if (family === "supply") {
    P = phone
      ? [
          [125, 72],
          [125, 248],
          [125, 424],
          [125, 600],
          [125, 751],
          [371, 248],
          [371, 424],
        ]
      : [
          [166, 138],
          [453, 138],
          [740, 138],
          [1027, 138],
          [1200, 138],
          [453, 338],
          [740, 338],
        ];
    link(0, 1, "claim", 0);
    link(1, 2, "reserved", 1);
    link(2, 3, "approved", 2);
    link(3, 4, "sent", 3);
    link(1, 5, "no reply");
    link(5, 6, "inspect");
    link(6, 2, "verified");
  } else if (family === "trade") {
    // Both sides of the same trade have to match before the debit can begin.
    P = phone
      ? [
          [245, 232],
          [126, 382],
          [126, 540],
          [126, 702],
          [360, 702],
          [361, 382],
          [361, 540],
          [128, 65],
          [362, 65],
        ]
      : [
          [361, 232],
          [618, 112],
          [884, 112],
          [1123, 232],
          [1123, 384],
          [618, 355],
          [884, 355],
          [132, 109],
          [132, 355],
        ];
    for (const id of [7, 8]) {
      const start = port(id, phone ? "bottom" : "right");
      const end = port(0, phone ? "top" : "left", id === 7 ? -20 : 20);
      inputs.push(
        route(
          phone
            ? curve(start, [start[0], 180], [end[0], 163], end)
            : curve(start, [254, start[1]], [236, end[1]], end),
        ),
      );
    }
    if (phone) add(0, 1, curve([193, 251], [145, 270], [126, 273], port(1, "top")), "", undefined, 0);
    else link(0, 1, "matched", 0, [458, 108]);
    link(1, 2, "posted", 1);
    link(2, 3, phone ? "credit" : "", 2);
    link(3, 4, "settle", 3);
    link(1, 5, "no reply");
    link(5, 6, "look up");
    link(6, 2, "verified");
  } else if (family === "shop") {
    first = 3;
    // Order intake runs across the top. Pick, pack and capture are individual
    // illustrated events around the carrier's actual dispatch acknowledgement.
    P = phone
      ? [
          [126, 75],
          [364, 75],
          [364, 253],
          [364, 433],
          [126, 793],
          [364, 613],
          [364, 793],
          [126, 253],
          [126, 433],
          [126, 613],
        ]
      : [
          [151, 90],
          [459, 90],
          [767, 90],
          [767, 275],
          [151, 275],
          [767, 470],
          [459, 470],
          [1075, 90],
          [1075, 275],
          [459, 275],
        ];
    link(0, 1, phone ? "" : "order", 0);
    link(1, 2, "reserved", 1);
    link(2, picking, phone ? "" : "approved", 2);
    link(picking, packing, "picked", 2);
    link(packing, 3, phone ? "" : "packed", 2);
    if (phone) add(3, capture, curve([318, 451], [225, 489], [266, 553], [171, 591]), "", undefined, 3);
    else link(3, capture, "receipt", 3);
    link(capture, 4, "tracking", 3);
    link(3, 5, "no reply");
    link(5, 6, phone ? "check" : "check key");
    link(6, capture, phone ? "" : "verified");
  } else if (family === "document") {
    first = 3;
    P = phone
      ? [
          [124, 94],
          [124, 286],
          [359, 190],
          [359, 436],
          [125, 436],
          [359, 683],
          [125, 683],
        ]
      : [
          [154, 122],
          [154, 352],
          [456, 237],
          [776, 124],
          [1093, 124],
          [776, 352],
          [1093, 352],
        ];
    link(0, 1, "low score", 0);
    link(1, 2, phone ? "" : "refer", 1, phone ? undefined : [340, 292]);
    link(2, 3, "approved", 2, phone ? [401, 323] : [610, 122]);
    link(3, 4, phone ? "" : "saved", 3);
    link(3, 5, "no reply");
    link(5, 6, phone ? "" : "check index");
    const start = port(6, "top"),
      end = port(3, "bottom", phone ? -48 : 48);
    add(
      6,
      3,
      phone ? curve(start, [125, 551], [311, 610], end) : curve(start, [1093, 241], [848, 299], end),
      "retry",
      phone ? [206, 546] : [960, 224],
    );
  } else {
    // Job 2 alone takes the recovery path. The barrier keeps results from
    // the three other lanes while that job is checked and retried.
    first = 2;
    const xs = phone ? 35 : 313,
      xe = phone ? 455 : 906,
      cx = phone ? 245 : 609;
    const ys = phone ? [197, 277, 477, 557] : [61, 149, 325, 413];
    P = phone
      ? [
          [245, 66],
          [xs, 377],
          [xe, 377],
          [260, 681],
          [89, 681],
          [139, 377],
          [351, 377],
        ]
      : [
          [146, 237],
          [xs, 237],
          [xe, 237],
          [1061, 237],
          [1216, 237],
          [476, 237],
          [742, 237],
        ];
    for (const y of ys) P.push([cx, y]);
    add(
      0,
      1,
      phone ? curve(port(0, "left"), [55, 66], [xs, 66], [xs, ys[0]]) : [port(0, "right"), [xs - 5, 237]],
      "",
      undefined,
      0,
    );
    for (let i = 0; i < 4; i++) {
      const y = ys[i],
        left = port(7 + i, "left"),
        right = port(7 + i, "right");
      add(1, 2, [[xs + 4, y], left], "", undefined, 1, i);
      add(1, 2, [right, [xe - 5, y]], "", undefined, 2, i);
    }
    add(
      2,
      3,
      phone
        ? curve([xe, ys[3]], [xe, 681], [404, 681], port(3, "right"))
        : [[xe + 5, 237], port(3, "left")],
      "",
      undefined,
      2,
    );
    link(3, 4, "", 3);
    add(
      2,
      5,
      curve(
        [cx - 41, ys[1] + 23],
        [cx - 41, ys[1] + 43],
        [P[5][0], P[5][1] - 46],
        [P[5][0], P[5][1] - 26],
      ),
    );
    add(5, 6, [port(5, "right"), port(6, "left")]);
    add(
      6,
      2,
      curve(
        [P[6][0], P[6][1] - 26],
        [P[6][0], P[6][1] - 49],
        [cx + 41, ys[1] + 44],
        [cx + 41, ys[1] + 23],
      ),
    );
  }
  if (!inputs.length) {
    const [x, y] = P[0];
    for (let i = -10; i <= 10; i++) {
      const k = i / 10;
      inputs.push(
        route(
          phone
            ? curve([x + k * 280, -115], [x + k * 280, -20], [x, -5], [x + k * 20, y - top + 31])
            : curve(
                [-135, y + 225 * k],
                [-3, y + 210 * k],
                [-19, y + 16 * k],
                [x - side + 13, y + 8 * k],
              ),
        ),
      );
    }
  }
  return { P, routes, inputs, W, H, phone, scale, jobWidth, first, decision };
}
