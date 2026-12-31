// This process admits only orders received from the three channel services.
// Blood acknowledges every legal state change before the next phase can run.
import { setTimeout as delay } from "node:timers/promises";
import { createMachine } from "./native-machine.mjs";
import { createTransport } from "./erp-transport.mjs";
import { railwayService } from "../src/server/deployment.server.ts";

export const MAX_OPEN = 50_000;
const sources = ["web-store", "marketplace", "trade"];
const sites = ["manchester", "rotterdam", "leipzig"];
const nodes = [...sources, ...sites, "payments", "bank-api", "dispatch", "carrier-api"];
const skus = ["FLT-100", "BRG-620", "BLT-250", "GSK-081", "KIT-120", "PMP-430"];
const prices = [1295, 849, 1750, 495, 4599, 7995];
const stages = ["stock", "payment", "shipping"];
const stage = () => ({ sent: 0, replies: 0, queued: 0, waiting: 0, down: false });
const title = (s) => s[0].toUpperCase() + s.slice(1);
const actionStage = {
  reserve: "stock",
  reservation: "stock",
  pay: "payment",
  lookup: "payment",
  dispatch: "shipping",
  track: "shipping",
  ship: "shipping",
  shipped: "shipping",
};
const statusQuery = { reserve: "reservation", pay: "lookup", dispatch: "track", ship: "shipped" };
const lookup = new Set(Object.values(statusQuery));

function total(bins) {
  const out = {};
  for (const key of ["inbound", "available", "reserved", "shipped", "orders", "rerouted"])
    out[key] = bins.reduce((acc, b) => acc + b[key], 0);
  return out;
}

export function createCoordinator({
  env = process.env,
  machine = createMachine(),
  now = Date.now,
  random = Math.random,
  outage,
} = {}) {
  let run = now();
  const live = new Map();
  const partners = { stock: stage(), payment: stage(), shipping: stage() };
  const totals = {
    started_ms: run,
    received: 0,
    completed: 0,
    authorised: 0,
    missing: 0,
    duplicates: 0,
    audit_failures: 0,
    retries: 0,
    reconciled: 0,
    recovered: 0,
    outages: 0,
    transitions: 0,
    web: 0,
    marketplace: 0,
    trade: 0,
  };
  let nextFault = run + 7500,
    restore = 0,
    trace,
    nextTrace = 0,
    stopped = false;
  let identities = [],
    event = "",
    previousInventory;
  const transport = createTransport({
    role: "flatline-erp",
    env,
    onConfirm(items) {
      return items.map((item) => {
        const o = live.get(item.id);
        if (
          !o ||
          item.run !== run ||
          !["dispatch", "track"].includes(o.action) ||
          item.cents !== o.cents ||
          item.quantity !== o.quantity ||
          item.sku !== o.sku
        )
          return { status: "unknown" };
        o.confirmed = true;
        return { status: "ok" };
      });
    },
  });
  const { call } = transport;
  const work = [];
  const readings = new Map();
  // Count the observations at the two API services, not attempts to reach
  // them. Start a new baseline on deployment and hold the last totals when
  // the provider cannot be sampled. Never turn a failed poll into traffic.
  async function measurePartners(baseline = false) {
    await Promise.all(
      [
        ["payment", "bank-api"],
        ["shipping", "carrier-api"],
      ].map(async ([key, target]) => {
        const stage = partners[key];
        const value = await transport.meter(target).catch(() => null);
        stage.partnerReceived ??= 0;
        stage.partnerReplied ??= 0;
        if (!value) return;
        const last = readings.get(key);
        readings.set(key, value);
        if (
          baseline ||
          (last &&
            (last.id !== value.id ||
              last.partnerReceived > value.partnerReceived ||
              last.partnerReplied > value.partnerReplied))
        )
          return;
        stage.partnerReceived += value.partnerReceived - (last?.partnerReceived ?? 0);
        stage.partnerReplied += value.partnerReplied - (last?.partnerReplied ?? 0);
      }),
    );
  }
  function log(o, label) {
    if (o.events.length === 40) o.events.splice(1, 1);
    o.events.push(now() - o.start + " ms · " + label);
  }
  function accept(o, event) {
    work.push({ event, id: o.id, sku: o.sku, quantity: o.quantity, cents: o.cents });
  }
  function route(o, action, ms) {
    o.action = action;
    o.due = now() + ms;
    o.waiting = false;
  }
  function issue(data, source) {
    const { sku, quantity, preferred } = data;
    if (
      !Number.isInteger(sku) ||
      !prices[sku] ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > 60 ||
      !sites.includes(preferred)
    )
      throw Error("Invalid order");
    const o = {
      id: ++totals.received,
      sku,
      quantity,
      preferred,
      site: preferred,
      cents: prices[sku] * quantity,
      primary: random() < 0.6,
      start: now(),
      affected: false,
      channel: ["Web store", "Marketplace", "Trade"][source],
      events: [],
      attempt: 0,
      checks: 0,
    };
    totals[["web", "marketplace", "trade"][source]]++;
    live.set(o.id, o);
    log(o, "Order received · " + title(preferred));
    accept(o, "submit");
    route(o, "reserve", 0);
  }
  function settle(o, result) {
    const { action } = o;
    const { status, cents } = result ?? {};
    const partner = partners[actionStage[action]];
    if (action !== "ship" && action !== "shipped" && status && status !== "lost") partner.replies++;
    if (status === "busy" && !lookup.has(action)) {
      o.affected = true;
      log(o, "Service refused request · retry scheduled");
      return route(
        o,
        action,
        Math.min(3000, 400 * 2 ** Math.min(4, o.attempt++)) * (0.5 + random() / 2),
      );
    }
    if (action === "reserve" && status === "out") {
      o.affected = true;
      o.site = sites[(sites.indexOf(o.site) + 1) % sites.length];
      o.attempt++;
      log(o, "Insufficient stock · checking " + title(o.site));
      return route(o, "reserve", o.site === o.preferred ? 1100 : 0);
    }
    if (
      status !== "ok" ||
      (["pay", "lookup", "dispatch", "track"].includes(action) && cents !== o.cents) ||
      (["dispatch", "track"].includes(action) && !o.confirmed)
    ) {
      // Transport errors are ambiguous. Query the original receipt, never issue
      // a second effect, including when a lookup also fails or the node restarts.
      o.affected = true;
      if (action === "pay") accept(o, "lost");
      if (!lookup.has(action))
        log(o, action === "pay" ? "Payment reply lost" : "No confirmation · checking original receipt");
      // Never resubmit an ambiguous effect. Space unresolved receipt reads
      // further apart so a damaged link cannot starve healthy orders.
      const wait = lookup.has(action)
        ? Math.min(60_000, 3000 * 2 ** Math.min(5, o.checks++)) * (0.75 + random() * 0.25)
        : 900;
      return route(o, statusQuery[action] ?? action, wait);
    }
    if (lookup.has(action)) {
      totals.reconciled++;
      log(o, "Original receipt confirmed");
    }
    o.attempt = 0;
    o.checks = 0;
    switch (action) {
      case "reserve":
      case "reservation":
        log(o, "Stock reserved · " + title(o.site));
        accept(o, "reserve");
        return route(o, "pay", 0);
      case "pay":
      case "lookup":
        totals.authorised++;
        log(o, "Payment approved · A-" + o.id);
        accept(o, "approve");
        return route(o, "dispatch", 0);
      case "dispatch":
      case "track":
        log(o, "Carrier confirmed · S-" + o.id);
        return route(o, "ship", 0);
      case "ship":
      case "shipped":
        accept(o, "ship");
        log(o, "Stock dispatched · order complete");
        if (!live.delete(o.id)) {
          totals.duplicates++;
          return;
        }
        totals.completed++;
        if (o.affected) totals.recovered++;
        if (!trace || (o.affected && now() >= nextTrace)) {
          trace = {
            id: o.id,
            channel: o.channel,
            sku: skus[o.sku],
            quantity: o.quantity,
            cents: o.cents,
            warehouse: title(o.site),
            events: o.events,
          };
          nextTrace = now() + 9000;
        }
    }
  }
  async function send(group) {
    const { action, site } = group[0];
    const target = ["dispatch", "track"].includes(action) ? "payments" : site;
    const key = actionStage[action],
      partner = partners[key];
    const items = group.map((o) => {
      if (o.attempt && !lookup.has(action)) totals.retries++;
      if (!["ship", "shipped"].includes(action)) partner.sent++;
      if (!lookup.has(action) || o.attempt === 0)
        log(
          o,
          {
            reserve: "Reserve stock",
            reservation: "Check original reservation",
            pay: "Authorise A-" + o.id,
            lookup: "Check original key A-" + o.id,
            dispatch: "Request carrier label",
            track: "Check original label",
            ship: "Update warehouse",
            shipped: "Verify dispatch",
          }[action],
        );
      return {
        run,
        id: o.id,
        sku: o.sku,
        quantity: o.quantity,
        cents: o.cents,
        preferred: o.preferred,
        primary: outage ? true : o.primary,
        down: partner.down,
      };
    });
    const results = await call(target, action, items).catch(() => []);
    group.forEach((o, i) => {
      // Simulated processing time is added after the actual service round trip.
      o.result = results[i];
      o.due =
        now() +
        (action === "ship"
          ? 0
          : key === "payment"
            ? 140 + random() * 450
            : key === "shipping"
              ? 180 + random() * 670
              : 60 + random() * 200);
      o.waiting = true;
    });
  }
  async function tick() {
    const t = now();
    if (outage) {
      const down = outage();
      for (const k of stages) partners[k].down = k === down;
    } else if (t >= nextFault) {
      const down = stages[totals.outages++ % 3];
      for (const k of stages) partners[k].down = k === down;
      restore = t + 5000 + Math.floor(random() * 4000);
      nextFault = restore + 12000 + Math.floor(random() * 11000);
    } else if (t >= restore) for (const k of stages) partners[k].down = false;
    const groups = new Map();
    for (const o of live.values()) {
      if (o.due > t) continue;
      if (o.waiting) {
        settle(o, o.result);
        continue;
      }
      const key = o.site + "-" + o.action;
      const group = groups.get(key) ?? [];
      if (group.length < 512) group.push(o);
      groups.set(key, group);
    }
    const demand = Math.floor(31 + random() * 9 + ((t - run) % 37000 < 6000 ? 24 : 0));
    // Allocate the remaining slots before issuing parallel requests. No
    // channel generates an order that has to be discarded at the cap.
    let remaining = MAX_OPEN - live.size;
    const arrivals = await Promise.all(
      sources.map((source, i) => {
        const count = Math.min(remaining, Math.round(demand * [0.55, 0.34, 0.11][i]));
        remaining -= count;
        return count > 0 ? call(source, "orders", [{ count }]).catch(() => []) : [];
      }),
    );
    for (const [source, rows] of arrivals.entries()) for (const row of rows) issue(row, source);
    while (work.length) {
      const events = work.splice(0, 4096);
      totals.transitions += await machine.apply(events);
      event = {
        submit: "Order received",
        reserve: "Stock reserved",
        lost: "Checking authorisation",
        approve: "Payment approved",
        ship: "Order dispatched",
      }[events.at(-1).event];
    }
    await Promise.all([...groups.values()].map(send));
  }
  async function snapshot() {
    const [inventory] = await Promise.all([
      Promise.all(sites.map((site) => call(site, "inventory", [{ run }]))),
      measurePartners(),
    ]);
    const sample = { ...totals, open: live.size, overdue: 0, sampled_ms: now(), trace };
    const ids = new Set();
    for (const key of stages) sample[key] = { ...partners[key], waiting: 0, queued: 0 };
    for (const o of live.values()) {
      ids.add(o.id);
      if (sample.sampled_ms - o.start > 30000) sample.overdue++;
      sample[actionStage[o.action]][o.waiting ? "waiting" : "queued"]++;
    }
    sample.missing = Math.max(0, sample.received - sample.completed - ids.size);
    let failed = sample.received !== sample.completed + ids.size || live.size !== ids.size;
    sample.products = skus.map((sku, i) => {
      const item = { sku };
      for (const [index, site] of sites.entries()) {
        const b = inventory[index][i];
        const prior = previousInventory?.[index]?.[i];
        if (
          b.inbound !== b.available + b.reserved + b.shipped ||
          (prior && (b.inbound < prior.inbound || b.shipped < prior.shipped || b.orders < prior.orders))
        )
          failed = true;
        item[site] = b;
      }
      return item;
    });
    sites.forEach((site, i) => (sample[site] = total(inventory[i])));
    previousInventory = inventory;
    const reservedOrders = sites.reduce((sum, site) => sum + sample[site].orders, 0);
    if (reservedOrders < sample.completed || reservedOrders > sample.received) failed = true;
    if (failed) sample.audit_failures = ++totals.audit_failures;
    return sample;
  }
  async function observe() {
    const readings = await Promise.all(nodes.map((name) => transport.observe(name).catch(() => null)));
    identities = readings.filter(Boolean);
  }
  return {
    tick,
    snapshot,
    observe,
    transport,
    async verifyMachine() {
      await machine.apply([]);
    },
    async pendingServices() {
      const unavailable = await Promise.all(
        nodes.map(async (name) => {
          try {
            await transport.ready(name);
            return null;
          } catch {
            return name;
          }
        }),
      );
      return unavailable.filter(Boolean);
    },
    nodes() {
      const service = railwayService();
      return service
        ? [
            {
              ...service,
              name: "flatline-erp",
              requests: transport.requests(),
              ...transport.traffic(),
              transitions: totals.transitions,
              event,
            },
            ...identities,
          ]
        : [];
    },
    close() {
      stopped = true;
      machine.close();
    },
    async runLoop(record) {
      // Deployment wait time is not part of the measured run.
      await measurePartners(true);
      run = totals.started_ms = now();
      nextFault = run + 7500;
      let due = run + 1000,
        refresh = run;
      while (!stopped) {
        const start = now();
        if (start >= refresh) {
          refresh = start + 4000;
          void observe();
        }
        await tick();
        if (now() >= due) {
          // A missing warehouse means no complete stock audit for this second.
          const sample = await snapshot().catch(() => null);
          if (sample) record(JSON.stringify(sample));
          due += 1000;
          if (due <= now()) due = now() + 1000;
        }
        await delay(Math.max(0, 100 - now() + start));
      }
    },
  };
}
