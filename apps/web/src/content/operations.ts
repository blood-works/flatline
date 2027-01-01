import type { DocPage } from "./model.ts";
import { shell, test } from "./model.ts";
import * as source from "./excerpts.ts";

export const operations: DocPage = {
  slug: "operations",
  shortTitle: "Uptime and recovery",
  title: "Keep work moving during a failure",
  summary: "A shop can be online while nobody can check out. Your agent needs a deadline for the customer’s order, a rule for missing payments and a way to tell whether healthy orders are still moving.",
  diagram: { caption: "Two paths after a worker disappears", paths: [
    ["Expired InFlight", "UnknownOutcome", "Check provider"],
    ["Other ready work", "Available worker", "Record completion"],
  ] },
  sections: [
    {
      id: "triage", heading: "Find the affected work",
      paragraphs: [
        "In the [payment example](/docs/payment-recovery#demo), the agent compares actual progress with the health response. A listener can respond while a queue is stalled. Separate an ambiguous external effect from a known failure that exhausted its retries.",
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
        test("Simulate lease loss", "packages/runner/tests/heartbeat_lease_tests.blood", "lease loss during execution"),
        test("Exercise the execution limit", "packages/runner/tests/heartbeat_lease_tests.blood", "max_execution_ns stops"),
      ],
    },
    {
      id: "restart", heading: "Rehearse shutdown and restart",
      guarantee: {
        given: "Separate planned drain, SQLite close and reopen, and receipt-write failure fixtures.",
        required: "Drain the current handler, retain persisted progress on reopen and park the ambiguous activity after lease expiry and recovery.",
        forbidden: "A new claim during drain or automatic redispatch of the unresolved activity.",
        excludes: "Physical storage failure, failover time or measured service availability.",
      },
      paragraphs: [
        "A planned shutdown stops new claims and lets existing work finish. Your agent checks that separately from reopening a SQLite file and losing a receipt during a write. A clean reopen alone cannot tell you what happened during an abrupt failure.",
      ],
      examples: [
        test("Drain the active handler", "packages/runner/tests/drain_rate_tests.blood", "drains mid-flight activity"),
        test("Reopen a file-backed store", "packages/stores/sqlite/tests/core/reopen_tests.blood", "survives close and reopen"),
        source.fault, test("Check the failed write", "packages/workflow/tests/intent_recovery_tests.blood", "receipt write fault"),
      ],
      callout: { tone: "info", title: "Acceptance criteria", body: "The drain leaves the next intent unclaimed. The reopened store retains the workflow, signals and progress. After receipt loss the intent remains InFlight until expiry and recovery mark it UnknownOutcome. [Simulated power cuts](/docs/workflows#oracles) cover another failure mode." },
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
      examples: [source.lostResponse, test("Restart both simulated endpoints", "apps/sim/tests/rail/delivery_tests.blood", "rail bank commit")],
    },
    {
      id: "rollout", heading: "Plan a rolling update",
      paragraphs: [
        "Rehearse with a copy of each supported snapshot version. The example reads version 1 into version 2 and preserves the queued step. A future version must fail explicitly. Decoding an older record does not make an older worker able to read new writes.",
        "Start a small group of compatible readers while writers still use the old format. Compare completions, oldest queue age and decode errors with the previous workers. Drain incompatible workers before enabling new writes. If errors rise, stop the rollout and isolate affected records. Roll back only to a build that can read every persisted version.",
      ],
      examples: [source.upcast, test("Exercise upgrades and rejected versions", "packages/workflow/tests/upcast_codec_tests.blood", "decode_snapshot_with_upcast")],
    },
    {
      id: "availability", heading: "Measure service availability separately",
      paragraphs: [
        "The business sets a deadline for a successful order. The agent counts unique orders that finish on time, late completions and rejected submissions. Counting only accepted orders would hide an outage at checkout.",
        "An independent checkout probe can show when service returns. Queue age tells a different story. The agent compares restored records with committed receipts and flags any missing samples or orders.",
        "Imagine checkout fails at 09:00 and returns at 09:07. The last consistent backup is from 08:58. Seven minutes of downtime and two minutes of potentially missing orders are separate risks. If the queue clears at 09:19, existing customers may wait another twelve minutes after service returns.",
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
      id: "evidence", heading: "What the order simulation can tell an agent",
      guarantee: {
        given: "A configured eleven-service simulation with an auditor and successive samples during active work.",
        required: "Check that sampled_ms advances, reporting reaches 11, gaps is zero and lifetime.verified rises as orders finish. Inspect mismatches and overdue records.",
        forbidden: "Reporting complete coverage from null history, missing services, stale samples or unresolved mismatches.",
        excludes: "External availability, downtime outside the sampled window and any environment without the auditor.",
      },
      paragraphs: [
        "The [order simulation](/reliability) and [audit history](/reliability#history) use synthetic orders. The [Vessel service](https://github.com/blood-works/flatline/blob/main/docs/vessel.md) samples order progress and the independent audit separately.",
        "An agent can compare progress across the eleven services, identify gaps and trace overdue orders. If a feed is missing or stale, the agent has to leave that interval unverified. The regional audit cannot establish what a particular customer experienced.",
      ],
      code: shell("Read aggregate data from the local portal", `curl -fsS http://127.0.0.1:3000/api/reliability
echo
curl -fsS http://127.0.0.1:3000/api/history`),
      callout: { tone: "warn", title: "Check the recovery boundary.", body: "Restoring the auditor does not restore the order journals. Preserve each service’s evidence and verify complete cursor coverage before resuming a claim of continuous verification. See the [restore drill](https://github.com/blood-works/flatline/blob/main/docs/auditor-recovery-2026-12-31.md)." },
    },
  ],
};
