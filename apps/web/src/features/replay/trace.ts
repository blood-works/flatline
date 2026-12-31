import type { replayPage } from "../../server/replay.server.ts";

export type Replay = ReturnType<typeof replayPage>;
type Path = Replay["scenarios"][number];
export type Step = Path["steps"][number];

// Equal phases alone are insufficient. For example, a debit crash is a
// self-loop. A jump to "DebitSucceeded" must retain that missing outcome.
export function choices(paths: Path[], selected: Path, cursor: number) {
  const seen = new Set<string>();
  const prefix = selected.steps.slice(0, cursor);
  return [selected, ...paths].flatMap(path => {
    const next = path.steps[cursor];
    if (!next || seen.has(next.event) ||
        !prefix.every((step, i) => step.event === path.steps[i].event)) return [];
    seen.add(next.event);
    return [{ index: paths.indexOf(path), next, name: path.name }];
  });
}

// These instructions describe the specific evidence supplied by the fixture.
// Neither a timeout nor advancing a clock constitutes reconciliation.
export function instruction(id: string, previous: Step | undefined, next: Step) {
  if (id === "payments.account-transfer") {
    if (previous?.event === "DebitOutcomeUnknown") return "Verify debit receipt";
    if (previous?.event === "CreditOutcomeUnknown") return "Confirm no credit, then retry";
    if (next.event === "DebitOutcomeUnknown") return "Lose debit reply";
    if (next.event === "CreditOutcomeUnknown") return "Crash before credit";
    if (next.event === "ClearingOutcomeUnknown") return "Lose clearing reply";
  }
  if (id === "retail.parcel-dispatch" && next.event === "Lost") {
    return next.from === "Labelling" ? "Lose label receipt" : "Lose collection scan";
  }
  return next.event;
}

export function explanation(id: string, step: Step) {
  if (id === "payments.account-transfer") {
    if (step.event === "DebitOutcomeUnknown")
      return "The ledger changed before the crash. Keep the key in UnknownOutcome. Only a matching receipt lets the coordinator confirm success and issue the credit.";
    if (step.event === "CreditOutcomeUnknown")
      return "The fixture proves the first worker never sent the credit and cannot send it later. Explicitly confirm non-execution before the next claim. A timeout alone would leave the credit parked.";
  }
  return step.action;
}

// A text match is a reading aid only. Qualifiers and abstract event names
// can differ from Blood. Never guess a branch if the same name occurs twice.
export function sourceLine(code: string, symbol: string, step: Step | undefined) {
  const lines = code.split("\n");
  const start = lines.findIndex(line => line.includes("fn " + symbol + ".step("));
  const begin = start < 0 ? 0 : start;
  const end = lines.findIndex((line, i) => i > begin && line.startsWith("}"));
  const candidates = lines.slice(begin, end > begin && start >= 0 ? end : undefined);
  const matches = (line: string, token: string) =>
    line.trimStart().match(/^\.(\w+)/)?.[1] === token;
  if (step) {
    const event = step.event.split(" [")[0];
    const hits = candidates.flatMap((l, i) => matches(l, event) ? [i] : []);
    if (hits.length === 1) {
      const hit = hits[0];
      if (event === "CompensationSucceeded" && ["PaymentSagaMachine","OrderFulfillmentMachine"].includes(symbol)) {
        const branch = step.to === "Compensated" ? ".Ok(.AllCompensated)" : ".Ok(.Compensate(";
        const offset = candidates.slice(hit,hit+22).findIndex(l => l.trimStart().startsWith(branch));
        if (offset >= 0) return begin + hit + offset;
      }
      return begin + hit;
    }
    const state = candidates.findIndex(l => matches(l, step.from));
    if (state >= 0) {
      const indent = candidates[state].search(/\S/);
      const boundary = candidates.findIndex((l, i) => i > state && l.trim() && l.search(/\S/) <= indent);
      const inState = hits.filter(i => i > state && (boundary === -1 || i < boundary));
      if (inState.length === 1) return begin + inState[0];
      return begin + state;
    }
  }
  return begin;
}

export function validStep(raw: string, length: number) {
  return /^(0|[1-9]\d*)$/.test(raw) && Number(raw) <= length;
}

export function checkpoint(initial: string, steps: Step[], cursor: number, href: string, brief: string) {
  return {
    mode: "Synthetic catalogue walkthrough", eventsApplied: cursor,
    state: steps[cursor - 1]?.to ?? initial, lastTransition: steps[cursor - 1] ?? null,
    review: "Separate this prefix from the expected ending. Identify the next required evidence and which effects must still be blocked.",
    replay: href + "&step=" + cursor, brief: brief + "&step=" + cursor,
  };
}

export function handoff(data: Replay, path: Path, cursor: number) {
  return {
    checkpoint: checkpoint(data.initial, path.steps, cursor, path.href, path.brief),
    ...data.brief, scenario: { name: path.name, initial: data.initial, steps: path.steps, end: path.end, expect: path.expect },
  };
}
