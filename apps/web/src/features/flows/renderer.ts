import { stackState } from "../../components/canvas/plates.ts";
import type { Route } from "../../components/canvas/paths.ts";
import { layout } from "./diagram.ts";
import type { Fleet } from "./model";
import type { Pose, ChartRun } from "./timeline.ts";
import { checks, families, type Label } from "./renderer/labels.ts";
import {
  WHITE,
  INK,
  GREY,
  RED,
  clamp,
  ease,
  line,
  dot,
  txt,
  arrow,
  pulse,
  gate,
  jobState,
  traffic,
  type Pen,
} from "./renderer/primitives.ts";

const { abs, exp } = Math;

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
