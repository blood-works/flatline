import type { DocPage } from "./model.ts";
import { shell, test } from "./model.ts";
import * as source from "./excerpts.ts";

export const operations: DocPage = {
  slug: "operations",
  shortTitle: "Uptime and recovery",
  title: "Keep work moving during a failure",
  summary: "When a payment worker disappears, keep unrelated work running and isolate the affected charge. Measure how long users wait, how much work accumulates and whether the recovered records agree.",
  diagram: { caption: "Two paths after a worker disappears", paths: [
    ["Expired InFlight", "UnknownOutcome", "Check provider"],
    ["Other ready work", "Available worker", "Record completion"],
  ] },
  sections: [
    {
      id: "triage", heading: "Find the affected work",
      paragraphs: [
        "Start with read-only checks on the [local demo](/docs/payment-recovery#demo). Compare workflow progress with the health response. A listener can respond while a queue is stalled. Separate an ambiguous external effect from a known failure that exhausted its retries.",
      ],
      code: shell("Inspect the local worker and queues", `base=http://127.0.0.1:8080
curl -fsS "$base/health"
curl -fsS "$base/metrics"
curl -fsS "$base/admin/v1/queues/payments"
curl -fsS "$base/admin/v1/intents/unknown-outcomes?queue=payments"
curl -fsS "$base/admin/v1/intents/dead-letters?queue=payments"`),
      table: {
        caption: "Decisions for the incident owner",
        columns: ["Observation", "Check next", "Action"],
        rows: [
          ["Queue stops draining", "Paused flag, eligible workers, storage errors, downstream capacity", "Isolate the affected dependency. Check other queues still complete."],
          ["UnknownOutcome", "Original request key, attempt, provider receipt, possible late worker", "Hold that effect until an authorised reconciliation. Never use dead-letter replay."],
          ["DeadLetter", "Known failure, last attempt and corrected cause", "Review one record for safe replay before considering a batch."],
          ["Revision conflict", "Latest snapshot and signal acknowledgement", "Reload before deciding whether the event still applies."],
        ],
      },
      callout: { tone: "warn", title: "Protect incident data.", body: "Redact payloads, secrets and customer references before sharing a report. Preserve the original audit trail in the controlled system." },
    },
    {
      id: "limits", heading: "Bound concurrency and retries",
      paragraphs: [
        "The demo separates inventory, payment and shipping queues. Its payments worker can process two requests at a time. It renews a ten-second lease every three seconds. These are example settings. Size the limits against the downstream service and measure backlog growth under load.",
        "The policy uses equal jitter and up to three retries for retryable failures. For a wedged handler, configure `max_execution_ns` and respond to cancellation. A lost lease does not undo a remote call. An uncertain result never enters this retry schedule.",
      ],
      examples: [source.policy, source.queue,
        test("Simulate lease loss", "runner/runner_tests.blood", "lease loss during execution"),
        test("Exercise the execution limit", "runner/runner_tests.blood", "max_execution_ns stops"),
      ],
    },
    {
      id: "restart", heading: "Rehearse shutdown and restart",
      paragraphs: [
        "Run the tests independently. A planned shutdown stops new claims and lets existing work finish. The second test reopens a temporary SQLite file. The third simulates a lost receipt write. A clean reopen alone cannot tell you what happened during an abrupt failure.",
      ],
      examples: [
        test("Drain the active handler", "runner/runner_tests.blood", "drains mid-flight activity"),
        test("Reopen a file-backed store", "stores/sqlite/sqlite_tests.blood", "survives close and reopen"),
        source.fault, test("Check the failed write", "workflow/workflow_tests.blood", "receipt write fault"),
      ],
      callout: { tone: "info", title: "Acceptance criteria", body: "The drain leaves the next intent unclaimed. The reopened store retains the workflow, signals and progress. After receipt loss the intent remains InFlight until expiry and recovery mark it UnknownOutcome. [Run simulated power cuts separately](/docs/workflows#oracles)." },
    },
    {
      id: "partition", heading: "When the network drops a reply",
      paragraphs: [
        "A timeout can mean the request never arrived or the remote system committed and lost its response. Preserve the original key, stop dispatch for that effect and check the receiver’s durable record. If the lookup itself fails, keep the case open and assign an owner.",
        "The order simulator models a bank commit followed by a lost reply. Both ledgers round-trip through JSON. The receiver recognises the same packet and its balance stays unchanged. This tests the simulator’s receipt protocol. A Flatline activity in UnknownOutcome still requires [explicit reconciliation](/docs/payment-recovery#unknown).",
      ],
      diagram: { caption: "Recover a missing acknowledgement", paths: [
        ["Receipt matches", "Verify amount and key", "Reconcile once"],
        ["Receipt unavailable", "Keep effect parked", "Review again"],
      ] },
      examples: [source.lostResponse, test("Restart both simulated endpoints", "sim/rail_delivery_tests.blood", "rail bank commit")],
    },
    {
      id: "rollout", heading: "Plan a rolling update",
      paragraphs: [
        "Rehearse with a copy of each supported snapshot version. The example reads version 1 into version 2 and preserves the queued step. A future version must fail explicitly. Decoding an older record does not make an older worker able to read new writes.",
        "Start a small group of compatible readers while writers still use the old format. Compare completions, oldest queue age and decode errors with the previous workers. Drain incompatible workers before enabling new writes. If errors rise, stop the rollout and isolate affected records. Roll back only to a build that can read every persisted version.",
      ],
      examples: [source.upcast, test("Exercise upgrades and rejected versions", "workflow/workflow_tests.blood", "decode_snapshot_with_upcast")],
    },
    {
      id: "availability", heading: "Measure service availability separately",
      paragraphs: [
        "Define a successful user operation and its deadline before the drill. For example, count unique accepted orders that finish within the agreed window. Measure failed submissions separately so an intake outage cannot disappear from the denominator.",
        "Use an external probe from the user’s network. Record the first failed probe, the first sustained recovery, the oldest unfinished order and when the backlog returns to baseline. Compare a restored copy with committed receipts to measure any data loss. Keep gaps visible.",
        "Set a recovery time objective (RTO) and a recovery point objective (RPO). Suppose the outage starts at 09:00, the last consistent restore point is 08:58, service recovers at 09:07 and the queue clears at 09:19. Compare seven minutes of downtime and a two-minute window of potential loss with your targets. Report the additional twelve minutes of backlog separately. Reconcile missing receipts before declaring the records complete.",
      ],
      diagram: { caption: "Record separate times during a drill", paths: [
        ["First failed probe", "Service responds", "Backlog clears"],
      ] },
      code: { language: "text", label: "Example incident handover", code: `Window (UTC) and affected operation:
Successful requests / eligible requests:
Late or rejected requests and missing samples:
Oldest unfinished order and time to drain:
Unresolved effects and evidence owner:
Last verified checkpoint and missing records:
Next decision, owner and review time:` },
    },
    {
      id: "evidence", heading: "Read the order simulation’s evidence",
      paragraphs: [
        "The [order simulation](/reliability) and [audit history](/reliability#history) use synthetic orders. The web service polls the ERP and auditor independently. With a locally configured [Vessel deployment](https://github.com/blood-works/flatline/blob/main/docs/vessel.md), compare successive samples.",
        "Check that `sampled_ms` advances, `reporting` reaches 11, `gaps` is zero and `lifetime.verified` rises as work completes. Inspect overdue evidence and mismatches. A missing feed, JSON null or a stale timestamp means coverage is uncertain. The regional auditor cannot establish external uptime.",
      ],
      code: shell("Read aggregate data from the local portal", `curl -fsS http://127.0.0.1:3000/api/reliability
echo
curl -fsS http://127.0.0.1:3000/api/history`),
      callout: { tone: "warn", title: "Check the recovery boundary.", body: "Restoring the auditor does not restore the order journals. Preserve each service’s evidence and verify complete cursor coverage before resuming a claim of continuous verification. See the [restore drill](https://github.com/blood-works/flatline/blob/main/docs/auditor-recovery-2026-12-31.md)." },
    },
  ],
};
