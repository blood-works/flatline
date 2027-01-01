import assert from "node:assert/strict";
import test from "node:test";
import {
  caseFile,
  caseTransition,
  exampleSteps,
  stockTransition,
  webOrder,
} from "../../../src/features/flows/examples.ts";

const delivery = { type: "restock", receipt: "R-51", sku: "filter", units: 5 };
const extracted = {
  type: "extract",
  person: { name: "Maya Chen", confidence: 98 },
  organisation: { name: "North Vale", confidence: 64 },
};
const approval = { type: "approve", reviewer: "Reviewer 1", organisation: "North Vale Ltd" };
const restart = (state) => JSON.parse(JSON.stringify(state));

test("the ERP waits for a new delivery of the right SKU, even across a restart", () => {
  const order = webOrder();
  const checked = stockTransition(order, { type: "check" });
  const pending = restart(stockTransition(checked, { type: "result", check: 1 }));
  assert.equal(pending.stage, "waiting");
  for (const event of [
    { type: "retry-stock" },
    { type: "check" },
    { type: "notify" },
    { ...delivery, sku: "valve" },
    { ...delivery, units: 0 },
  ])
    assert.equal(stockTransition(pending, event), pending);
  assert.equal(pending.checks, 1);
  const partial = { ...delivery, units: 1 };
  const resumed = stockTransition(pending, partial);
  assert.equal(stockTransition(resumed, partial), resumed);
  const checking = stockTransition(resumed, { type: "retry-stock" });
  assert.equal(stockTransition(checking, { type: "result", check: 1 }), checking);
  const stillShort = restart(stockTransition(checking, { type: "result", check: 2 }));
  assert.equal(stillShort.stage, "waiting");
  assert.equal(stillShort.available, 1);
  assert.equal(stockTransition(stillShort, partial), stillShort);
  assert.equal(stillShort.order, order.order);
});

test("a duplicate receipt, result or notification never repeats the reservation or fulfilment", () => {
  let s = webOrder();
  for (const event of [
    { type: "check" },
    { type: "result", check: 1 },
    delivery,
    { type: "retry-stock" },
    { type: "result", check: 2 },
    { type: "notify" },
  ]) {
    s = restart(stockTransition(s, event));
    assert.equal(stockTransition(s, event), s);
  }
  assert.equal(s.checks, 2);
  assert.equal(s.available, 3);
  assert.equal(s.reserved, 2);
  assert.equal(s.notifications, 1);
});

test("enrichment cannot start with an unreviewed organisation or a blank approval", () => {
  const raw = caseTransition(caseFile(), extracted, 1);
  assert.equal(caseTransition(raw, approval, 2), raw);
  const review = caseTransition(raw, { type: "review" }, 2);
  assert.equal(review.stage, "review");
  for (const event of [
    { ...approval, reviewer: " " },
    { ...approval, organisation: "" },
    { type: "offline-before-send" },
    { type: "timer" },
    { type: "index" },
  ])
    assert.equal(caseTransition(review, event, 3), review);
  assert.equal(review.submissions, 0);
  assert.equal(review.indexed, 0);
});

test("a confirmed pre-send outage schedules one automatic submission after restart", () => {
  const raw = caseTransition(caseFile(), extracted, 1);
  const review = caseTransition(raw, { type: "review" }, 2);
  const approved = caseTransition(review, approval, 3);
  const restored = restart(caseTransition(approved, { type: "offline-before-send" }, 4));
  assert.equal(restored.retryAt, 8);
  assert.equal(restored.submissions, 0);
  assert.equal(restored.approval.organisation, "North Vale Ltd");
  for (const event of [extracted, approval, { type: "timer" }, { type: "index" }]) {
    assert.equal(caseTransition(restored, event, 7), restored);
  }
  const enriched = caseTransition(restored, { type: "timer" }, 8);
  assert.equal(enriched.submissions, 1);
  assert.equal(enriched.supplierId, "NV-23");
  assert.equal(caseTransition(enriched, { type: "timer" }, 9), enriched);
  const indexed = restart(caseTransition(enriched, { type: "index" }, 9));
  assert.deepEqual([indexed.extractions, indexed.reviews, indexed.indexed], [1, 1, 1]);
  assert.equal(caseTransition(indexed, { type: "index" }, 10), indexed);
});

test("diagrams show only accepted transitions with the restored counters", () => {
  const stock = exampleSteps("stock");
  assert.deepEqual(
    stock.map((s) => s.node),
    [0, 1, 2, 3, 1, 4, 5],
  );
  assert.deepEqual(
    stock.map((s) => s.tick),
    [0, 1, 2, 7, 8, 9, 10],
  );
  assert.equal(stock.find((s) => s.restored).node, 3);
  assert.deepEqual(stock.at(-1).values, [3, 2, 1]);
  const ai = exampleSteps("enrichment");
  assert.deepEqual(
    ai.map((s) => s.node),
    [0, 1, 2, 3, 4, 5, 6, 7],
  );
  assert.deepEqual(
    ai.map((s) => s.tick),
    [0, 1, 2, 3, 4, 5, 8, 9],
  );
  assert.equal(ai.find((s) => s.restored).node, 5);
  assert.deepEqual(ai.at(-1).values, [1, 1, 1]);
});
