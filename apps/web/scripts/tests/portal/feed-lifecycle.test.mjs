import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { pollWhileVisible } from "../../../src/global/pollWhileVisible.ts";
import { readDeployment } from "../../../src/features/reliability/services/readings.ts";
import { subscribeFeed } from "../../../src/features/reliability/state/feed.ts";

const sample = (sampled_ms, started_ms = 100) => ({ sampled_ms, started_ms });
const empty = { status: "connecting", frames: [] };

// Advance only the poller's clock. Resolve fetch by hand even after an abort
// so the tests exercise late responses independently of browser behaviour.
function browser(t, hidden = false) {
  let now = 0;
  const requests = [];
  const timers = new Map();
  globalThis.document = Object.assign(new EventTarget(), { hidden });

  t.mock.method(performance, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (callback, delay) => {
    timers.set(callback, delay);
    return callback;
  });
  t.mock.method(globalThis, "clearTimeout", (callback) => timers.delete(callback));
  t.mock.method(globalThis, "fetch", (url, { signal }) => {
    const { resolve, promise } = Promise.withResolvers();
    requests.push({ url, signal, resolve });
    return promise;
  });

  return {
    requests,
    timers,
    hide(hidden) {
      document.hidden = hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    },
    async respond(body, { elapsed = 0, status = 200, request = requests.at(-1) } = {}) {
      now += elapsed;
      request.resolve(Response.json(body, { status }));
      await flush();
    },
    tick(delay) {
      assert.equal(timers.size, 1);
      const [[callback, scheduled]] = timers;
      assert.equal(scheduled, delay);
      timers.delete(callback);
      now += delay;
      void callback();
    },
  };
}

function feed(t, initial = empty) {
  const client = browser(t);
  const updates = [];
  const stop = subscribeFeed(initial, (snapshot) => updates.push(snapshot));
  t.after(() => {
    stop();
    delete globalThis.document;
  });
  return { ...client, updates, stop };
}

test("poll from request start, keep the accepted cursor and replace history on restart", async (t) => {
  const { requests, respond, tick, updates } = feed(t);
  assert.equal(requests[0].url, "/api/reliability");
  await respond({ frames: [sample(2000)] }, { elapsed: 180 });
  tick(820);
  assert.equal(requests.at(-1).url, "/api/reliability?since=2000");
  await respond({ frames: [sample(2000)] });
  assert.equal(updates.length, 1, "an unchanged sample must not rerender");
  tick(250);
  await respond({ frames: [sample(3000)] }, { elapsed: 1200 });
  assert.deepEqual(updates.at(-1).frames, [sample(2000), sample(3000)]);
  tick(100);
  assert.equal(requests.at(-1).url, "/api/reliability?since=3000");
  await respond({ frames: [sample(4000, 3500)] });
  assert.deepEqual(updates.at(-1).frames, [sample(4000, 3500)]);
});

test("repeated samples turn stale after five seconds and a fresh sample restores live status", async (t) => {
  const { respond, tick, updates } = feed(t);
  const same = { frames: [sample(1000)] };
  await respond(same);
  for (const delay of [1000, 250, 1000, 1000, 1000]) {
    tick(delay);
    await respond(same);
  }
  assert.equal(updates.length, 1);
  tick(1000);
  await respond(same);
  tick(500);
  await respond(same);
  tick(1500);
  await respond({ frames: [sample(8000)] });
  assert.deepEqual(updates.map((s) => s.status), ["live", "connecting", "offline", "live"]);
  assert.deepEqual(updates.at(-1).frames, [sample(1000), sample(8000)]);
});

test("reject older responses, back off on errors and reset retry delay after recovery", async (t) => {
  const initial = { status: "live", frames: [sample(2000)] };
  const { requests, respond, tick, updates } = feed(t, initial);
  await respond({ frames: [sample(1000)] });
  tick(500);
  await respond({}, { status: 503 });
  tick(1500);
  await respond({ frames: [] });
  tick(5000);
  assert.ok(requests.every(({ url }) => url === "/api/reliability?since=2000"));
  assert.deepEqual(updates.map((s) => s.status), ["connecting", "offline"]);
  assert.equal(updates.at(-1).frames, initial.frames);
  await respond({ frames: [sample(3000)] });
  assert.equal(updates.at(-1).status, "live");
  tick(1000);
  await respond({}, { status: 500 });
  tick(500);
  assert.equal(requests.at(-1).url, "/api/reliability?since=3000");
});

test("suspension and unmount cancel pending work and ignore late replies", async (t) => {
  const { requests, timers, respond, tick, updates, hide, stop } = feed(t);
  const abandoned = requests[0];
  hide(true);
  assert.ok(abandoned.signal.aborted);
  hide(false);
  await respond({ frames: [sample(2000)] });
  await respond({ frames: [sample(3000)] }, { request: abandoned });
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].frames, [sample(2000)]);
  hide(true);
  assert.equal(timers.size, 0);
  hide(false);
  await respond({ frames: [sample(4000)] });
  tick(1000);
  stop();
  assert.ok(requests.at(-1).signal.aborted);
  await respond({}, { status: 503 });
  hide(true);
  hide(false);
  assert.equal(requests.length, 4);
  assert.equal(timers.size, 0);
  assert.equal(updates.at(-1).status, "live");
});

test("an initially hidden tab waits and a disabled deployment feed stays stopped", async (t) => {
  const { requests, timers, hide, respond } = browser(t, true);
  const received = [];
  const stop = pollWhileVisible({
    load: readDeployment,
    publish(data) {
      received.push(data);
      return data === null ? null : 5000;
    },
    failed: () => 5000,
  });
  t.after(() => {
    stop();
    delete globalThis.document;
  });
  assert.equal(requests.length, 0);
  hide(false);
  assert.equal(requests[0].url, "/api/deployment");
  await respond(null);
  assert.deepEqual(received, [null]);
  hide(true);
  hide(false);
  assert.equal(requests.length, 1);
  assert.equal(timers.size, 0);
});
