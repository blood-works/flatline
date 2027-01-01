// The only fields exposed to the public portal by the native order simulation.
export type Stage = {
  sent: number;
  replies: number;
  partnerReceived?: number;
  partnerReplied?: number;
  waiting: number;
  queued: number;
  down: boolean;
};

export type OrderTrace = {
  id: number;
  channel: string;
  warehouse: string;
  sku: string;
  quantity: number;
  cents: number;
  events: string[];
};

const totals = [
  "started_ms",
  "sampled_ms",
  "received",
  "completed",
  "authorised",
  "audit_failures",
  "open",
  "missing",
  "duplicates",
  "overdue",
  "retries",
  "reconciled",
  "recovered",
  "outages",
  "transitions",
  "web",
  "marketplace",
  "trade",
] as const;
export const stages = ["stock", "payment", "shipping"] as const;
export type Partner = (typeof stages)[number];
export const sites = ["manchester", "rotterdam", "leipzig"] as const;
export type Site = (typeof sites)[number];
export type Depot = {
  available: number;
  reserved: number;
  shipped: number;
  inbound: number;
  orders: number;
  rerouted: number;
};
export type Inventory = Record<Site, Depot>;
export type Product = Inventory & { sku: string };
export type Frame = Record<(typeof totals)[number], number> &
  Record<Partner, Stage> &
  Inventory & { durable?: boolean; trace?: OrderTrace; products?: Product[] };

function record(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error("Expected record");
  return raw as Record<string, unknown>;
}

function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw Error("Invalid count");
  return value;
}

function label(value: unknown): string {
  if (typeof value !== "string" || value.length > 160 || /[\x00-\x1F]/.test(value))
    throw Error("Invalid label");
  return value;
}

function inventory(raw: Record<string, unknown>): Inventory {
  const out = {} as Inventory;
  for (const key of sites) {
    const d = record(raw[key]);
    out[key] = {
      available: count(d.available),
      reserved: count(d.reserved),
      shipped: count(d.shipped),
      inbound: count(d.inbound),
      orders: count(d.orders),
      rerouted: count(d.rerouted),
    };
  }

  return out;
}

export function readFrame(value: unknown): Frame {
  const raw = record(value);
  const out = {} as Frame;
  if (raw.durable !== undefined) {
    if (typeof raw.durable !== "boolean") throw Error("Invalid execution mode");
    out.durable = raw.durable;
  }
  for (const key of totals) out[key] = count(raw[key]);
  if (!out.started_ms || out.sampled_ms < out.started_ms || out.sampled_ms > 8.64e15)
    throw Error("Invalid clock");
  for (const key of stages) {
    const s = record(raw[key]);
    if (typeof s.down !== "boolean") throw Error("Invalid service status");
    out[key] = {
      sent: count(s.sent),
      replies: count(s.replies),
      queued: count(s.queued),
      waiting: count(s.waiting),
      down: s.down,
    };
    // Older snapshots only counted ERP attempts. Native partner readings always
    // come as a pair, including a measured zero during an interruption.
    if (key !== "stock" && (s.partnerReceived !== undefined || s.partnerReplied !== undefined)) {
      out[key].partnerReceived = count(s.partnerReceived);
      out[key].partnerReplied = count(s.partnerReplied);
    }
  }
  Object.assign(out, inventory(raw));
  if (raw.products !== undefined) {
    if (!Array.isArray(raw.products) || raw.products.length !== 6) throw Error("Invalid catalogue");
    out.products = raw.products.map((row) => {
      const item = record(row);
      return { sku: label(item.sku), ...inventory(item) };
    });
    if (new Set(out.products.map((p) => p.sku)).size !== 6) throw Error("Duplicate SKU");
  }
  if (raw.trace !== undefined) {
    const t = record(raw.trace);
    if (!Array.isArray(t.events) || t.events.length > 100) throw Error("Invalid history");
    out.trace = {
      id: count(t.id),
      channel: label(t.channel),
      warehouse: label(t.warehouse),
      sku: label(t.sku),
      quantity: count(t.quantity),
      cents: count(t.cents),
      events: t.events.map(label),
    };
  }
  return out;
}
