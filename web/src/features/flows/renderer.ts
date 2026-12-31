import { stackState, type SymbolName } from "../../components/canvas/plates.ts";
import type { Point, Route } from "../../components/canvas/paths.ts";
import { layout } from "./diagram.ts";
import type { Fleet } from "./model";
import { phases, type Pose, type ChartKind, type ChartRun } from "./timeline.ts";
type Pen = CanvasRenderingContext2D;
type Label = [string, string, SymbolName];
const { min, max, abs, exp, PI } = Math;
const clamp = (v: number, a = 0, b = 1) => min(b, max(a, v)),
  ease = (x: number) => x * x * (3 - 2 * x);
const WHITE = "#ffffff",
  INK = "#171a1f",
  GREY = "#535a62",
  RED = "#d30b29";

// The same unknown-outcome protocol has different consequences in each workflow.
const checks: Record<ChartKind, [Label, Label]> = {
  stock: [
    ["Backorder", "Wait for delivery", "page"],
    ["Restocked", "Check receipt", "stock"],
  ],
  enrichment: [
    ["AI offline", "Nothing sent", "fault"],
    ["Restore state", "Approval + timer", "layers"],
  ],
  supply: [
    ["Reply lost", "Worker crashed", "fault"],
    ["Stock check", "Look up order", "scan"],
  ],
  trade: [
    ["Debit posted", "Reply missing", "fault"],
    ["Ledger check", "Match debit key", "scan"],
  ],
  shop: [
    ["No receipt", "Parcel collected", "fault"],
    ["Carrier scan", "Find tracking ID", "scan"],
  ],
  document: [
    ["Write stopped", "Entry unconfirmed", "fault"],
    ["Index lookup", "Check for entry", "scan"],
  ],
  batch: [
    ["Job 2 stopped", "", "fault"],
    ["Check job 2", "", "scan"],
  ],
};

const families: Record<ChartKind, [Label, Label, Label, Label, string]> = {
  stock: [
    ["Web order", "W-1042 · 2 filters", "inbox"],
    ["ERP stock", "2 available?", "layers"],
    ["Reserving", "Allocate 2 filters", "pair"],
    ["Fulfilment", "Send pick request", "truck"],
    "Sent",
  ],
  enrichment: [
    ["Case C-218", "Source document", "page"],
    ["Extraction", "Identify company", "scan"],
    ["Human", "review", "page"],
    ["Approval", "Save correction", "copy"],
    "Indexed",
  ],
  supply: [
    ["Parts order", "Three parts", "inbox"],
    ["Reserving", "Reserve stock", "parts"],
    ["Authorising", "Check payment", "card"],
    ["Shipping", "Dispatch order", "truck"],
    "Dispatched",
  ],
  trade: [
    ["Matching", "Check tickets", "swap"],
    ["Debiting", "Debit buyer", "minus"],
    ["Crediting", "Stage credit", "plus"],
    ["Settling", "Release funds", "bank"],
    "Settled",
  ],
  shop: [
    ["ERP intake", "Check order key", "inbox"],
    ["Reserving", "Reserve stock", "pair"],
    ["Authorising", "Check payment", "card"],
    ["Shipping", "Send parcel", "truck"],
    "Tracked",
  ],
  document: [
    ["First read", "Scan document", "page"],
    ["Second read", "Check text again", "copy"],
    ["Review", "Human decision", "page"],
    ["Indexing", "Write index", "layers"],
    "Indexed",
  ],
  batch: [
    ["Ingesting", "Create batch", "inbox"],
    ["Fan out", "Start four jobs", "swap"],
    ["Barrier", "Await children", "layers"],
    ["Merge results", "Join results", "copy"],
    "Complete",
  ],
};

function line(c: Pen, pts: Point[], col: string, w = 1) {
  c.beginPath();
  for (const p of pts) c.lineTo(...p);
  c.strokeStyle = col;
  c.lineWidth = w;
  c.stroke();
}
function dot(c: Pen, x: number, y: number, r: number, col: string, edge = "", w = 1) {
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
function txt(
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
function arrow(c: Pen, r: Route, color: string, unit: number) {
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
function pulse(c: Pen, path: Route, u: number, color: string, height: number, alpha: number) {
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

function gate(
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
function jobState(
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

function traffic(family: ChartKind, fleet: Fleet) {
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

export function scene(canvas: HTMLCanvasElement, c: Pen, fleet: Fleet) {
  let geometry: ReturnType<typeof layout> | undefined,
    work: [Route, number, number, boolean][] = [],
    w = 0,
    h = 0,
    clock = 2,
    zoom = 0;
  function render(run: ChartRun, pose: Pose) {
    const r = "steps" in run ? undefined : run;
    const kind = run.family;
    const { dt, index, age, onChange, reduced } = pose;
    const width = canvas.clientWidth,
      height = canvas.clientHeight,
      dpr = clamp(devicePixelRatio, 1.5, 2);
    if (!width || !height) return;
    if (!geometry || w !== width || h !== height || canvas.width !== Math.round(width * dpr)) {
      w = width;
      h = height;
      geometry = layout(kind, w, h);
      const { inputs, routes } = geometry;
      const channels = [0, 1, 2, 3].map((k) => routes.filter((e) => e.channel === k));
      work = traffic(kind, fleet).map(([k, time, id]) => {
        if (k < 0) return [inputs[(id * 13 + 5) % inputs.length], time, id, true];
        const group = channels[k];
        return [group[id % group.length].path, time, id, false];
      });
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const { P, jobWidth, routes, inputs, scale, phone, first, decision, W, H } = geometry;
    const family = families[kind];
    const labels: Label[] = [
      family[0],
      family[1],
      family[2],
      family[3],
      [family[4], "", "inbox"],
      ...checks[kind],
    ];
    if (kind === "enrichment")
      labels.push(["Enrichment", onChange.has(7) ? "Supplier NV-23" : "Find supplier", "chip"]);
    if (r?.shop)
      labels.push(
        ["Picking", "Scan both items", "pick"],
        ["Packing", "Seal parcel", "parcel"],
        ["Capture", "Take " + r.amount, "card"],
      );
    if (r?.trade)
      for (const side of ["Buy ticket", "Sell ticket"])
        labels.push([side, r.qty + " QNT × " + r.price, "page"]);
    const state = r?.history[index],
      children = state?.completedChildren ?? [],
      focus = pose.where,
      prev = pose.prev;
    const frozen = focus === 5,
      after = pose.recover;
    // Slow the surrounding traffic during the fault, never the selected record.
    const target = frozen ? 1 : 0;
    zoom = reduced ? 0 : zoom + (target - zoom) * (1 - exp(-dt * 6));
    clock += dt * (1 - 0.95 * zoom);
    c.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
    c.clearRect(0, 0, w, h);
    // Move from a whole-machine view to the interrupted transition without clipping a state.
    const camera = phone ? 1 + 0.018 * zoom : 1 + 0.043 * zoom;
    c.save();
    c.translate(w * 0.5, h * 0.5);
    c.scale(scale * camera, scale * camera);
    c.translate(-W * 0.5, -H * 0.5 - (r?.batch ? 0 : 14));
    c.lineCap = "butt";
    c.lineJoin = "miter";
    const travel = frozen ? 0.44 : 0.32;
    const shade = reduced || prev < 0 ? 1 : clamp(age / travel),
      q = ease(shade);

    const dim = 1 - 0.54 * zoom;
    for (const path of inputs) {
      line(c, path.points, r?.trade ? "#80878e" : "#8e979f48", r?.trade ? 1.4 : 0.75);
      if (r?.trade) {
        arrow(c, path, GREY, 1);
        if (focus === 0 && !reduced && age < 0.65) pulse(c, path, age / 0.65, RED, 13, 1);
      }
    }
    // Fade the assembled states as one image. Fading the individual parts
    // makes the interior red plate show through the lid during a fault.
    const onBranch = (j: number) => j === first || j === 5 || j === 6;
    for (let j = 0; j < labels.length; j++) if (!onBranch(j)) node(j);
    if (zoom > 0.001) {
      c.save();
      c.globalCompositeOperation = "source-atop";
      c.fillStyle = WHITE;
      c.globalAlpha = zoom * 0.31;
      c.fillRect(-1, -1, W + 2, H + 18);
      c.restore();
    }
    for (const { a, b, path, job } of routes) {
      const failed = b === 5 && onChange.has(5);
      const branch = b === 5 || a === 5 || a === 6;
      const traversed = job !== undefined ? children.includes(job) : pose.took(a, b);
      const ink = failed ? RED : traversed ? "#383f47" : "#a4aab1";
      c.save();
      c.globalAlpha = branch ? 1 : dim;
      if (failed || (branch && !traversed)) c.setLineDash([5, 5]);
      line(c, path.points, ink, traversed ? 1.5 : 1.15);
      c.setLineDash([]);
      arrow(c, path, ink, 1);
      c.restore();
    }
    // Recorded traffic has a separate clock from the selected workflow.
    if (!reduced)
      for (const [path, time, id, input] of work) {
        const u = ((clock - time + 1040) % 10.4) / (input ? 0.94 : 0.65 + (id % 7) * 0.048);
        if (u > 1) continue;
        const hot = id % 6 === 0;
        pulse(c, path, u, hot ? RED : "#77818a", input ? 5 : hot ? 10 : 7, dim * (hot ? 0.89 : 0.63));
      }
    for (const edge of routes) {
      const { a, b, path, label, caption } = edge;
      const branch = b === 5 || a === 5 || a === 6;
      const failed = b === 5 && onChange.has(5);
      const [x, y] = path.at(0.5);
      const horizontal =
        abs(path.at(0.48)[1] - path.at(0.52)[1]) < abs(path.at(0.48)[0] - path.at(0.52)[0]);
      if (label) {
        const col = failed ? RED : GREY;
        const [lx, ly] = caption ?? [x + (horizontal ? 0 : failed ? 20 : 13), y + (horizontal ? -19 : 0)];
        c.save();
        c.globalAlpha = branch ? 1 : 1 - 0.38 * zoom;
        txt(c, label, lx, ly, 15, col, horizontal || caption ? "center" : "left", 480);
        c.restore();
      }
      if (a === prev && b === focus && shade < 1) {
        // The missing acknowledgement stops at the break. It never arrives.
        if (edge.job === undefined || edge.channel === 1)
          pulse(c, path, failed && kind !== "stock" ? q * 0.5 : q, RED, 16, 1);
      }
      if (failed && kind !== "stock") {
        c.save();
        c.globalAlpha = frozen ? ease(clamp((shade - 0.4) / 0.4)) : 1;
        const radius = frozen ? 10 : 8;
        dot(c, x, y, radius, RED);
        line(
          c,
          [
            [x - 3, y - 3],
            [x + 3, y + 3],
          ],
          WHITE,
          1.8,
        );
        line(
          c,
          [
            [x - 3, y + 3],
            [x + 3, y - 3],
          ],
          WHITE,
          1.8,
        );
        c.restore();
      }
    }
    if (r?.batch) {
      for (const j of [1, 2]) {
        const x = P[j][0],
          ink = focus === j ? RED : INK;
        line(
          c,
          [
            [x, P[7][1] - 8],
            [x, P[10][1] + 8],
          ],
          ink,
          7,
        );
        if (!phone)
          txt(c, j === 1 ? "Split" : children.length + " / 4", x, 29, 14, ink, "center", 520, true);
      }
      for (let job = 0; job < 4; job++) {
        const [x, y] = P[7 + job];
        const done = children.includes(job);
        const problem = job === 1 && frozen,
          retry = job === 1 && state?.flags.retried;

        const status = done
          ? "Done"
          : problem
            ? "Stopped"
            : retry
              ? "Retry"
              : job === 1 && after
                ? "Checked"
                : onChange.has(1)
                  ? "Pending"
                  : "Ready";
        jobState(c, x, y, jobWidth, "Job " + (job + 1), status, problem || (!!retry && !done), done);
      }
    }

    function node(j: number) {
      if (r?.batch && (j === 1 || j === 2)) return;
      const [x, y] = P[j];
      const active = j === focus,
        visited = onChange.has(j);
      let [name, desc, mark] = labels[j];
      if (r?.shop && j === 0) desc = r.market + " order";
      if (r?.document && j < 2 && state?.balances[j]) desc = state.balances[j] + "% confidence";
      if (r?.document && j === 3 && state?.flags.retried) desc = "Second attempt";
      if (r?.trade && j === 5 && visited) desc = r.input.amount.toLocaleString("en-GB") + " in clearing";
      if (r?.batch && j === 3) desc = children.length + " of 4 results";
      if (kind === "enrichment" && j === 1 && visited) desc = "North Vale · 64%";
      if (kind === "enrichment" && j === 3 && visited) desc = "North Vale Ltd";
      if (kind === "stock" && j === 2 && visited) desc = "2 reserved · 3 left";
      if (after && j === 6)
        desc = {
          stock: "5 filters received",
          enrichment: "Approval saved",
          trade: "Debit found",
          shop: "Parcel found",
          document: "No entry found",
          batch: "",
          supply: "3 already reserved",
        }[kind];
      const strength = active ? q : prev === j ? 1 - q : 0;
      c.save();
      if (r?.batch && j >= 5) {
        jobState(c, x, y, jobWidth, j === 6 && after ? "Retry allowed" : name, "", active, visited);
      } else if (j === decision) {
        const stock = kind === "stock";
        gate(
          c,
          x,
          y,
          strength,
          visited,
          stock ? "ERP stock" : "Reviewer",
          stock
            ? after
              ? "In stock"
              : onChange.has(5)
                ? "Empty"
                : "2 available?"
            : visited && !active
              ? "Approved"
              : kind === "enrichment"
                ? "Check name"
                : "Check text",
        );
      } else if (j === 4) {
        const colour = active ? RED : GREY;
        dot(c, x, y, 17, WHITE, colour, 1.6);
        dot(c, x, y, 11 + 2 * strength, colour);
        if (active)
          line(
            c,
            [
              [x - 6, y],
              [x - 2, y + 4],
              [x + 6, y - 5],
            ],
            WHITE,
            2,
          );
        const side = phone && (r?.supply || kind === "stock");
        const above = r?.document || (r?.shop && !phone);
        txt(
          c,
          name,
          x + (side ? 29 : 0),
          y + (side ? 0 : above ? -36 : 38),
          phone ? 17 : 16,
          active ? INK : GREY,
          side ? "left" : "center",
          580,
        );
      } else {
        stackState(c, x, y, mark, strength, visited, phone);
        txt(c, name, x, y + (phone ? 49 : 57), 20, strength > 0.5 ? RED : INK, "center", 610);
        txt(c, desc, x, y + (phone ? 71 : 80), 16, GREY, "center", 440);
        if (r?.document && state && j < 2) {
          const bar = y + (phone ? 83 : 92);
          line(
            c,
            [
              [x - 48, bar],
              [x + 48, bar],
            ],
            "#cdd1d5",
            2,
          );
          if (state.balances[j])
            line(
              c,
              [
                [x - 48, bar],
                [x - 48 + 0.96 * state.balances[j], bar],
              ],
              RED,
              2,
            );
        }
      }
      c.restore();
    }
    for (let j = 0; j < labels.length; j++) if (onBranch(j)) node(j);
    c.restore();
  }
  return render;
}
