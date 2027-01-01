import { evidence } from "./evidence.ts";
import {
  INITIAL_BANK_TOTAL,
  INITIAL_TOTAL_STOCK,
  type VisualEvent,
  type VisualEventKind,
  type VisualEventMap,
} from "../../engine/contracts.ts";
import { loadWasmBridge, WasmBridgeError } from "../../engine/wasmBridge.ts";
import {
  interruptedWorkflow,
  scenarios,
  simulate,
  type Family,
  type Snapshot,
  type Trace,
} from "./modelTrace.ts";

export type { Family };

type Group = Exclude<Family, "supply">;
type BackgroundPath = {
  start: number;
  finish: number;
  path: [number, string][];
  childTicks?: [number, number][];
};
export type Fleet = Record<Group, BackgroundPath[]> & { meta: Record<Group, { ticks: number }> };

export interface Frame {
  index: number;
  tick: number;
  step: number | string;
  phase: string;
  balances: [number, number, number];
  flags: { authorisedProbe: boolean; verified: boolean; retried: boolean };
  held: boolean;
  applied: string[];
  completedChildren: number[];
  done: boolean;
}

export interface FlowRun {
  family: Family;
  proof: {
    faultTick: number;
    checkTick: number;
    doneTick: number;
    attempts: number;
    effects: number;
    ackMissing: boolean;
    confirmed: boolean;
  };
  supply: boolean;
  trade: boolean;
  shop: boolean;
  document: boolean;
  batch: boolean;
  history: Frame[];
  input: { amount: number };
  qty: number;
  price: number;
  amount: string;
  market: "Amazon" | "eBay";
  describe(frame: Frame): [string];
}

function check(condition: unknown, problem: string): asserts condition {
  if (!condition) throw new Error(problem);
}

function checkSnapshot(s: Snapshot) {
  check(s.doubleExecutions === 0 && s.violations.length === 0, "Simulation invariant violated");
  const total = s.bank_accounts.reduce((sum, n) => sum + n, s.bank_pending_clearing);
  check(total === INITIAL_BANK_TOTAL, "Cash total changed");
  check(
    s.sku_available.length > 0 &&
      s.sku_available.every(
        (n, i) =>
          n >= 0 &&
          s.sku_reserved[i] >= 0 &&
          s.sku_shipped[i] >= 0 &&
          n + s.sku_reserved[i] + s.sku_shipped[i] === INITIAL_TOTAL_STOCK / s.sku_available.length,
      ),
    "Inventory total changed",
  );
}

// A lost reply cannot authorise another claim. Only a later, matching
// ReconcilerProbed event confirming non-execution permits a second attempt.
function recoveryFor(family: Family) {
  const { activity, crash } = scenarios[family];
  const target = interruptedWorkflow(family);
  const beforeEffect = family === "document" || family === "batch";
  let claims = 0,
    effects = 0,
    acknowledgedAttempt = 0,
    key = "";
  let faultTick: number | undefined;
  let probe: VisualEventMap["ReconcilerProbed"] | undefined;

  function observe(event: VisualEvent, authorisedProbe: boolean) {
    if ("ReconcilerProbed" in event) {
      const result = event.ReconcilerProbed;
      check(
        result.workflow_id === target &&
          authorisedProbe &&
          !probe &&
          faultTick !== undefined &&
          result.tick > faultTick &&
          key === result.idempotency_key &&
          result.resolution === (beforeEffect ? "confirmed_not_executed" : "confirmed_succeeded"),
        "Reconciliation key or outcome differs",
      );
      probe = result;
    }
    if ("PodClaimed" in event && event.PodClaimed.activity === activity) {
      claims++;
      check(
        event.PodClaimed.attempt === claims &&
          (claims === 1 || (claims === 2 && beforeEffect && probe)),
        "Unverified retry",
      );
    }
    if ("ExternalEffectApplied" in event && event.ExternalEffectApplied.activity === activity) {
      check(
        event.ExternalEffectApplied.succeeded &&
          effects === 0 &&
          (beforeEffect ? probe && claims === 2 : faultTick === undefined && claims === 1),
        "Unexpected external effect",
      );
      effects++;
    }
    if ("PodCrashed" in event) {
      check(
        event.PodCrashed.activity === activity &&
          event.PodCrashed.tick === crash &&
          claims === 1 &&
          faultTick === undefined &&
          event.PodCrashed.after_effect === !beforeEffect,
        "Unexpected worker crash",
      );
      faultTick = event.PodCrashed.tick;
    }
    if ("UnknownShieldRaised" in event) {
      const hold = event.UnknownShieldRaised;
      check(
        hold.activity === activity &&
          faultTick !== undefined &&
          !key &&
          hold.idempotency_key &&
          effects === Number(!beforeEffect),
        "Missing evidence for the interrupted request",
      );
      key = hold.idempotency_key;
    }
    if ("ReturnAckDelivered" in event && event.ReturnAckDelivered.activity === activity) {
      // The event carries no attempt number. Only a second claim following
      // a negative probe may produce an acknowledgement for this activity.
      check(
        probe &&
          claims === 2 &&
          effects === 1 &&
          !acknowledgedAttempt &&
          event.ReturnAckDelivered.succeeded,
        "Unexpected acknowledgement",
      );
      acknowledgedAttempt = claims;
    }
  }

  return {
    target,
    beforeEffect,
    observe,
    get authorisedProbe() {
      return !!key;
    },
    get pending() {
      return !!key && !probe;
    },
    get verified() {
      return !!probe;
    },
    get retried() {
      return claims > 1;
    },
    proof(doneTick: number): FlowRun["proof"] {
      const ackMissing = acknowledgedAttempt !== 1;
      check(
        faultTick !== undefined &&
          probe &&
          probe.tick <= doneTick &&
          effects === 1 &&
          claims === (beforeEffect ? 2 : 1) &&
          acknowledgedAttempt === (beforeEffect ? 2 : 0),
        "Incomplete recovery evidence",
      );
      return {
        faultTick,
        checkTick: probe.tick,
        doneTick,
        attempts: claims,
        effects,
        ackMissing,
        confirmed: probe.resolution === "confirmed_succeeded",
      };
    },
  };
}

export function projectFlow(family: Family, trace: Trace): FlowRun {
  const { id, frames, events } = trace;
  const spec = scenarios[family];
  const recovery = recoveryFor(family);
  const supply = family === "supply",
    trade = family === "trade",
    shop = family === "shop";
  const batch = family === "batch",
    document = family === "document";
  const initial = frames.find((s) => s.state)?.state;
  check(initial && id === spec.id && frames.length === spec.last + 1, "Unexpected scenario");
  const children =
    "batch_id" in initial
      ? Array.from(
          { length: initial.expected_children },
          (_, index) => `batch-child:${initial.batch_id}:${index}`,
        )
      : [];
  const qty = trade ? 22 : "quantity" in initial ? initial.quantity : batch ? children.length : 1;
  const amount = "amount" in initial ? initial.amount : 0;
  const price = trade ? 121 : 0;
  const history: Frame[] = [];
  const applied: string[] = [],
    completedChildren: number[] = [];
  let seq = 0,
    succeeded = 0,
    spawned = false;
  let doneTick: number | undefined;

  const balances = (s: Snapshot): Frame["balances"] => {
    if ("from_account" in initial) {
      return [
        s.bank_accounts[initial.from_account],
        s.bank_pending_clearing,
        s.bank_accounts[initial.to_account],
      ];
    }
    if ("sku_id" in initial) {
      const i = initial.sku_id;
      return [s.sku_available[i], s.sku_reserved[i], s.sku_shipped[i]];
    }
    if ("fast_confidence_bps" in initial) {
      return [
        applied.includes("ocr_fast") ? initial.fast_confidence_bps / 100 : 0,
        applied.includes("ocr_fallback") ? initial.fallback_confidence_bps / 100 : 0,
        Number(!!s.state && "index_id" in s.state && !!s.state.index_id),
      ];
    }
    return [qty - completedChildren.length, succeeded, completedChildren.length - succeeded];
  };

  // Marketplace, warehouse scans, payment capture and trade tickets illustrate
  // integrations around the Blood order and transfer machines. They add no effects.
  function illustrate(frame: Frame, ...steps: string[]) {
    for (const step of steps) history.push({ ...frame, step, index: history.length });
  }
  const opening: Frame = {
    tick: -1,
    index: 0,
    step: -1,
    phase: "",
    balances: balances(frames[0]),
    applied: [],
    completedChildren: [],
    flags: { authorisedProbe: false, verified: false, retried: false },
    done: false,
    held: false,
  };
  if (trade) {
    check(qty * price === amount, "Trade tickets disagree with transfer amount");
    illustrate(opening, "tickets", "match");
  }
  if (shop) illustrate(opening, "purchase", "import", "duplicate");

  for (const [tick, s] of frames.entries()) {
    checkSnapshot(s);
    check(s.tick === tick && seq <= s.sequence && s.sequence <= events.length, "Invalid frame sequence");
    const { authorisedProbe } = recovery;
    while (seq < s.sequence) {
      const event = events[seq++];
      const data: VisualEventMap[VisualEventKind] = Object.values(event)[0];
      check(data.seq === seq && data.tick === tick, "Invalid event sequence");
      if (!("workflow_id" in data)) continue;
      const child = children.indexOf(data.workflow_id);
      if (data.workflow_id !== id && child < 0) continue;
      if ("MissionSpawned" in event) {
        check(!spawned && data.workflow_id === id, "Duplicate submission");
        spawned = true;
      }
      if ("MissionFinished" in event && data.workflow_id === id) {
        check(
          spawned && doneTick === undefined && event.MissionFinished.status_tag === spec.final,
          "Unexpected completion",
        );
        doneTick = event.MissionFinished.tick;
      }
      if (child >= 0 && "MissionFinished" in event) {
        check(!completedChildren.includes(child), "Duplicate child result");
        completedChildren.push(child);
        if (event.MissionFinished.status_tag === "Succeeded") succeeded++;
      }
      if ("ExternalEffectApplied" in event && event.ExternalEffectApplied.succeeded) {
        applied.push(event.ExternalEffectApplied.activity);
      }
      if (data.workflow_id === recovery.target) recovery.observe(event, authorisedProbe);
    }
    const { pending, beforeEffect, verified, retried } = recovery;
    check((s.state?.phase === spec.final) === (doneTick !== undefined), "Completion tick differs");
    check(s.unknown === Number(pending), "Unresolved outcome count differs");
    const values = balances(s);
    if (pending && !beforeEffect) {
      check(
        trade ? values[1] === amount : values[shop ? 2 : 1] === qty,
        "Missing effect at the time of the crash",
      );
    }
    const frame: Frame = {
      index: history.length,
      tick,
      step: tick,
      phase: s.state?.phase ?? "",
      balances: values,
      held: pending && (beforeEffect || !authorisedProbe),
      flags: { authorisedProbe, verified, retried },
      applied: [...applied],
      completedChildren: [...completedChildren],
      done: false,
    };
    history.push(frame);
    if (shop && tick === 8) {
      check(
        s.state && "auth_id" in s.state && s.state.auth_id && values[1] === qty,
        "Picking requires reserved stock and authorisation",
      );
      illustrate(frame, "pick", "pack");
    }
  }

  const last = history[history.length - 1];
  const final = frames[spec.last].state;
  check(
    seq === events.length && doneTick !== undefined && final?.phase === spec.final,
    "Unverified terminal outcome",
  );
  if (trade) {
    check(
      last.balances[1] === 0 &&
        last.balances[0] === opening.balances[0] - amount &&
        last.balances[2] === opening.balances[2] + amount,
      "Cash legs disagree",
    );
    illustrate(last, "positions");
  }
  if (shop) {
    check(
      "tracking_id" in final && final.tracking_id && final.auth_id,
      "Capture requires a confirmed shipment",
    );
    illustrate(last, "capture", "update");
  }
  if (document) check("index_id" in final && final.index_id && final.reviewer, "Document result missing");
  if (batch) {
    const report = "tracker" in final && final.tracker.CompletedWithReport;
    check(
      report &&
        !last.balances[0] &&
        report.total === qty &&
        report.succeeded === succeeded &&
        report.failed + report.dead_lettered === last.balances[2],
      "Report disagrees with child results",
    );
  }
  history[history.length - 1].done = true;
  return {
    family,
    proof: recovery.proof(doneTick),
    supply,
    trade,
    shop,
    document,
    batch,
    history,
    qty,
    price,
    input: { amount },
    market: "Amazon",
    amount:
      "amount_cents" in initial
        ? `$${(initial.amount_cents / 100).toFixed(2)}`
        : `${amount.toLocaleString("en-GB")} units`,
    describe(f) {
      if (f.done) return [document ? "Document indexed" : "Batch complete"];
      if (f.flags.verified && !f.flags.retried) return ["First attempt did not run"];
      if (batch) {
        if (f.phase === "Ingesting") return ["Preparing the batch"];
        if (!f.balances[0]) return ["All items reported"];
        return [f.flags.retried ? "Second attempt in progress" : "Waiting for child results"];
      }
      if (f.phase === "OcrFast") return ["Reading the document"];
      if (f.phase === "OcrFallback") return ["Checking the text again"];
      if (f.phase === "HumanReview") return ["Review required"];
      return [f.flags.retried ? "Indexing on attempt 2" : "Text approved"];
    },
  };
}

// A page shares a single streaming instantiation, but each requested scenario
// gets its own short-lived session. simulate() releases it before returning.
export async function openScenarios(families: Family[], signal: AbortSignal) {
  signal.throwIfAborted();
  if (!families.length) throw new Error("No native scenarios requested");
  let bridge = await loadWasmBridge({ signal }).catch((error) => {
    signal.throwIfAborted();
    if (!(error instanceof WasmBridgeError) || error.code !== "LOAD_FAILED") throw error;
    return null;
  });
  const recorded = !bridge;
  const pending = new Set(families);
  const recordings = new Map<string, Promise<Record<Family, { crash: Trace }>>>();
  function close() {
    signal.removeEventListener("abort", close);
    bridge?.dispose();
    bridge = null;
    recordings.clear();
  }
  // Streaming compilation may finish after navigation cancelled the request.
  if (signal.aborted) close();
  signal.throwIfAborted();
  signal.addEventListener("abort", close, { once: true });

  async function run(family: Family) {
    signal.throwIfAborted();
    if (!pending.delete(family)) throw new Error("Unexpected scenario: " + family);
    try {
      let trace: Trace;
      if (bridge) {
        trace = simulate(bridge, family);
      } else {
        const name = family === "document" || family === "batch" ? "extra" : "cases";
        if (!recordings.has(name)) recordings.set(name, evidence(name, signal));
        const capture = await recordings.get(name)!;
        signal.throwIfAborted();
        trace = capture[family].crash;
      }
      const run = projectFlow(family, trace);
      return family === "shop" ? [run, { ...run, market: "eBay" as const }] : [run];
    } finally {
      if (!pending.size) close();
    }
  }
  return { recorded, run };
}

// Batch entry point for checking all published captures against the engine.
export async function prepareFlows(families: Family[], signal: AbortSignal) {
  signal.throwIfAborted();
  if (!families.length) return { runs: {}, recorded: false, fleet: await evidence<Fleet>("traffic", signal) };
  const [simulation, fleet] = await Promise.all([
    openScenarios(families, signal).then(async ({ run, recorded }) => {
      const runs: Partial<Record<Family, FlowRun[]>> = {};
      await Promise.all([...new Set(families)].map(async (family) => {
        runs[family] = await run(family);
      }));
      return { runs, recorded };
    }),
    evidence<Fleet>("traffic", signal),
  ]);
  return { ...simulation, fleet };
}
