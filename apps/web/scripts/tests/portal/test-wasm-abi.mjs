import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmPath = path.resolve(__dirname, "../../../public/flatline_sim.wasm");

const REQUIRED_EXPORTS = [
  "memory",
  "blood_alloc",
  "blood_free",
  "sim_abi_version",
  "sim_create",
  "sim_create_custom",
  "sim_destroy",
  "sim_step",
  "sim_action",
  "sim_inspect",
  "sim_statecharts",
  "sim_last_error",
  "sim_free_buf",
];

const INITIAL_BANK_TOTAL = 800000;
const INITIAL_TOTAL_STOCK = 240;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function quantile(sorted, q) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * q));
  return sorted[idx];
}

function hasEventVariant(events, name) {
  return events.some((ev) => {
    if (ev === name) return true;
    if (ev && typeof ev === "object") {
      if (Object.prototype.hasOwnProperty.call(ev, name)) return true;
      if (ev.kind === name || ev.type === name || ev.tag === name) return true;
    }
    return false;
  });
}

async function main() {
  assert.ok(fs.existsSync(wasmPath), `WASM binary missing at ${wasmPath}`);
  const bytes = fs.readFileSync(wasmPath);
  const { instance, module } = await WebAssembly.instantiate(bytes, {});

  const imports = WebAssembly.Module.imports(module);
  assert.equal(
    imports.length,
    0,
    `Expected freestanding wasm32 module with 0 imports, got: ${JSON.stringify(imports)}`,
  );

  const e = instance.exports;
  if (typeof e.__wasm_call_ctors === "function") {
    e.__wasm_call_ctors();
  }

  for (const name of REQUIRED_EXPORTS) {
    assert.ok(name in e, `Missing required WASM export: ${name}`);
  }

  assert.equal(e.sim_abi_version() >>> 0, 1, "sim_abi_version() must return 1");

  let viewRefreshCount = 0;
  let lastBufferRef = e.memory.buffer;

  function freshU8() {
    const buf = e.memory.buffer;
    if (buf !== lastBufferRef) {
      viewRefreshCount += 1;
      lastBufferRef = buf;
    }
    return new Uint8Array(buf);
  }

  function writeUtf8(str) {
    const encoded = encoder.encode(str);
    if (encoded.length === 0) return [0, 0];
    const ptr = e.blood_alloc(encoded.length, 16) >>> 0;
    assert.notEqual(ptr, 0, "blood_alloc returned 0");
    freshU8().set(encoded, ptr);
    return [ptr, encoded.length];
  }

  function freeInput(ptr, len) {
    if (ptr !== 0) e.blood_free(ptr, len);
  }

  function readAndFree(packed) {
    const u = BigInt.asUintN(64, packed);
    if (u === 0n) return "";
    const ptr = Number((u >> 32n) & 0xffffffffn) >>> 0;
    const len = Number(u & 0xffffffffn) >>> 0;
    assert.notEqual(ptr, 0, "non-zero packed buffer had null ptr");
    const u8 = freshU8();
    assert.ok(
      ptr + len <= u8.byteLength,
      `packed buffer out of bounds: ptr=${ptr} len=${len} byteLength=${u8.byteLength}`,
    );
    const copy = u8.slice(ptr, ptr + len);
    e.sim_free_buf(ptr, len);
    return decoder.decode(copy);
  }

  function lastError() {
    return readAndFree(e.sim_last_error());
  }

  function assertConserved(frame, label) {
    assert.equal(frame.schema_version, 1, `${label}: schema_version`);
    assert.equal(frame.source, "wasm", `${label}: source`);
    assert.deepEqual(frame.snapshot.violations, [], `${label}: violations`);
    assert.equal(frame.snapshot.double_executions, 0, `${label}: double_executions`);
    assert.equal(frame.snapshot.bank_total, INITIAL_BANK_TOTAL, `${label}: bank_total`);
    const totalStock =
      frame.snapshot.stock_available +
      frame.snapshot.stock_reserved +
      frame.snapshot.stock_shipped;
    assert.equal(totalStock, INITIAL_TOTAL_STOCK, `${label}: total_stock`);
  }

  // 1. Statecharts
  const chartsRaw = readAndFree(e.sim_statecharts());
  assert.ok(chartsRaw.length > 0, "sim_statecharts() returned empty");
  const charts = JSON.parse(chartsRaw);
  assert.equal(charts.length, 4, "expected 4 statecharts");
  for (const ch of charts) {
    assert.ok(
      typeof ch.mermaid === "string" && ch.mermaid.includes("stateDiagram-v2"),
      `statechart ${ch.name} missing stateDiagram-v2`,
    );
  }

  // 2. All 5 scenarios for 40 ticks each + tick latency measurement
  const tickTimesMs = [];
  const startMemBytes = e.memory.buffer.byteLength;
  for (let scenarioId = 0; scenarioId < 5; scenarioId += 1) {
    const h = BigInt.asUintN(64, e.sim_create(scenarioId, 100 + scenarioId, 0));
    assert.notEqual(h, 0n, `sim_create(${scenarioId}) failed: ${lastError()}`);
    for (let t = 1; t <= 40; t += 1) {
      const t0 = performance.now();
      const packed = BigInt.asUintN(64, e.sim_step(h, 1));
      const dt = performance.now() - t0;
      tickTimesMs.push(dt);
      assert.notEqual(packed, 0n, `sim_step scenario=${scenarioId} tick=${t} failed: ${lastError()}`);
      const frame = JSON.parse(readAndFree(packed));
      assert.equal(frame.snapshot.tick, t, `scenario=${scenarioId} tick mismatch`);
      assertConserved(frame, `scenario=${scenarioId} tick=${t}`);
    }
    e.sim_destroy(h);
  }

  tickTimesMs.sort((a, b) => a - b);
  const medianMs = quantile(tickTimesMs, 0.5);
  const p95Ms = quantile(tickTimesMs, 0.95);
  const maxMs = tickTimesMs[tickTimesMs.length - 1];
  assert.ok(
    medianMs < 5,
    `median sim_step latency too high: ${medianMs.toFixed(3)} ms (limit < 5 ms)`,
  );

  // 3. Exercise all 5 sim_action kinds + sim_inspect on Sandbox
  const sb = BigInt.asUintN(64, e.sim_create(4, 777, 0));
  assert.notEqual(sb, 0n, `sim_create(Sandbox) failed: ${lastError()}`);

  const spawnPacked = BigInt.asUintN(64, e.sim_action(sb, 4, 0, 0, 0));
  assert.notEqual(spawnPacked, 0n, `spawn_mission failed: ${lastError()}`);
  const spawnFrame = JSON.parse(readAndFree(spawnPacked));
  assertConserved(spawnFrame, "spawn_mission");
  assert.ok(spawnFrame.missions.length >= 1, "expected spawned mission");
  const wfId = spawnFrame.missions[0].workflow_id;

  let activePodIdx = -1;
  for (let i = 0; i < 10; i += 1) {
    const p = BigInt.asUintN(64, e.sim_step(sb, 1));
    assert.notEqual(p, 0n, `sandbox step failed: ${lastError()}`);
    const frame = JSON.parse(readAndFree(p));
    assertConserved(frame, `sandbox step ${i + 1}`);
    const active = frame.pods.find((pod) => pod.active);
    if (active) {
      activePodIdx = active.pod_idx;
      break;
    }
  }
  assert.ok(activePodIdx >= 0, "expected an active Relay Pod within 10 ticks");

  const crashPacked = BigInt.asUintN(64, e.sim_action(sb, 0, activePodIdx, 0, 0));
  assert.notEqual(crashPacked, 0n, `crash_pod failed: ${lastError()}`);
  const crashFrame = JSON.parse(readAndFree(crashPacked));
  assertConserved(crashFrame, "crash_pod");
  assert.ok(hasEventVariant(crashFrame.events, "PodCrashed"), "missing PodCrashed event");
  assert.ok(
    hasEventVariant(crashFrame.events, "UnknownShieldRaised"),
    "missing UnknownShieldRaised event",
  );

  const dupPacked = BigInt.asUintN(64, e.sim_action(sb, 2, 0, 0, 0));
  assert.notEqual(dupPacked, 0n, `dup_webhook failed: ${lastError()}`);
  const dupFrame = JSON.parse(readAndFree(dupPacked));
  assertConserved(dupFrame, "dup_webhook");
  assert.ok(
    hasEventVariant(dupFrame.events, "WebhookDelivered"),
    "missing WebhookDelivered event",
  );

  const [qPtr, qLen] = writeUtf8("sim.payments");
  const pausePacked = BigInt.asUintN(64, e.sim_action(sb, 3, 0, qPtr, qLen));
  assert.notEqual(pausePacked, 0n, `toggle_queue pause failed: ${lastError()}`);
  const pauseFrame = JSON.parse(readAndFree(pausePacked));
  assertConserved(pauseFrame, "toggle_queue pause");
  assert.ok(pauseFrame.paused_queues.includes("sim.payments"), "sim.payments should be paused");

  const resumePacked = BigInt.asUintN(64, e.sim_action(sb, 3, 0, qPtr, qLen));
  freeInput(qPtr, qLen);
  assert.notEqual(resumePacked, 0n, `toggle_queue resume failed: ${lastError()}`);
  const resumeFrame = JSON.parse(readAndFree(resumePacked));
  assertConserved(resumeFrame, "toggle_queue resume");
  assert.ok(!resumeFrame.paused_queues.includes("sim.payments"), "sim.payments should be resumed");

  // Unknown queue must fail gracefully and keep session usable.
  const [badQPtr, badQLen] = writeUtf8("nonexistent.queue");
  const badQPacked = BigInt.asUintN(64, e.sim_action(sb, 3, 0, badQPtr, badQLen));
  freeInput(badQPtr, badQLen);
  assert.equal(badQPacked, 0n, "invalid queue should return 0n");
  assert.ok(lastError().length > 0, "invalid queue should populate sim_last_error()");

  const cutPacked = BigInt.asUintN(64, e.sim_action(sb, 1, 0, 0, 0));
  assert.notEqual(cutPacked, 0n, `power_cut failed: ${lastError()}`);
  const cutFrame = JSON.parse(readAndFree(cutPacked));
  assertConserved(cutFrame, "power_cut");
  assert.ok(hasEventVariant(cutFrame.events, "VaultPowerCut"), "missing VaultPowerCut event");
  assert.ok(cutFrame.snapshot.disk_crashes_survived >= 1, "disk_crashes_survived should increment");

  const [idPtr, idLen] = writeUtf8(wfId);
  const inspectPacked = BigInt.asUintN(64, e.sim_inspect(sb, idPtr, idLen));
  freeInput(idPtr, idLen);
  assert.notEqual(inspectPacked, 0n, `sim_inspect failed: ${lastError()}`);
  const detail = JSON.parse(readAndFree(inspectPacked));
  assert.equal(detail.workflow_id, wfId);
  assert.ok(detail.audits.length > 0, "inspect audits should be non-empty");
  assert.equal(typeof detail.state_json, "string");

  // 3b. Repeated create/step/destroy & error loops must not grow linear memory
  // Capture baseline after warmup pass (before explicit memory.grow(2)).
  const warmupMemBytes = e.memory.buffer.byteLength;
  for (let cycle = 0; cycle < 40; cycle += 1) {
    const sc = cycle % 5;
    const h = BigInt.asUintN(64, e.sim_create(sc, 2000 + cycle, 0));
    assert.notEqual(h, 0n, `leak-check sim_create cycle=${cycle} failed: ${lastError()}`);
    for (let t = 1; t <= 10; t += 1) {
      const p = BigInt.asUintN(64, e.sim_step(h, 1));
      assert.notEqual(p, 0n, `leak-check sim_step cycle=${cycle} tick=${t} failed: ${lastError()}`);
      const frame = JSON.parse(readAndFree(p));
      assert.equal(frame.snapshot.tick, t);
    }
    e.sim_destroy(h);
  }
  const memAfterCycles = e.memory.buffer.byteLength;
  assert.equal(
    memAfterCycles,
    warmupMemBytes,
    `linear memory grew across 40 create/step/destroy cycles: ${warmupMemBytes} -> ${memAfterCycles} B`,
  );

  for (let iter = 0; iter < 200; iter += 1) {
    assert.equal(BigInt.asUintN(64, e.sim_step(0n, 1)), 0n);
    assert.ok(lastError().length > 0);
    assert.equal(BigInt.asUintN(64, e.sim_step(999999n, 1)), 0n);
    assert.ok(lastError().length > 0);
    const [badPtr, badLen] = writeUtf8("{bad");
    assert.equal(BigInt.asUintN(64, e.sim_create_custom(badPtr, badLen)), 0n);
    freeInput(badPtr, badLen);
    assert.ok(lastError().length > 0);
    const tmp = BigInt.asUintN(64, e.sim_create(4, 3000 + iter, 0));
    assert.notEqual(tmp, 0n);
    e.sim_destroy(tmp);
    e.sim_destroy(tmp);
    assert.equal(BigInt.asUintN(64, e.sim_step(tmp, 1)), 0n);
    assert.ok(lastError().length > 0);
  }
  const memAfterErrors = e.memory.buffer.byteLength;
  assert.equal(
    memAfterErrors,
    warmupMemBytes,
    `linear memory grew across 200 error/double-destroy iterations: ${warmupMemBytes} -> ${memAfterErrors} B`,
  );

  // Explicitly force memory growth and confirm fresh Uint8Array view keeps working.
  e.memory.grow(2);
  const afterGrowPacked = BigInt.asUintN(64, e.sim_step(sb, 1));
  assert.notEqual(afterGrowPacked, 0n, `sim_step after memory.grow failed: ${lastError()}`);
  const afterGrowFrame = JSON.parse(readAndFree(afterGrowPacked));
  assertConserved(afterGrowFrame, "after memory.grow");
  assert.ok(viewRefreshCount >= 1, "expected at least one memory.buffer view refresh");
  assert.equal(
    e.memory.buffer.byteLength,
    warmupMemBytes + 2 * 65536,
    "unexpected linear memory size after explicit memory.grow(2)",
  );

  // 4. Review Focus #2: invalid handles, bad custom JSON, double destroy, zero traps
  assert.equal(BigInt.asUintN(64, e.sim_step(0n, 1)), 0n, "sim_step(0n, 1) must return 0n");
  assert.ok(lastError().length > 0, "sim_step(0n, 1) must set sim_last_error()");

  assert.equal(BigInt.asUintN(64, e.sim_step(999999n, 1)), 0n, "sim_step(999999n, 1) must return 0n");
  assert.ok(lastError().length > 0, "sim_step(999999n, 1) must set sim_last_error()");

  assert.equal(BigInt.asUintN(64, e.sim_create(99, 1, 0)), 0n, "invalid scenario must return 0n");
  assert.ok(lastError().length > 0, "invalid scenario must set sim_last_error()");

  assert.equal(BigInt.asUintN(64, e.sim_action(sb, 99, 0, 0, 0)), 0n, "invalid action must return 0n");
  assert.ok(lastError().length > 0, "invalid action must set sim_last_error()");

  const [badJsonPtr, badJsonLen] = writeUtf8("{bad");
  const badCustom = BigInt.asUintN(64, e.sim_create_custom(badJsonPtr, badJsonLen));
  freeInput(badJsonPtr, badJsonLen);
  assert.equal(badCustom, 0n, "invalid JSON sim_create_custom must return 0n");
  assert.ok(lastError().length > 0, "invalid JSON sim_create_custom must set sim_last_error()");

  assert.equal(BigInt.asUintN(64, e.sim_create_custom(0, 0)), 0n, "empty sim_create_custom must return 0n");
  assert.ok(lastError().length > 0, "empty sim_create_custom must set sim_last_error()");

  // Custom valid Config round-trip
  const customCfg = JSON.stringify({
    seed: 9001,
    profile: "Steady",
    backend: "Memory",
    total_ticks: 10000,
    target_workflows: 12,
    fault_config: {
      crash_pct: 0,
      crash_after_effect_pct: 0,
      transient_fail_pct: 0,
      permanent_fail_pct: 0,
      duplicate_submit_pct: 0,
      duplicate_webhook_pct: 0,
      queue_pause_pct: 0,
      store_fault_pct: 0,
      disk_crash_interval: 0,
    },
    rate_limit_per_sec: 0,
    worker_concurrency: 1,
    tick_advance_ns: 1000000000,
    clearing_sla_ns: 20000000000,
    review_sla_ns: 20000000000,
    enable_visual_events: true,
  });
  const [cfgPtr, cfgLen] = writeUtf8(customCfg);
  const customHandle = BigInt.asUintN(64, e.sim_create_custom(cfgPtr, cfgLen));
  freeInput(cfgPtr, cfgLen);
  assert.notEqual(customHandle, 0n, `valid sim_create_custom failed: ${lastError()}`);
  const customStep = BigInt.asUintN(64, e.sim_step(customHandle, 2));
  assert.notEqual(customStep, 0n, `custom sim_step failed: ${lastError()}`);
  const customFrame = JSON.parse(readAndFree(customStep));
  assert.equal(customFrame.snapshot.seed, 9001);
  assertConserved(customFrame, "custom config");
  e.sim_destroy(customHandle);

  // Double destroy + use-after-destroy
  e.sim_destroy(sb);
  e.sim_destroy(sb);
  assert.equal(BigInt.asUintN(64, e.sim_step(sb, 1)), 0n, "post-destroy sim_step must return 0n");
  assert.ok(lastError().length > 0, "post-destroy sim_step must set sim_last_error()");

  const endMemBytes = e.memory.buffer.byteLength;
  console.log(
    `PASS flatline_sim.wasm ABI: exports=${REQUIRED_EXPORTS.length}, ticks=${tickTimesMs.length}, ` +
      `median=${medianMs.toFixed(3)}ms, p95=${p95Ms.toFixed(3)}ms, max=${maxMs.toFixed(3)}ms, ` +
      `mem=${startMemBytes}->${warmupMemBytes}B (cycles40=${memAfterCycles}B, errors200=${memAfterErrors}B)->${endMemBytes}B ` +
      `(viewRefreshes=${viewRefreshCount}), traps=0`,
  );
}

main().catch((err) => {
  console.error("FAIL flatline_sim.wasm ABI:", err);
  process.exit(1);
});
