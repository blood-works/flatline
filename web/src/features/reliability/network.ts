import { curve, route, type Point, type Route } from "../flows/diagram";
import { stackState, type SymbolName } from "../flows/plates";
import { sites, type Frame } from "./types";
import { location, maxSampleMs, type Summary } from "./metrics";
import { networkCount } from "./networkCounts";

const ink = "#171a1f",
  grey = "#535a62",
  red = "#d70c29";
const channels = [
  ["web", "Web store", "shop"],
  ["marketplace", "Marketplace", "market"],
  ["trade", "Trade", "parts"],
] as const;
const services = ["payment", "shipping"] as const;
type Pen = CanvasRenderingContext2D;
type Count = (frame: Frame) => number;
type Line = {
  path: Route;
  read: (d: Summary) => number | undefined;
  kind: "main" | "call" | "ack" | "return";
};
const top = 65,
  mid = 232,
  base = 399;
const row = [top, mid, base];
const lane = [76, 200, 324];

// Partner responses travel on their own lane. The final return path closes the order in the ERP.
function paths(phone: boolean) {
  const lines: Line[] = [];
  const wire = (points: Point[], read: Count, kind: Line["kind"] = "main") =>
    lines.push({ path: route(points), read: (d) => d.rate(read), kind });
  function link(from: Point, to: Point, read: Count) {
    const [x, y] = from,
      [u, v] = to;
    const dx = phone ? 0 : (u - x) * 0.56;
    const dy = phone ? (v - y) * 0.54 : 0;
    wire(curve(from, [x + dx, y + dy], [u - dx, v - dy], to), read);
  }
  for (const [i, site] of sites.entries()) {
    const index = channels[i][0];
    const s = (f: Frame) => f[index],
      a = (f: Frame) => f[site].orders;
    const offset = (i - 1) * 14;
    if (phone) {
      link([lane[i], 121], [202 + offset, 173], s);
      link([202 + offset, 290], [lane[i], 337], a);
      link([lane[i], 447], [104 + offset, 510], a);
    } else {
      link([126, row[i]], [312, mid + offset], s);
      link([415, mid + offset], [624, row[i]], a);
      link([720, row[i]], [944, mid + offset], a);
    }
  }
  wire(
    phone
      ? [
          [104, 627],
          [104, 676],
        ]
      : [
          [1045, mid],
          [1235, mid],
        ],
    (f) => f.durable ? f.payment.partnerReceived ?? f.payment.sent : f.authorised,
  );
  for (const [i, key] of services.entries()) {
    const x = i ? 1295 : 996;
    const y = i ? 716 : 550;
    for (const back of [false, true]) {
      const offset = back ? 10 : -10;
      const start: Point = phone ? [145, y + offset] : [x + offset, 184];
      const end: Point = phone ? [250, y + offset] : [x + offset, 108];
      lines.push({
        path: route(back ? [end, start] : [start, end]),
        read: (d) => (back ? d.partners[key].outgoing : d.partners[key].incoming),
        kind: back ? "ack" : "call",
      });
    }
  }
  const returnLine: Point[] = phone
    ? [
        ...curve([62, 716], [25, 716], [10, 716], [10, 674]),
        [10, 254],
        ...curve([10, 254], [10, 212], [24, 212], [147, 212]),
      ]
    : [
        ...curve([1354, mid], [1428, mid], [1416, 283], [1416, 420]),
        ...curve([1416, 420], [1416, 506], [1374, 506], [1305, 506]),
        [422, 506],
        ...curve([422, 506], [235, 506], [236, 495], [241, 335]),
        ...curve([241, 335], [243, 291], [270, 273], [321, 256]),
      ];
  wire(returnLine, (f) => f.completed, "return");
  return lines;
}

function stroke(c: Pen, path: Point[], colour: string, width: number) {
  c.beginPath();
  for (const [x, y] of path) c.lineTo(x, y);
  c.lineWidth = width;
  c.strokeStyle = colour;
  c.stroke();
}
function moving(c: Pen, line: Line, time: number, rate: number, seed: number, phone: boolean) {
  const { path, kind } = line;
  const minor = kind !== "main";
  const lanes = minor ? 3 : 5;
  const spacing = minor ? 2.8 : phone ? 3.4 : 4;
  // A packet represents a share of the measured traffic. More records add packets,
  // rather than accelerating the same number of dots through an outage.
  const size = phone ? 0.85 : 1;
  const packets = Math.min(110, path.d * Math.sqrt(rate / 180) * (minor ? 0.084 : 0.16));
  c.lineCap = "round";
  stroke(c, path.points, rate ? "#a8b0b8" : "#c8cdd2", minor ? 1 : 1.3);
  const draw = (v: number, offset: number, length: number) => {
    const [x, y] = path.at(v / path.d),
      [a, b] = path.at((v - length) / path.d);
    const angle = Math.atan2(y - b, x - a);
    c.save();
    c.translate(x - Math.sin(angle) * offset, y + Math.cos(angle) * offset);
    c.rotate(angle);
  };
  for (let i = 0; i < packets; i++) {
    const n = ((i * 73 + seed * 23) % 151) / 151;
    const v = (n * path.d + time * (78 + (i % 5) * 19 + (seed % 3) * 7)) % path.d;
    const offset = ((i % lanes) - (lanes - 1) / 2) * spacing;
    const length = (6 + n * 14) * size;
    if (v < 1) continue;
    draw(v, offset, length);
    const signal = (i + seed) % 6 === 0 || kind === "ack";
    c.fillStyle = signal ? red : ink;
    c.globalAlpha =
      Math.min(1, packets - i, v / length, (path.d - v) / 6) * (signal ? 0.98 : 0.46 + n * 0.29);
    c.fillRect(-4 * size, -1.25 * size, 4 * size, 2.5 * size);
    c.globalAlpha *= 0.35;
    c.fillRect(-length, -0.85 * size, length - 4 * size, 1.7 * size);
    c.restore();
  }
  draw(path.d, 0, 7);
  stroke(
    c,
    [
      [-6, -4],
      [0, 0],
      [-6, 4],
    ],
    kind === "ack" && rate ? red : grey,
    1.6,
  );
  c.restore();
}

export function network() {
  const wide = paths(false),
    narrow = paths(true);
  const readings = new Map<number, ReturnType<typeof networkCount>>();
  let time = 0,
    queueEnd = 0,
    elapsed = 0,
    width = 0,
    height = 0;
  let latest: Summary | undefined, prior: Summary | undefined;
  return function draw(
    canvas: HTMLCanvasElement,
    data: Summary,
    live: boolean,
    dt: number,
    reduced: boolean,
  ) {
    const pen = canvas.getContext("2d");
    // useAnimation synchronises with dt = 0 on resize and visibility changes.
    if (!dt || !width || !height) {
      width = canvas.clientWidth;
      height = canvas.clientHeight;
    }
    if (!pen || !width || !height) return;
    const c = pen;
    const phone = width < 740;
    const w = phone ? 400 : 1440,
      h = phone ? 810 : 540;
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1.65), 2);
    const pixels = Math.round(width * dpr),
      rows = Math.round(height * dpr);
    if (canvas.width !== pixels || canvas.height !== rows) {
      canvas.width = pixels;
      canvas.height = rows;
    }
    c.setTransform(pixels / w, 0, 0, rows / h, 0, 0);
    c.clearRect(0, 0, w, h);
    if (live && !reduced) time += dt;
    const scale = phone ? Math.max(1, 365 / width) : Math.min(1.3, Math.max(1, 1260 / width));
    const { frame, rate } = data;
    const sample = frame?.sampled_ms ?? 0;
    const gap = sample - (latest?.frame?.sampled_ms ?? 0);
    if (
      !live ||
      reduced ||
      !dt ||
      !frame ||
      latest?.frame?.started_ms !== frame.started_ms ||
      gap < 0 ||
      gap > maxSampleMs
    ) {
      prior = undefined;
      latest = data;
      queueEnd = sample;
      readings.clear();
    } else if (gap > 0) {
      prior = latest;
      latest = data;
      elapsed = 0;
    }
    elapsed += dt;
    if (elapsed >= 0.32) prior = undefined;
    const before = prior;
    const mix = before ? 1 - (1 - elapsed / 0.32) ** 3 : 1;
    // Scroll between actual timestamps. A delayed poll must never invent future samples.
    queueEnd = Math.max(sample - maxSampleMs, Math.min(sample, queueEnd + dt * 1000));
    function style(heading: boolean, color: string, align: CanvasTextAlign) {
      const font = phone ? (heading ? 15 : 13) : heading ? 20 : 16;
      c.font = (heading ? "580 " : "435 ") + font * scale + 'px "Public Sans", sans-serif';
      c.textAlign = align;
      c.textBaseline = "middle";
      c.letterSpacing = heading ? "-0.55px" : "-0.2px";
      c.fillStyle = color;
      return font * scale;
    }
    function text(
      label: string, x: number, y: number, heading = false,
      color = heading ? ink : grey, align: CanvasTextAlign = "center",
    ) {
      style(heading, color, align);
      c.fillText(label, x, y);
    }
    function count(
      value: number | undefined, x: number, y: number, limit: number,
      prefix = "", suffix = "", color = grey, align: CanvasTextAlign = "center",
    ) {
      const size = style(false, color, align);
      // Labels occupy distinct fixed positions until the next layout sync.
      const key = y * w + x;
      let reading = readings.get(key);
      if (!reading || gap > 0) {
        reading = networkCount(c, x, y, size * 1.1, limit, value, prefix, suffix, reading?.digits);
        readings.set(key, reading);
      }
      reading.paint(elapsed);
    }
    function node(x: number, y: number, symbol: SymbolName, lift: number, zoom = 1) {
      c.save();
      c.translate(x, y);
      c.scale(zoom, zoom);
      stackState(c, 0, 0, symbol, live ? lift : 0, live && lift > 0, true);
      c.restore();
    }
    function perSecond(
      value: number | undefined, x: number, y: number, limit: number,
      prefix = "", suffix = "", color = grey, align: CanvasTextAlign = "center",
    ) {
      const measured = live ? value : undefined;
      count(measured, x, y, limit, prefix, measured === undefined ? suffix : "/s" + suffix, color, align);
    }
    // Each column shows one observed queue depth, with one scale across all three services.
    const queue = (x: number, key: "payment" | "stock" | "shipping") => {
      const { backlog, peak } = data;
      const fault = frame?.[key].down;
      const range = before ? before.peak + (peak - before.peak) * mix : peak;
      for (const sample of backlog) {
        const age = (queueEnd - sample.sampled_ms) / 1000;
        const measure = sample[key];
        c.fillStyle = measure.down ? red : measure.queued ? "#757f8a" : "#c9cfd5";
        const height = 3 + Math.min(1, measure.queued / range) * 42;
        c.globalAlpha = Math.max(0, Math.min(1, 36 - age, age < 0 ? mix : 1));
        c.fillRect(x + 103 - age * 6, 383 - height, 3, height);
      }
      c.globalAlpha = 1;
      count(
        frame?.[key].queued, x, 410, 282,
        frame?.durable && key !== "stock" ? "≈ " : "",
        fault ? " queued · Outage" : " queued",
        fault ? red : grey,
      );
    };
    const pulse = (shift: number) => 0.1 + 0.67 * Math.pow((1 + Math.cos(time * 3.2 - shift)) * 0.5, 4);
    (phone ? narrow : wide).forEach((line, i) => {
      const next = live ? line.read(data) : undefined;
      const old = before && line.read(before);
      const volume = !next ? 0 : old === undefined ? next : old + (next - old) * mix;
      moving(c, line, time, volume, i, phone);
    });

    for (const [i, site] of sites.entries()) {
      const [channel, label, symbol] = channels[i];
      const x = phone ? lane[i] : 80,
        y = phone ? 49 : row[i];
      node(x, y, symbol, 0, phone ? 0.7 : 0.89);
      text(label, x, y + (phone ? 35 : 45), true);
      perSecond(rate((f) => f[channel]), x, y + (phone ? 54 : 69), phone ? 115 : 150);
      const ax = phone ? lane[i] : 672,
        ay = phone ? 375 : row[i];
      node(ax, ay, "warehouse", rate((f) => f[site].orders) ? pulse(i + 1) * 0.78 : 0, phone ? 0.73 : 1);
      text(location[site], ax, ay + (phone ? 35 : 45), true);
      perSecond(rate((f) => f[site].orders), ax, ay + (phone ? 54 : 69), phone ? 115 : 180);
    }
    const x = phone ? 202 : 365,
      y = phone ? 212 : mid;
    node(x, y, "layers", rate((f) => f.transitions) ? 0.55 + pulse(0) * 0.55 : 0, phone ? 1 : 1.19);
    text("Central ERP", x, y + (phone ? 43 : 56), true);
    count(data.total((d) => d.available), x, y + (phone ? 62 : 82), 230, "", " available");
    if (!phone) {
      text("Reserve", 536, mid - 29, false, frame?.stock.down ? red : grey);
      queue(390, "stock");
      text("Authorise", 812, mid - 29);
      text("Book delivery", 1140, mid - 29);
      perSecond(rate((f) => f.completed), 1050, 480, 470, "Dispatch confirmed  ·  ");
    }
    for (const [i, key] of services.entries()) {
      const x = phone ? 104 : i ? 1295 : 996;
      const y = phone ? (i ? 716 : 550) : mid;
      const s = frame?.[key];
      const bx = phone ? 294 : x,
        by = phone ? y : top + 11;
      const fault = s?.down;
      node(
        x,
        y,
        i ? "truck" : "card",
        data.partners[key].incoming ? pulse(i + 3) : 0,
        phone ? 0.85 : 1.07,
      );
      node(bx, by, i ? "parcel" : "bank", fault ? 0.9 : 0, phone ? 0.83 : 0.9);
      text(i ? "Dispatch" : "Payments", x, y + (phone ? 41 : 49), true);
      count(s?.waiting, x, y + (phone ? 62 : 75), phone ? 170 : 245, frame?.durable ? "≈ " : "", " waiting");
      text(i ? "Carrier API" : "Bank API", bx, by + (phone ? 41 : -60), true, fault ? red : ink);
      const { incoming, outgoing } = data.partners[key];
      if (phone) {
        perSecond(incoming, 199, y - 32, 108, "", " →");
        perSecond(outgoing, 199, y + 32, 108, "← ", "", red);
        if (fault) {
          readings.delete((by + 62) * w + bx);
          text("Partial outage", bx, by + 62, false, red);
        } else {
          count(s?.queued, bx, by + 62, 170, frame?.durable ? "≈ " : "", " queued");
        }
      } else {
        perSecond(incoming, x - 28, 135, 115, "", "", ink, "right");
        perSecond(outgoing, x + 28, 135, 115, "", "", red, "left");
        text(data.partners[key].measured ? "received" : "sent", x - 28, 158, false, grey, "right");
        text(frame?.durable ? "receipts" : "replies", x + 28, 158, false, grey, "left");
        queue(x, key);
      }
    }
  };
}
