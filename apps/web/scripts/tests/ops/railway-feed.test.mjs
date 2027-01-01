import assert from "node:assert/strict";
import test from "node:test";
import { fetchFeed, readFeed } from "../../../src/server/railway/feed.server.ts";

test("feed limits count bytes and accept a UTF-8 character split between chunks", async () => {
  const value = { message: "£" };
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const response = () => new Response(new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }));
  assert.deepEqual(await readFeed(response(), bytes.length), value);
  await assert.rejects(readFeed(response(), bytes.length - 1));
  await assert.rejects(readFeed(new Response(Uint8Array.of(123, 34, 255, 34, 58, 48, 125)), 7));
});

test("an oversized chunk cancels an unfinished upstream despite a short advertised length", async () => {
  let cancelled = false;
  const response = new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(33)); },
    cancel() { cancelled = true; },
  }), { headers: { "content-length": "1" } });
  await assert.rejects(readFeed(response, 32, true));
  assert.equal(cancelled, true);
});

test("feed requests abort when the viewer disconnects", async (t) => {
  const viewer = new AbortController();
  const request = new Request("https://portal.invalid", { signal: viewer.signal });
  t.mock.method(globalThis, "fetch", (_, { signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  const pending = fetchFeed(request, new URL("https://feed.invalid"), 1_500);
  viewer.abort();
  await assert.rejects(pending, { name: "AbortError" });
});
