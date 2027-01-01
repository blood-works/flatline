import assert from "node:assert/strict";
import test from "node:test";
import { networkCount } from "../../../src/features/reliability/networkCounts.ts";

function pen() {
  const calls = [];
  return {
    calls,
    measurements: 0,
    textAlign: "center",
    measureText(text) {
      this.measurements++;
      return { width: text.length * 10 };
    },
    fillText(text, x, y) { calls.push({ text, x, y }); },
    save() {},
    beginPath() {},
    rect() {},
    clip() {},
    restore() { this.textAlign = "center"; },
  };
}

test("the network rolls only changing places and never measures during playback", () => {
  const c = pen();
  const reading = networkCount(c, 100, 50, 20, 180, 319, "≈ ", "/s", "315");
  const measured = c.measurements;
  reading.paint(0.16);
  for (const text of ["≈ ", "3", "1", "/s"]) {
    assert.equal(c.calls.find((n) => n.text === text)?.y, 50);
  }
  const old = c.calls.find((n) => n.text === "5");
  const next = c.calls.find((n) => n.text === "9");
  assert.equal(old.x, next.x);
  assert.ok(old.y < 50 && next.y > 50);
  assert.equal(next.y - old.y, 20);
  c.calls.length = 0;
  reading.paint(0.45);
  assert.deepEqual(c.calls, [{ text: "≈ 319/s", x: 100, y: 50 }]);
  assert.equal(c.measurements, measured);
});

test("lane width includes units, and changing unit or digit count preserves direction", () => {
  const c = pen();
  const full = networkCount(c, 100, 50, 20, 160, 999_999_999, "", "/s");
  assert.equal(full.digits, "999,999,999");
  const short = networkCount(c, 100, 50, 20, 110, 999_999_999, "", "/s");
  assert.equal(short.digits, "999.999M");
  const billion = networkCount(c, 100, 50, 20, 110, 1_000_000_000, "", "/s", short.digits);
  billion.paint(0.14);
  assert.ok(c.calls.find((n) => n.text === "1.000B").y > 50);
  const falling = networkCount(c, 100, 50, 20, 180, 999, "", " waiting", "1,000");
  falling.paint(0.14);
  assert.ok(c.calls.find((n) => n.text === "999").y < 50);
});

test("missing readings and invisible increments replace the label without rolling", () => {
  const c = pen();
  networkCount(c, 80, 25, 16, 90, undefined, "", "", "320").paint(0);
  networkCount(c, 80, 25, 16, 90, 218, "", "/s", "—").paint(0);
  networkCount(c, 80, 25, 16, 90, 10_003_890, "", "/s", "10.003M").paint(0);
  assert.deepEqual(c.calls.map((n) => n.text), ["—", "218/s", "10.003M/s"]);
});
