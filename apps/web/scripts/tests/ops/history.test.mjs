import { test } from "node:test";
import assert from "node:assert/strict";
import { GET } from "../../../app/api/history/route.ts";
import { auditWarnings, failedAuditChecks } from "../../../src/features/reliability/history.ts";

const now = Date.now();
const totals = {
  received: 300, completed: 299, recovered: 82, transitions: 1200,
  verified: 199, unverified: 100, mismatches: 0,
};
const release = {
  ...totals, commit: "a".repeat(40), flatline: "0.1.0", blood: "0.0.28",
  first_ms: now - 1000, last_ms: now,
};
const baseline = {
  ...release, commit: "baseline", first_ms: now - 2000, last_ms: now - 1000,
  blood: "", flatline: "", completed: 100, verified: 0,
};
const page = {
  sampled_ms: now, started_ms: now - 2000, audit_started_ms: now - 1000,
  reporting: 11, gaps: 0, pending: 1, overdue: 0,
  lifetime: totals, releases: [release, baseline], more: false,
};

test("a zero on the homepage needs current audit evidence from the same journal", () => {
  const sample = { started_ms: page.started_ms, sampled_ms: now };
  assert.equal(failedAuditChecks(page, sample), 0);
  assert.equal(failedAuditChecks(null, sample), undefined);
  assert.equal(failedAuditChecks(page, undefined), undefined);
  for (const patch of [
    { started_ms: now }, { sampled_ms: now - 15_001 }, { sampled_ms: now + 15_001 },
    { reporting: 10 }, { gaps: 1 }, { overdue: 1 }, { lifetime: { ...totals, verified: 0 } },
  ]) {
    assert.equal(failedAuditChecks({ ...page, ...patch }, sample), undefined);
  }
  const conflict = { ...page, gaps: 1, lifetime: { ...totals, mismatches: 2 } };
  assert.equal(failedAuditChecks(conflict, sample), 2);
  assert.equal(failedAuditChecks(conflict, { ...sample, started_ms: now }), undefined);
});

function setup(t, fetch) {
  const old = process.env.FLATLINE_AUDITOR_URL;
  t.after(() => {
    if (old === undefined) delete process.env.FLATLINE_AUDITOR_URL;
    else process.env.FLATLINE_AUDITOR_URL = old;
  });
  process.env.FLATLINE_AUDITOR_URL = "http://auditor.railway.internal:8080";
  return t.mock.method(globalThis, "fetch", fetch);
}

const get = (query = "") => GET(new Request("https://example.test/api/history" + query));

test("publishes aggregate fields only, even when counts conflict", async (t) => {
  const lifetime = { ...totals, completed: 301, mismatches: 1 };
  const upstream = setup(t, async () => Response.json({
    ...page, private: "hidden", lifetime: { ...lifetime, detail: "secret" },
    releases: [{ ...release, orders: ["private"] }, baseline],
  }));
  const res = await get("?before=" + now);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { ...page, lifetime });
  const [url, init] = upstream.mock.calls[0].arguments;
  assert.equal(url.href, "http://auditor.railway.internal:8080/history?before=" + now);
  assert.equal(init.redirect, "error");
});

test("invalid cursors, unset or non-private origins never reach the network", async (t) => {
  const upstream = setup(t, () => Response.json(page));
  for (const q of ["before=", "before=-1", "before=0", "before=1&before=2", "url=/", "before=1.5"]) {
    assert.equal((await get("?" + q)).status, 400);
  }
  delete process.env.FLATLINE_AUDITOR_URL;
  assert.equal(await (await get()).json(), null);
  for (const host of ["example.test", "localhost.evil", "a.railway.internal/extra", "user@localhost"]) {
    process.env.FLATLINE_AUDITOR_URL = "http://" + host;
    assert.equal((await get()).status, 503);
  }
  assert.equal(upstream.mock.callCount(), 0);
});

test("rejects broken or oversized audit pages without forwarding upstream errors", async (t) => {
  let response;
  setup(t, async () => response);
  process.env.FLATLINE_AUDITOR_URL = "http://127.0.0.1:8080";
  for (response of [
    new Response("internal", { status: 503 }), new Response("{"),
    Response.json({ ...page, extra: "x".repeat(32768) }),
    ...[
      { reporting: 12 }, { gaps: -1 }, { sampled_ms: now + 120_000 }, { started_ms: now },
      { lifetime: { ...totals, verified: 1.25 } }, { releases: [release, release] },
      { releases: [baseline, release] }, { releases: [], more: true },
      { releases: [{ ...release, blood: "<invalid>" }] },
      { releases: [{ ...release, commit: "../" }] },
    ].map((fields) => Response.json({ ...page, ...fields })),
  ]) {
    const res = await get();
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: "history_unavailable" });
  }
  response = Response.json(page);
  assert.equal((await get("?before=" + release.first_ms)).status, 503);
});

test("flags stale, incomplete, delayed and conflicting evidence independently of ERP totals", () => {
  assert.deepEqual(auditWarnings(page, false, now), []);
  assert.match(auditWarnings(page, true, now).join(" "), /unavailable/);
  const warnings = auditWarnings({
    ...page, reporting: 8, gaps: 1, overdue: 1, lifetime: { ...totals, mismatches: 2 },
  }, false, now + 15001).join(" ");
  for (const label of ["15 seconds", "8 of 11", "1 service", "over a minute", "conflicting"]) {
    assert.ok(warnings.includes(label));
  }
});
