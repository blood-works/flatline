import type { DocPage } from "../model.ts";
import { shell } from "../model.ts";
import { packageIndex } from "../handbook.ts";

export const actionCodes = "0 crash a worker, 1 cut power, 2 duplicate a webhook, 3 toggle a queue, 4 start a workflow";

export const apiReference: DocPage = {
  slug: "api-reference",
  title: "Native, WASM and HTTP APIs",
  shortTitle: "API reference",
  summary:
    "Choose the interface for your task. Use Blood to change a workflow, WebAssembly to simulate failures locally or the HTTP proxy to inspect a connected simulation hub.",
  sections: [
    packageIndex,
    {
      id: "native",
      heading: "Look up a native operation",
      paragraphs: [
        "The Blood library runs inside your application. Read the exact signatures, required services and failure types from the locked workspace. The [durable workflow examples](/docs/durable-workflows) show calls in context.",
      ],
      table: { caption: "Common operations in packages/workflow/engine.blood", columns: ["Task", "Function", "Check"],
        rows: [
          ["Create", "init_workflow_deduped", "Created or Deduplicated with the existing ID"],
          ["Read", "load_state", "Revision and decoded state for the requested schema"],
          ["Transition", "apply_event", "Decision, revision and scheduled_keys"],
          ["Claim", "claim_next_activity", "Optional linear ticket for a due activity"],
          ["Renew", "heartbeat_activity", "Current owner, attempt and new expiry"],
          ["Settle", "complete_activity, fail_activity, dead_letter_activity, mark_unknown_outcome", "Consume the ticket on every path"],
          ["Recover", "recover_expired_intents", "Expired InFlight work becomes UnknownOutcome"],
          ["Reconcile", "reconcile_intent", "Verified external evidence for this key and attempt"],
          ["Replay", "replay_dead_letter", "DeadLetter only, with the reviewed attempt, actor and evidence reference"],
          ["Coordinate", "send_signal, schedule_timer, complete_child_workflow", "Signal identity, timer deadline or child outcome"],
        ] },
      code: shell("Inspect the recovery boundary", `blood --frozen --json show --sig flatline.workflow.recover_expired_intents
blood --frozen --json show --sig flatline.workflow.reconcile_intent
blood --frozen --json show --sig flatline.workflow.replay_dead_letter`),
    },
    {
      id: "session",
      heading: "Step a private simulation",
      paragraphs: [
        "An agent with Bun 1.5+ can exercise the [local WASM build](/docs/quickstart#build-wasm) without a server. The expected first frame has a cursor and no background missions.",
      ],
      diagram: { caption: "Session and buffer ownership", paths: [["Create handle", "Step and copy", "Destroy session", "Dispose bridge"]] },
      code: shell("Run one tick without a server", `bun - <<'JS'
import { readFile } from "node:fs/promises"
import { loadWasmBridge } from "./apps/web/src/engine/wasmBridge.ts"
const bridge = await loadWasmBridge({
  loadBytes: () => readFile("apps/web/public/flatline_sim.wasm")
})
let handle = 0n
try {
  handle = bridge.createSession("Sandbox", 1)
  const frame = bridge.step(handle, 1)
  console.log(frame.scenario, frame.cursor_seq, frame.missions.length)
} finally {
  bridge.destroySession(handle)
  bridge.dispose()
}
JS`),
    },
    {
      id: "wasm-abi",
      heading: "Freestanding WASM ABI (flatline_sim.wasm)",
      paragraphs: [
        "ABI version 1 has zero host imports. Session handles are opaque u64 values. Read sim_last_error immediately on failure. All variable-length UTF-8 outputs return a packed u64 ((ptr << 32) | len) that callers must copy and free via sim_free_buf(ptr, len). Always recreate Uint8Array views after any call in case memory.grow() ran.",
      ],
      table: {
        caption: "Exported functions in packages/sim-wasm/lib.blood",
        columns: ["Export", "Signature", "Behavior"],
        rows: [
          ["memory", "WebAssembly.Memory", "Recreate views after calls that can grow memory"],
          ["blood_alloc", "(size, align) -> ptr", "Allocate input bytes, alignment 16 in the bridge"],
          ["blood_free", "(ptr, size) -> void", "Release caller-allocated input after the call"],
          ["sim_abi_version", "() -> u32", "Returns binary ABI version (1)"],
          ["sim_create", "(scenario_id, seed_lo, seed_hi) -> u64", "Creates session handle; returns 0 on error"],
          ["sim_create_custom", "(cfg_ptr, cfg_len) -> u64", "Creates session from UTF-8 JSON Config"],
          ["sim_destroy", "(handle) -> void", "Closes linear DispatchTickets safely; idempotent on 0/stale"],
          ["sim_step", "(handle, ticks) -> u64", "Steps virtual clock and returns packed FramePacket JSON"],
          ["sim_action", "(handle, action_kind, arg0, str_ptr, str_len) -> u64", actionCodes],
          ["sim_inspect", "(handle, id_ptr, id_len) -> u64", "Returns packed WorkflowInspectDetail JSON"],
          ["sim_statecharts", "() -> u64", "Returns packed array of 4 Mermaid statechart entries"],
          ["sim_last_error", "() -> u64", "Returns packed UTF-8 error message from last failure"],
          ["sim_free_buf", "(ptr, len) -> void", "Frees an output buffer allocated by a sim_* export"],
        ],
      },
    },
    {
      id: "http-proxy",
      heading: "Read the live cluster through the proxy",
      code: shell("Read a frame and inspect parked work", `base=http://127.0.0.1:3000/api/live
curl -fsS "$base/health"
curl -fsS "$base/live/frame?since_seq=0"
curl -fsS "$base/admin/v1/intents/unknown-outcomes"`),
      paragraphs: [
        "Use the [local cluster](/docs/quickstart#live-cluster). Vessel removes the /api/live prefix. The second live in /api/live/live/frame belongs to the hub. A healthy portal can still return 503 for an unavailable hub.",
      ],
      table: {
        caption: "Allowlisted upstream routes",
        columns: ["Method", "Proxy Path", "Upstream Target"],
        rows: [
          ["GET", "/api/live/health", "GET /health"],
          ["GET", "/api/live/metrics", "GET /metrics (Prometheus 0.0.4)"],
          ["GET", "/api/live/live/stats", "GET /live/stats (LiveClusterStats)"],
          ["GET", "/api/live/live/frame?since_seq=N", "GET /live/frame (200 ms cached delta)"],
          ["POST", "/api/live/live/events", "POST /live/events (submit payment/order/doc/batch)"],
          ["POST", "/api/live/live/chaos", "POST /live/chaos (crash_worker, comms_jam, dup_flood, queue_outage)"],
          ["GET", "/api/live/admin/v1/workflows", "GET /admin/v1/workflows"],
          ["GET", "/api/live/admin/v1/workflows/:id", "GET /admin/v1/workflows/:id"],
          ["GET", "/api/live/admin/v1/workflows/:id/audit", "GET /admin/v1/workflows/:id/audit"],
          ["GET", "/api/live/admin/v1/workflows/:id/statechart", "GET /admin/v1/workflows/:id/statechart"],
          ["GET", "/api/live/admin/v1/statecharts/:type", "GET /admin/v1/statecharts/:type"],
          ["GET", "/api/live/admin/v1/barriers/:id", "GET /admin/v1/barriers/:id"],
          ["GET", "/api/live/admin/v1/queues/:queue", "GET /admin/v1/queues/:queue"],
          ["GET", "/api/live/admin/v1/intents/unknown-outcomes", "GET /admin/v1/intents/unknown-outcomes"],
          ["GET", "/api/live/admin/v1/intents/dead-letters", "GET /admin/v1/intents/dead-letters"],
          ["GET", "/api/live/admin/v1/statecharts", "GET /admin/v1/statecharts"],
          ["POST", "/api/live/admin/v1/intents/reconcile", "POST /admin/v1/intents/reconcile"],
          ["POST", "/api/live/admin/v1/intents/replay-bulk", "POST /admin/v1/intents/replay-bulk"],
          ["POST", "/api/live/admin/v1/intents/replay", "POST /admin/v1/intents/replay"],
          ["POST", "/api/live/admin/v1/queues/:queue/pause", "POST /admin/v1/queues/:queue/pause (auto-resumes after 15s)"],
          ["POST", "/api/live/admin/v1/queues/:queue/resume", "POST /admin/v1/queues/:queue/resume"],
        ],
      },
      callout: {
        tone: "warn",
        title: "Restricted endpoints",
        body: "The proxy excludes POST /live/callbacks. Only send writes to a disposable cluster you control. The proxy rejects unsafe segments (400), unlisted targets (403), oversized bodies (413 above 64 KiB) and excess writes (429 above 20 per minute per IP). A queue pause schedules a best-effort resume after 15 seconds. Verify queue state after any interruption.",
      },
    },
  ],
};
