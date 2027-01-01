#!/usr/bin/env python3
"""Reject an incomplete Blood test verdict before packaging a release."""
import argparse
from collections import Counter
import json
import re
import sys

# A renamed or deleted safety regression must fail even when Blood's totals agree.
# Keep cross-store scenarios paired to prevent dropping coverage on just one adapter.
STORE_CASES = {
    "agreement on no-ops, signal consumption and ordered emission after reopen",
    "atomic purchase rollback at every journal write",
    "atomic purchase starts preserve one decision under racing retries",
    "closure drains accepted messages and retires deadlines after reopen",
    "deferred activity admits one claimant at its deadline after reopen",
    "definition migration fences old workers after reopen",
    "dispatch and late timer ties preserve command order",
    "exhausted command admits one reviewed replay across restart",
    "inspection cannot reorder completion and worker name reuse grants no authority",
    "expired signal permits migration and quarantine after reopen",
    "expired undecodable signal yields one poll to a waiting peer",
    "cancelled submissions retain identity across the dispatch deadline",
    "named child report and cancellation order",
    "independent order catalogue persists every decision across two reopens",
    "lease clock and exhausted attempt",
    "lease race fences workers against a competing reaper",
    "legacy signal conflicts roll back payment timer and barrier",
    "lock delay cannot acknowledge an expired signal",
    "lock delay cannot renew an expired lease",
    "named barrier cannot substitute an extra child for inspection",
    "operator decisions race and retain reviewed evidence on reopen",
    "operator repair and quarantine preserve evidence after two reopens",
    "payment completion survives a public signal collision",
    "refuses malformed journal keys and field types before migration and on reopen",
    "rejects unknown schema before DDL and stops an open worker",
    "runtime refuses unpaid shipment before publication and on reopen",
    "signal arrival races workflow closure and competing public writers after reopen",
    "stale signal claim cannot acknowledge redelivery",
}

REQUIRED = {
    "sqlite": {
        "flatline.admin.admin api bulk replay supports dry_run and isolates per-item errors",
        "flatline.admin.admin api inspects barriers, lists DLQ and unknown outcomes, reconciles with outbox wakeup, and replays",
        "flatline.admin.admin api lists and filters workflows, inspects detail and audit, and serves mermaid statecharts",
        "flatline.admin.admin api pauses and resumes queues and maps store errors to HTTP 400, 404, 409, and 500",
        "flatline.admin.admin api rejects invalid ConfirmedSucceeded output_json with HTTP 400 leaving UnknownOutcome intact",
        "flatline.cli.cli parses subcommands, rejects ambiguous or missing backend, and validates reconcile outcomes",
        "flatline.cli.cli subcommands execute against SQLite store with text and json output",
        "flatline.cli.regression dashboard finds parked work beyond workflow page",
        "flatline.cli.tui operator dashboard renders sanitized state, handles empty lists, and executes reconcile and bulk replay",
        "flatline.example.demo.SalesCut recovers an early delivery notice and refuses a changed binding across SQLite reopen",
        "flatline.example.demo.demo api refuses unbound legacy pending starts without mutating the journal",
        "flatline.example.demo.demo api rejects invalid order requests with 400 BadRequest",
        "flatline.example.demo.demo api rolls back deduped order after first decision failure",
        "flatline.example.demo.demo api serves health, prometheus metrics, deduped orders, and mounted admin routes",
        "flatline.example.demo.demo driver parks compensation UnknownOutcome until admin reconcile resumes LIFO rollback",
        "flatline.example.demo.demo runner completes normal order and parks crashed charge as UnknownOutcome until admin reconcile",
        "flatline.example.demo.historical binding never releases an operator quarantine",
        "flatline.example.demo.legacy charge argument reports the field and contract without private input",
        "flatline.example.demo.unrecognised order messages survive until a compatible driver can process them",
        "flatline.runner.end-to-end SQLite Store + Runner executes multi-queue rate-limited workflow on disk with graceful shutdown",
        "flatline.runner.first poll after suspension fires only overdue deadlines with elapsed time frozen",
        "flatline.runner.execute_claimed_ticket enforces RetryBudget and records success refill",
        "flatline.runner.backoff releases the only worker and budget exhaustion survives two restarts",
        "flatline.runner.follow-up stays behind committed inputs and a cycle yields to heartbeats and ready work",
        "flatline.runner.suspended delivery releases its only handler slot through repeated reopen",
        "flatline.runner.execute_claimed_ticket routes RetryableFailure, TerminalFailure, DeadLetter, and UnknownOutcome properly",
        "flatline.runner.interleaved commands keep independent retry counters through reopen and share only queue tokens",
        "flatline.runner.late provider effect after final keepalive requires independent evidence after reopen",
        "flatline.runner.paused dispatch cannot invoke the executor after lease expiry",
        "flatline.runner.restored invalid workflow parks before executor invocation",
        "flatline.runner.run_reaper_once, run_timer_sweep_once, and run_signal_pump_once isolate per-signal errors",
        "flatline.runner.runner rejects conflicting version registrations in either order before dispatch",
        "flatline.runner.sqlite driver requires atomic receipt and redelivers unsupported signals after reopen",
        "flatline.runner.runner surfaces malformed input and drains a healthy peer without acknowledging bad bytes",
        "flatline.runner.wall clock rollback cannot hide a runner execution timeout",
        "flatline.runner.temporary handler teardown preserves a suspended definition and its wake",
        "flatline.runner.workers skip unavailable definitions without starving ready peers",
        "flatline.state.tests.run_events collects state progression and commands",
        "flatline.state.tests.verify_spec catches invariant violation via mutation gate",
        "flatline.sim.core.simulation leaves unsupported deliveries leased and audits only recognized no-op notifications",
        "flatline.sim.core.simulation rejects unknown activities across every flow including child failures",
        "flatline.sim.core.simulation rejects noncanonical timer and barrier messages",
        "flatline.sim.core.queue oracle detects one stalled delivery beside progress and a parked receipt",
        "flatline.sim.crash_soak_tests.simfs sqlite survives repeated mid-flight power cuts across seeds with zero invariant violations",
        "flatline.sim.crash_soak_tests.simfs sqlite handles transient EIO, read_eio, and short_write disk faults cleanly without corruption",
        "flatline.sim.crash_soak_tests.concurrent multi-queue runner soak on disk sqlite drives all 4 flows under real wall-clock concurrency",
        "flatline.store.conformance.tests.two shared intents reject silent retries before review and stale success",
        "flatline.store.conformance.failed prerequisite read and commit cannot consume a payment signal or report success",
        "flatline.store.conformance.independent order catalogue checks all enabled actions and 48 pure decisions",
        "flatline.store.conformance.independent order catalogue detects omitted payment unmodelled shipment and altered commands",
        "flatline.store.conformance.memory agreement on no-ops, signal consumption and ordered emission",
        "flatline.store.conformance.memory atomic purchase starts preserve one decision under racing retries",
        "flatline.store.conformance.memory closure drains accepted messages and retires deadlines",
        "flatline.store.conformance.memory independent order catalogue persists every decision",
        "flatline.store.conformance.memory named barrier cannot substitute an extra child for inspection",
        "flatline.store.conformance.memory deferred activity admits one claimant at its deadline",
        "flatline.store.conformance.memory dispatch and late timer ties preserve command order",
        "flatline.store.conformance.memory inspection cannot reorder completion and worker name reuse grants no authority",
        "flatline.store.conformance.memory expired signal permits migration and quarantine",
        "flatline.store.conformance.memory expired undecodable signal yields one poll to a waiting peer",
        "flatline.store.conformance.memory cancelled submissions retain identity across the dispatch deadline",
        "flatline.store.conformance.memory named child report and cancellation order",
        "flatline.runner.sqlite shutdown during a committed claim drains one ticket and parks an ambiguous reply",
        "flatline.telemetry.instrumented store passes full flatline.store.conformance transparently",
        "flatline.telemetry.instrumented memory inspection leaves completion and the next signal unchanged",
        "flatline.store.pg.pg codecs round-trip enums, params, row decoders, and reject malformed SQL cells",
        "flatline.store.conformance.memory payment completion survives a public signal collision",
        "flatline.store.conformance.memory runtime refuses unpaid shipment before publication",
        "flatline.store.conformance.memory signal arrival races workflow closure and competing public writers",
        "flatline.store.conformance.memory stale signal claim cannot acknowledge redelivery",
        "flatline.store.conformance.model cannot reach shipment without approval through malformed no-ops",
        "flatline.store.conformance.pure run trace never changes state on malformed no-ops and preserves command order",
        "flatline.store.conformance.unpaid payment bands match the reference at 0 through 21 and u64 maximum",
        "flatline.store.conformance.pure runner stops before an invalid shipment even if raw step accepts it",
        "flatline.store.conformance.tests.effectful verify_store_conformance passes against Store.Memory",
        "flatline.store.conformance.tests.intent protocol model explores exhaustively and renders statechart",
        "flatline.store.conformance.tests.intent protocol mutation gate catches silent UnknownOutcome retry bug",
        "flatline.store.conformance.tests.memory definition migration fences old workers",
        "flatline.store.conformance.tests.memory lease clock honors the locked decision",
        "flatline.store.conformance.tests.memory operator decisions retain reviewed attempts and a stable pending cursor",
        "flatline.store.conformance.tests.pure Spec.conform proves Store.Memory matches intent protocol model",
        "flatline.store.sqlite.tests.sqlite commit_transition preserves immutable dedupe_key and rejects diverging non-empty dedupe_key",
        "flatline.store.sqlite.tests.sqlite file-backed store passes full flatline.store.conformance suite",
        "flatline.store.sqlite.tests.sqlite file-backed store survives close and reopen across workflows, progress, UnknownOutcome, cron, signals, and barriers",
        "flatline.store.sqlite.tests.sqlite store commit_transition and commit_noop_transition roll back atomically on conflict",
        "flatline.store.sqlite.tests.sqlite store heartbeat, update_intent, recover_expired, reconcile, and replay_dead_letter uphold fencing and outbox signals",
        "flatline.workflow.DLQ replay grants fresh retry schedule while keeping stale attempt fenced",
        "flatline.workflow.a definition migration cannot reuse an exhausted workflow revision",
        "flatline.workflow.a delayed replay cannot reopen another failed attempt",
        "flatline.workflow.happy path applies event, claims from queue, heartbeats, and completes with outbox signal",
        "flatline.workflow.lost tool reply requires a verified receipt",
        "flatline.workflow.memory store claim_due_timers fires OneShot and advances Cron atomically with outbox signals",
        "flatline.workflow.memory store claim_pending_signals leases signals and reclaims after lease expiry",
        "flatline.workflow.memory store commit_transition preserves immutable dedupe_key and rejects diverging non-empty dedupe_key",
        "flatline.workflow.memory store dedupes create_workflow by dedupe_key",
        "flatline.workflow.memory store enforces strict revision advance and initial intent invariants on commit_transition",
        "flatline.workflow.memory store heartbeat_intent extends lease, updates progress, and fences stale attempt/owner",
        "flatline.workflow.memory store record_child_outcome converges DeadLettered to Succeeded and keeps Succeeded immutable",
        "flatline.workflow.memory store rejects cross-workflow ack_signal and cancel_timer_ids on commit_transition",
        "flatline.workflow.memory store rejects invalid barrier creation with zero total or pre-populated counters",
        "flatline.workflow.memory store replay_dead_letter resets retry_attempt while keeping monotonic attempt fencing",
        "flatline.workflow.memory store terminal update_intent, recover_expired, and reconcile enqueue atomic outbox signals",
        "flatline.workflow.new_idempotency_key prevents delimiter collisions",
        "flatline.workflow.new_idempotency_key rejects empty workflow_id or activity_name",
        "flatline.workflow.new_intent_outbox_signal builds canonical wire-format signals for terminal and unknown statuses",
        "flatline.workflow.one tool call for two approvals",
        "flatline.workflow.outbox signal ID constructors are injective and reject empty segments",
        "flatline.workflow.parent-child batch barrier converges after DLQ child replay",
        "flatline.workflow.reconcile ConfirmedNotExecuted preserves retry_attempt and fences stale worker",
        "flatline.workflow.regression expired ticket cannot complete before recovery",
        "flatline.workflow.regression stale reconciliation cannot reopen a later attempt",
        "flatline.workflow.retry backoff and RetryBudget enforce readiness and exhaustion",
        "flatline.workflow.retry policy delegates exponential backoff and cap to schedule",
        "flatline.workflow.retry policy honors delay_hint_ns and saturates timestamp",
        "flatline.workflow.retry policy with RetryBudget returns BudgetEmpty when depleted",
        "flatline.workflow.stored retry ceiling overrides both unlimited and disabled worker defaults",
        "flatline.workflow.unsupported or malformed retry profiles never fall back to worker defaults",
    },
    "pg": {
        "flatline.sim.crash_soak_tests.live postgres 16 dual-pool concurrent runner soak drives all 4 flows with zero double execution",
        "flatline.cli.cli commands execute cleanly against live Store.Postgres",
        "flatline.store.pg.pg shutdown before claim delivery drains one uncertain charge and never reclaims it",
        "flatline.store.pg.pg driver requires atomic receipt and redelivers unsupported signals after reopen",
        "flatline.store.pg.pg init_schema is idempotent and enforces u64.MAX ordering and COLLATE C",
        "flatline.store.pg.pg runner executes multi-worker workflow end-to-end on Store.Postgres",
        "flatline.store.pg.pg store concurrent SKIP LOCKED claiming never double-claims intents, signals, timers, or expired leases",
        "flatline.store.pg.pg store concurrent init_schema across fresh connections succeeds without catalog races",
        "flatline.store.pg.pg store passes full flatline.store.conformance suite",
        "flatline.store.pg.pg store persists full durable state across close and reopen",
        "flatline.store.pg.pg store rolls back failed transactions cleanly and works under PgBouncer stmt_cache Off",
        "flatline.store.pg.pg store serializes concurrent dedupe, OCC commit conflicts, same-workflow audits, and barrier convergence",
    },
}
for adapter, names in REQUIRED.items():
    names.update(f"flatline.store.{adapter}.{adapter} {scenario}" for scenario in STORE_CASES)

# The guarded selection explicitly excludes vm_only. Both standard runs must retain these tests.
VM_ONLY = {
    "flatline.runner.background heartbeater keeps slow activity alive past 2x lease TTL and checkpoints progress",
    "flatline.runner.execute_claimed_ticket clamps zero lease_ttl_ns and heartbeat_interval_ns >= lease_ttl_ns before expiry",
    "flatline.runner.lease loss during execution cancels ActivityContext and prevents false Succeeded commit",
    "flatline.runner.max_execution_ns stops lease renewal and cancels wedged handler",
    "flatline.runner.poll_queue_once runs AtomicLimiter and RetryBudget cleanly under VM fibers",
    "flatline.runner.run_until_cancelled drains mid-flight activity cleanly on shutdown without cancelling ctx or claiming next intent",
    "flatline.runner.run_until_cancelled drives multi-queue pipeline, wakes immediately on shutdown, and drains gracefully",
    "flatline.runner.run_until_cancelled enforces rate_limit throttling, refunds idle/paused polls, and manages Shared RetryBudget lifecycle",
    "flatline.runner.run_until_cancelled reaps crashed activity to UnknownOutcome and resumes workflow after external reconcile_intent",
    "flatline.runner.run_until_cancelled validates config fail-fast and propagates fatal store error without hanging",
    "flatline.store.pg.u64_to_sql_i64 preserves unsigned order across fuzzed pairs",
    "flatline.store.sqlite.tests.u64_to_sql_i64 preserves unsigned order across fuzzed pairs",
    "flatline.workflow.concurrent workers racing on begin_activity produce single winner",
    "flatline.workflow.concurrent workers racing to claim same queued intent produce single winner",
    "flatline.workflow.mid-flight crash recovers to UnknownOutcome, emits signal, and blocks silent retry",
    "flatline.workflow.new_idempotency_key is injective across fuzzed tuples",
    "flatline.workflow.outbox signal ID constructors are injective across fuzzed tuples",
}


# The other five seeded tests exercise patterns. They also run in both
# development selections. A seed filter excludes ordinary, unseeded tests.
SEEDED = VM_ONLY | {
    "flatline.patterns.e2e_financial_tests.e2e financial saga dedupes transfers, runs exact LIFO compensations on SaaS rejection, and escalates failed compensation",
    "flatline.patterns.e2e_financial_tests.e2e financial saga reconciles UnknownOutcome without silent retry, settles via webhook cancelling 24h SLA timer, and runs CronSchedule reconciliation",
    "flatline.patterns.e2e_legal_tests.e2e legal document pipeline runs dedupe, dynamic routing, slow OCR heartbeat, fallback tier, human SLA approval, and partial DLQ batch convergence",
    "flatline.patterns.tests.SagaTracker preserves all invariants across fuzzed operation sequences",
    "flatline.patterns.tests.evaluate_confidence_route and BatchTracker uphold invariants across fuzzed inputs",
}
STATE_VM = {"flatline.state.tests." + title for title in (
    "accepts valid start and emits read command",
    "campaign failure replays on the named model and a changed model starts clean",
    "counter stopped at its state bound never reports exhaustion",
    "explicit inner precedence and converging routes retain each ordered command path",
    "route graph keeps both finish edges and labels interrupted exploration",
    "ignores late extraction after cancellation",
    "prevents duplicate start while reading",
    "pure machine step and transition predicates perform zero heap allocations",
    "rejects premature completion while queued",
    "run_events collects state progression and commands",
    "statechart renders mermaid diagram for explored pipeline",
    "verify_spec catches invariant violation via mutation gate",
    "verify_spec catches rejected event offered by events()",
    "verify_spec explores document pipeline exhaustively",
    "verify_spec liveness checks reading leads to review or terminal",
)}
REQUIRED["sqlite"].update(STATE_VM)
REQUIRED["seeds"] = SEEDED
REQUIRED["state"] = STATE_VM


def source_hash(report):
    source = report.get("evaluated")
    if (not isinstance(source, str) or not re.fullmatch("[a-f0-9]{64}", source)
            or source != report.get("head")):
        raise SystemExit("Missing or mismatched Blood source hashes")
    return source


ENGINE_PROBE = "flatline.state.tests.run_events collects state progression and commands"


def check(report, backend, release, expected_source, *, vm_preferred=False):
    if source_hash(report) != expected_source:
        raise SystemExit("Test source differs from frozen check")

    counts = {k: report[k] for k in ("picked", "executed", "passed", "failed", "skipped",
                                      "refused", "omitted", "cached")}
    print(backend, "release" if release else "development", counts)
    if any(type(value) is not int or value < 0 for value in counts.values()):
        raise SystemExit("Invalid Blood verdict totals")
    if report["listing"] is not False:
        raise SystemExit("Test discovery did not execute any tests")
    if report["release"] is not release or report["guard"] != ("underflow" if release else "off"):
        raise SystemExit("Wrong compiler mode or underflow guard")
    explicit_vm = backend in ("state", "seeds")
    if not explicit_vm and report.get("requested_engine") != ("release" if release else "auto"):
        raise SystemExit("Unexpected requested engine")
    if explicit_vm and (release or report.get("requested_engine") != "vm"):
        raise SystemExit("Expected an explicit VM run")
    if backend == "seeds":
        exclusions = report["exclusions"]
        if counts["skipped"] != len(exclusions) or any(
                x["why"] != "not a seeded test" or x["name"] in SEEDED for x in exclusions):
            raise SystemExit("Unexpected seed exclusions")
        counts["skipped"] = 0
    passed = set()
    engines = {}
    fallbacks = []
    for test in report["choices"]:
        obs = test.get("observation") or {}
        selected, actual = test.get("engine"), obs.get("engine")
        if selected != actual:
            if vm_preferred and selected == "vm" and actual == "native" and test["name"] not in SEEDED:
                fallbacks.append(test["name"])
            else:
                raise SystemExit(f"Unexpected observed engine: {test['name']}")
        engines[test["name"]] = actual
        if explicit_vm and (test.get("engine") != "vm" or obs.get("engine") != "vm"
                            or test["first"] != 0 or obs.get("ran") != test["cases"]
                            or (backend == "seeds" and test["cases"] != 100)):
            raise SystemExit(f"Invalid VM execution or seed range: {test['name']}")
        if (test["cached"] is False and obs.get("stop") == "Complete"
                and obs.get("budget_reached") is False and test.get("first") == 0
                and type(test.get("cases")) is int and type(obs.get("ran")) is int
                and obs["ran"] == test["cases"] > 0):
            passed.add(test["name"])
        else:
            print(test["name"], obs.get("detail"), obs.get("rerun"), file=sys.stderr)
    required = REQUIRED[backend]
    if backend == "sqlite" and not release:
        required = required | SEEDED
    missing = required - passed
    if missing:
        raise SystemExit(f"Required tests did not run successfully: {sorted(missing)}")
    # Both auto modes include VM-only cases. Use a portable test that switches
    # engines, while allowing native fallback for tests with host dependencies.
    print("Observed engines", dict(Counter(engines.values())), "native fallbacks", fallbacks)
    if vm_preferred and (release or backend != "sqlite"):
        raise SystemExit("Unexpected VM engine selection")
    allowed = {"release"} if release else {"native", "vm"}
    if not set(engines.values()) <= allowed:
        raise SystemExit("Missing or incorrect execution engine for compiler mode")
    expected = "release" if release else ("vm" if vm_preferred else "native")
    if backend == "sqlite" and engines.get(ENGINE_PROBE) != expected:
        raise SystemExit("Probe ran on the wrong engine for this selection")
    if (report["ok"] is not True or report["refusals"] != []
            or any(counts[k] for k in ("failed", "skipped", "refused", "omitted", "cached"))
            or not counts["picked"] == counts["executed"] == counts["passed"] == len(passed) == len(report["choices"])):
        raise SystemExit(f"Incomplete test run: {report['refusals']}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("backend", choices=(*REQUIRED, "source"))
    parser.add_argument("--release", action="store_true")
    parser.add_argument("--vm-preferred", action="store_true")
    parser.add_argument("--source", help="Evaluated hash of the frozen workspace check")
    args = parser.parse_args()
    report = json.load(sys.stdin)
    if args.backend == "source":
        if report.get("stage") != "check" or report.get("ok") is not True or report.get("diagnostics") != []:
            raise SystemExit(f"Invalid frozen check: {report.get('diagnostics')}")
        print(source_hash(report))
    else:
        if not args.source:
            parser.error("a test verdict requires --source")
        check(report, args.backend, args.release, args.source, vm_preferred=args.vm_preferred)
