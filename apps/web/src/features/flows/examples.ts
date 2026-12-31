// Illustrative integrations. All inputs are synthetic and time is logical.
// The worker resumes from a JSON checkpoint, with no external API calls.
export interface ExampleStep {
  node: number;
  title: string;
  message: string;
  values: [number, number, number];
  tick: number;
  restored: boolean;
}

type Stock = {
  stage: "order" | "checking" | "waiting" | "restocked" | "reserved" | "notified";
  order: string;
  sku: string;
  quantity: number;
  available: number;
  reserved: number;
  checks: number;
  receipts: string[];
  notifications: number;
};

export function webOrder(): Stock {
  return {
    stage: "order",
    order: "W-1042",
    sku: "filter",
    quantity: 2,
    available: 0,
    reserved: 0,
    checks: 0,
    receipts: [],
    notifications: 0,
  };
}

type StockEvent =
  | { type: "check" | "retry-stock" | "notify" }
  | { type: "result"; check: number }
  | { type: "restock"; sku: string; receipt: string; units: number };

// Only a new receipt for the requested SKU can wake a waiting order.
// A second delivery of the same event cannot change inventory.
export function stockTransition(s: Stock, event: StockEvent): Stock {
  switch (event.type) {
    case "check":
    case "retry-stock":
      if (s.stage !== (event.type === "check" ? "order" : "restocked")) return s;
      return { ...s, stage: "checking", checks: s.checks + 1 };
    case "result":
      if (s.stage !== "checking" || event.check !== s.checks) return s;
      if (s.available < s.quantity) return { ...s, stage: "waiting" };
      return { ...s, stage: "reserved", available: s.available - s.quantity, reserved: s.quantity };
    case "restock":
      if (
        s.stage !== "waiting" ||
        event.sku !== s.sku ||
        !event.receipt ||
        s.receipts.includes(event.receipt) ||
        !Number.isSafeInteger(event.units) ||
        event.units <= 0
      )
        return s;
      return {
        ...s,
        stage: "restocked",
        available: s.available + event.units,
        receipts: [...s.receipts, event.receipt],
      };
    case "notify":
      if (s.stage !== "reserved") return s;
      return { ...s, stage: "notified", notifications: s.notifications + 1 };
  }
}

type Entity = { name: string; confidence: number };
type CaseFile = {
  stage: "intake" | "extracted" | "review" | "approved" | "offline" | "enriched" | "indexed";
  id: string;
  person?: Entity;
  organisation?: Entity;
  approval?: { reviewer: string; organisation: string };
  retryAt?: number;
  restored: boolean;
  supplierId?: string;
  extractions: number;
  reviews: number;
  submissions: number;
  indexed: number;
};

export function caseFile(): CaseFile {
  return {
    stage: "intake",
    id: "C-218",
    restored: false,
    extractions: 0,
    reviews: 0,
    submissions: 0,
    indexed: 0,
  };
}

type CaseEvent =
  | { type: "extract"; person: Entity; organisation: Entity }
  | { type: "approve"; reviewer: string; organisation: string }
  | { type: "review" | "offline-before-send" | "timer" | "index" };

const reviewThreshold = 90;
const suppliers = new Map([["North Vale Ltd", "NV-23"]]);

export function caseTransition(s: CaseFile, event: CaseEvent, tick: number): CaseFile {
  if (!Number.isSafeInteger(tick) || tick < 0) return s;
  switch (event.type) {
    case "extract":
      if (s.stage !== "intake") return s;
      return {
        ...s,
        stage: "extracted",
        person: event.person,
        organisation: event.organisation,
        extractions: s.extractions + 1,
      };
    case "review":
      if (s.stage !== "extracted" || !s.organisation || s.organisation.confidence >= reviewThreshold)
        return s;
      return { ...s, stage: "review" };
    case "approve":
      if (s.stage !== "review" || !event.reviewer.trim() || !event.organisation.trim()) return s;
      return {
        ...s,
        stage: "approved",
        approval: { reviewer: event.reviewer, organisation: event.organisation },
        reviews: s.reviews + 1,
      };
    case "offline-before-send":
      // No request left the worker. An unknown result would require reconciliation.
      if (s.stage !== "approved" || s.submissions !== 0) return s;
      return { ...s, stage: "offline", retryAt: tick + 4 };
    case "timer": {
      if (s.stage !== "offline" || s.retryAt === undefined || tick < s.retryAt) return s;
      if (!s.approval || s.submissions !== 0) return s;
      const supplierId = suppliers.get(s.approval.organisation);
      if (!supplierId) return s;
      return {
        ...s,
        stage: "enriched",
        supplierId,
        submissions: s.submissions + 1,
        retryAt: undefined,
      };
    }
    case "index":
      if (s.stage !== "enriched" || !s.supplierId) return s;
      return { ...s, stage: "indexed", indexed: s.indexed + 1 };
  }
}

type Caption = [node: number, title: string, message: string];

function stockCaption(s: Stock): Caption {
  switch (s.stage) {
    case "order":
      return [0, "Web order", `Order ${s.order} requests ${s.quantity} filters.`];
    case "checking":
      return [
        1,
        "ERP check",
        s.checks === 1 ? "Checking warehouse stock." : "Restock triggers an automatic stock recheck.",
      ];
    case "waiting":
      return [2, "Await stock", "No stock. Order saved until the next delivery."];
    case "restocked":
      return [3, "Restocked", `${s.available} filters available. Order ${s.order} resumes.`];
    case "reserved":
      return [4, "Reserved", `${s.reserved} filters reserved for ${s.order}.`];
    case "notified":
      return [5, "Fulfilment", "Fulfilment receives one instruction to pick the order."];
  }
}

function stockSteps(): ExampleStep[] {
  let s = webOrder();
  const steps: ExampleStep[] = [];
  function record(tick: number) {
    const [node, title, message] = stockCaption(s);
    steps.push({
      tick,
      node,
      title,
      message,
      values: [s.available, s.reserved, s.notifications],
      restored: s.receipts.length > 0,
    });
  }
  function send(tick: number, event: StockEvent) {
    const next = stockTransition(s, event);
    if (next === s) return;
    s = next;
    record(tick);
  }
  record(0);
  send(1, { type: "check" });
  send(2, { type: "result", check: 1 });
  const checkpoint = JSON.stringify(s);
  // There are no scheduled checks. The next input is the warehouse receipt.
  s = JSON.parse(checkpoint);
  const delivery = { type: "restock", sku: "filter", receipt: "R-51", units: 5 } as const;
  send(7, delivery);
  send(7, delivery);
  send(8, { type: "retry-stock" });
  send(9, { type: "result", check: 2 });
  send(10, { type: "notify" });
  return steps;
}

function caseCaption(s: CaseFile): Caption {
  switch (s.stage) {
    case "intake":
      return [0, "Intake", `Case ${s.id} arrives for processing.`];
    case "extracted":
      return [
        1,
        "Extract",
        `${s.person!.name} ${s.person!.confidence}% · ${s.organisation!.name} ${s.organisation!.confidence}%`,
      ];
    case "review":
      return [2, "Review", `Organisation confidence below ${reviewThreshold}%. Human review required.`];
    case "approved":
      return [3, "Approved", `Reviewer corrects and approves ${s.approval!.organisation}.`];
    case "offline":
      return s.restored
        ? [5, "Restored", "Worker restarts with the approved details and timer."]
        : [4, "Offline", "Nothing was sent, so it’s safe to schedule a retry."];
    case "enriched":
      return [6, "Enriched", `Automatic retry adds supplier ID ${s.supplierId}.`];
    case "indexed":
      return [7, "Indexed", `Case ${s.id} indexed once. No repeat review.`];
  }
}

function enrichmentSteps(): ExampleStep[] {
  let s = caseFile();
  const steps: ExampleStep[] = [];
  function record(tick: number) {
    const [node, title, message] = caseCaption(s);
    steps.push({
      tick,
      node,
      title,
      message,
      values: [s.extractions, s.reviews, s.indexed],
      restored: s.restored,
    });
  }
  function send(tick: number, event: CaseEvent) {
    const next = caseTransition(s, event, tick);
    if (next === s) return;
    s = next;
    record(tick);
  }
  record(0);
  send(1, {
    type: "extract",
    person: { name: "Maya Chen", confidence: 98 },
    organisation: { name: "North Vale", confidence: 64 },
  });
  send(2, { type: "review" });
  send(3, { type: "approve", reviewer: "Reviewer 1", organisation: "North Vale Ltd" });
  send(4, { type: "offline-before-send" });
  const checkpoint = JSON.stringify(s);
  s = { ...JSON.parse(checkpoint), restored: true };
  record(5);
  if (s.retryAt !== undefined) {
    const due = s.retryAt;
    send(due, { type: "timer" });
    send(due + 1, { type: "index" });
  }
  return steps;
}

export function exampleSteps(kind: "stock" | "enrichment"): ExampleStep[] {
  return kind === "stock" ? stockSteps() : enrichmentSteps();
}
