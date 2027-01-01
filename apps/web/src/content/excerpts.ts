import type { DocCodeExample } from "./model.ts";

// Checked against the named source files in test-portal.mjs. Keep production
// rendering independent of the native checkout and filesystem.
function excerpt(source: string, label: string, code: string): DocCodeExample {
  return { source, label, language: "blood", code };
}

export const unknown = excerpt("apps/demo/workflow.blood", "Record the key without another charge",
`.PaymentOutcomeUnknown { idempotency_key } => {
    if s.phase != OrderPhase.Charging {
        return flatline.state.ignore(s.clone(), "unexpected PaymentOutcomeUnknown")
    }
    let next = s.clone()
    next.unknown_charge_key = idempotency_key.clone()
    flatline.state.accept_quiet(move next)
}`);

export const reserve = excerpt("apps/demo/workflow.blood", "Describe the inventory request",
`.ReserveInventory { order_id, customer_id, amount_cents } => flatline.workflow.CommandSpec {
    queue: "inventory"
    priority: 10
    activity_name: "reserve_inventory"
    payload_json: std.json.encode(ReserveInventoryPayload {
        order_id: order_id.clone()
        customer_id: customer_id.clone()
        amount_cents
    })
}`);

export const policy = excerpt("apps/demo/server.blood", "Limit retries for known failures",
`let policy = flatline.workflow.RetryPolicy.exponential_capped(
    schedule.ms(50),
    schedule.ms(500),
    3,
    .Equal,
)?`);

export const queue = excerpt("apps/demo/server.blood", "Configure the payments queue",
`flatline.runner.QueueConfig {
    queue: "payments"
    max_concurrency: 2
    lease_ttl_ns: 10_000_000_000
    heartbeat_interval_ns: 3_000_000_000
    retry_policy: policy.clone()
    poll_interval_ns
}`);

export const paymentReceipt = excerpt("apps/demo/tests/app/recovery_tests.blood", "Record the simulated receipt in the test",
`let reconciled = admin_client.reconcile_intent(flatline.admin.ReconcileRequest {
    evidence: flatline.workflow.OperatorEvidence { actor: "ops", reference: "case-7", late_effect_excluded: true }
    idempotency_key: unknown_intent.idempotency_key.clone()
    expected_attempt: unknown_intent.attempt
    outcome: .ConfirmedSucceeded {
        output_json: r#"{"payment_id":"pay-reconciled-ord-crash-1"}"#
    }
})?
assert reconciled.status == flatline.workflow.ActivityStatus.Succeeded`);

export const paymentResult = excerpt("apps/demo/tests/app/recovery_tests.blood", "Check the recovered order",
`let (_, crash_state) = flatline.workflow.load_state<OrderState>(
    "order:ord-crash-1",
    1,
    identity_upcast,
)?
assert crash_state.phase == OrderPhase.Completed
assert crash_state.reservation_id == "res-ord-crash-1"
assert crash_state.payment_id == "pay-reconciled-ord-crash-1"
assert crash_state.tracking_id == "trk-ord-crash-1"
assert crash_state.unknown_charge_key.is_empty()
assert crash_state.saga.phase == flatline.patterns.SagaPhase.Completed`);

export const reading = excerpt("packages/state/state_tests.blood", "Decide which events can move a document",
`.Reading => match e {
    .Start => flatline.state.reject(DocState.Reading, "already reading")
    .Extracted => flatline.state.accept(DocState.ReviewPending, [DocCmd.NotifyReview])
    .UncertainReceipt => flatline.state.accept_quiet(DocState.Uncertain)
    .ReconcileOk | .ReconcileRetry => flatline.state.reject(DocState.Reading, "cannot reconcile while reading")
    .Approve => flatline.state.reject(DocState.Reading, "cannot approve before extraction")
    .Cancel => flatline.state.accept_quiet(DocState.Cancelled)
}`);

export const duplicate = excerpt("packages/state/state_tests.blood", "Check both the state and the commands",
`test "prevents duplicate start while reading" {
    let m = DocMachine {}
    let t = m.step(DocState.Reading, DocEvent.Start)
    assert t.is_rejected()
    assert !t.is_accepted()
    assert !t.is_ignored()
    assert t.state_cloned() == DocState.Reading
    let trace = flatline.state.run_events(m, DocState.Reading, [DocEvent.Start])
    assert trace.final_state == DocState.Reading
    assert trace.commands.is_empty()
}`);

export const verify = excerpt("packages/state/state_tests.blood", "Check the verdict before drawing the chart",
`    let sp = flatline.state.verify_spec<DocMachine, DocState, DocEvent, DocCmd>(DocMachine {})
    let found = sp.try_explore(.{ name: "doc_pipeline", deadlock: false })
    found.verdict.assert_proved()
    assert found.space.is_exhausted()
    assert found.space.states_len() == 6
    assert found.space.generated_edges() > 0

    let diagram = verify.Spec.render_statechart(sp.model, "doc_pipeline", found)
    assert diagram.starts_with("stateDiagram-v2\\n")
    assert diagram.contains("[*] --> Queued")`);

export const create = excerpt("packages/workflow/tests/doc_machine_tests.blood", "Create one workflow per document",
`let created = init_workflow_deduped(
    DocWfMachine {},
    "wf-1",
    1,
    InitWorkflowOptions {
        workflow_type: "doc.pipeline"
        parent_workflow_id: "wf-batch"
        barrier_id: "bar-doc"
        dedupe_key: .Some("doc-hash-1")
        status_tag: "Queued"
    },
)?`);

export const apply = excerpt("packages/workflow/tests/doc_machine_tests.blood", "Commit the timer and the extraction request",
`let sla_timer = TimerRecord {
    timer_id: "tmr-sla-1"
    workflow_id: "wf-1"
    event_name: "SlaTimeout"
    kind: TimerKind.OneShot
    fire_at_ns: wall_now_ns() + 60_000_000_000
}
let applied1 = apply_event(
    DocWfMachine {},
    "wf-1",
    1,
    DocWfEvent.Start,
    ApplyEventOptions {
        status_tag: "Reading"
        timers: [sla_timer]
    },
    { _v, raw => raw.clone() },
    { cmd => encode_doc_cmd(cmd) },
)?
assert applied1.revision == 1
assert applied1.transition.is_accepted()
assert applied1.scheduled_keys.len() == 1
let ocr_key = applied1.scheduled_keys[0].clone()
assert Store.load_workflow("wf-1")?.status_tag == "Reading"`);

export const lost = excerpt("packages/workflow/tests/intent_recovery_tests.blood", "Consume the ticket after a lost reply",
`let ticket2 = begin_activity(key2, "worker-u", 5_000_000_000)?
let marked = mark_unknown_outcome(move ticket2, "socket reset after POST")?
assert marked.status == ActivityStatus.UnknownOutcome
assert marked.error_detail == "socket reset after POST"`);

export const receipt = excerpt("packages/workflow/tests/intent_recovery_tests.blood", "Attach the verified extraction result",
`let reconciled = reconcile_intent(
    key,
    recovered[0].attempt,
    ReconciliationOutcome.ConfirmedSucceeded { output_json: "{\\"pages\\":4}" },
    OperatorEvidence { actor: "fixture", reference: "test-review" },
)?
assert reconciled.status == ActivityStatus.Succeeded
assert reconciled.output_json == "{\\"pages\\":4}"`);

export const fence = excerpt("packages/workflow/tests/intent_recovery_tests.blood", "Allow a fresh claim only after verification",
`let reconciled = reconcile_intent(key, recovered[0].attempt, ReconciliationOutcome.ConfirmedNotExecuted, OperatorEvidence { actor: "fixture", reference: "test-review", late_effect_excluded: true })?
assert reconciled.status == ActivityStatus.Pending
assert reconciled.attempt == 1
assert reconciled.retry_attempt == 0

let ticket_b = begin_activity(key, "worker-b", 5_000_000_000)?
assert ticket_b.attempt() == 2
assert ticket_b.retry_attempt() == 0`);

export const fault = excerpt("packages/workflow/tests/intent_recovery_tests.blood", "Lose the receipt write and expire the lease",
`let ticket = begin_activity(key, "worker-1", 5_000_000_000)?
store.fail_next("update_intent")
let res = try complete_activity(move ticket, "{\\"pages\\":3}")
assert res == .Err(WorkflowError.Store(StoreError.FaultInjected { op: "update_intent" }))

let still_inflight = Store.load_intent(key)?
assert still_inflight.status == ActivityStatus.InFlight
assert still_inflight.attempt == 1

std.sys.Clock.Test.advance(std.time.seconds(6))
let recovered = recover_expired_intents(.Some("wf-fault-e2e"), 16)?
assert recovered.len() == 1
assert recovered[0].status == ActivityStatus.UnknownOutcome`);

export const claimed = excerpt("packages/workflow/tests/intent_recovery_tests.blood", "Refuse a second worker after expiry",
`let recovered = recover_expired_intents(.Some("wf-1"), 16)?
assert recovered.len() == 1
assert recovered[0].idempotency_key == key
assert recovered[0].status == ActivityStatus.UnknownOutcome

let retry_attempt = try begin_activity(key, "worker-2", 5_000_000_000)
match move retry_attempt {
    .Ok(t) => {
        drop_ticket_for_crash_sim(move t)
        assert false
    }
    .Err(err) => {
        assert err == WorkflowError.IntentNotClaimable {
            idempotency_key: key.clone()
            status: ActivityStatus.UnknownOutcome
        }
    }
}`);

export const threshold = excerpt("packages/patterns/tests/unit/pipeline_route_tests.blood", "Read the default thresholds",
`let policy = flatline.patterns.ConfidencePolicy {}
assert policy.accept_bps == 8_500
assert policy.escalate_bps == 5_000
assert policy.max_tier == 2`);

export const fallback = excerpt("packages/patterns/tests/unit/pipeline_route_tests.blood", "Drop one point below the acceptance threshold",
`let fb1_hi = flatline.patterns.evaluate_confidence_route<PipelineStage>(
    policy,
    PipelineStage.Ocr,
    .Some(PipelineStage.Translate),
    0,
    8_499,
)?
assert fb1_hi == flatline.patterns.RouteDecision.FallbackTier {
    stage: PipelineStage.Ocr
    tier: 1
}
assert !fb1_hi.is_terminal()
assert !fb1_hi.requires_human()`);

export const review = excerpt("packages/patterns/tests/unit/pipeline_route_tests.blood", "Require a reviewer at the final tier",
`let esc_edge = flatline.patterns.evaluate_confidence_route<PipelineStage>(
    policy,
    PipelineStage.Ocr,
    .Some(PipelineStage.Translate),
    2,
    5_000,
)?
assert esc_edge is .EscalateHuman { .. }
assert esc_edge.requires_human()
assert !esc_edge.is_terminal()`);

export const signalLease = excerpt("packages/workflow/tests/memory_intents_tests.blood", "Reclaim the same signal at expiry",
`std.sys.Clock.Test.advance(std.time.nanos(100))
let claimed1 = Store.claim_pending_signals(.Some("wf-sig"), "w1", 100, 500, 10)?
assert claimed1.len() == 1
assert claimed1[0].signal_id == "sig-1"
assert claimed1[0].status == SignalStatus.InFlight
assert claimed1[0].lease_owner == "w1"
assert claimed1[0].lease_expires_at_ns == 600

std.sys.Clock.Test.advance(std.time.nanos(499))
let before_expiry = Store.claim_pending_signals(.Some("wf-sig"), "w2", 599, 500, 10)?
assert before_expiry.is_empty()

assert (try Store.claim_pending_signals(.Some("wf-sig"), "w2", 600, 0, 10))
    is .Err(.InvalidState { .. })

std.sys.Clock.Test.advance(std.time.nanos(1))
let reclaimed = Store.claim_pending_signals(.Some("wf-sig"), "w2", 600, 500, 10)?
assert reclaimed.len() == 1
assert reclaimed[0].signal_id == "sig-1"
assert reclaimed[0].status == SignalStatus.InFlight
assert reclaimed[0].lease_owner == "w2"`);

export const missedTicks = excerpt("packages/workflow/tests/cron_coord_tests.blood", "Compare the two next deadlines in nanoseconds",
`let skip = next_cron_fire_ns("*/5 * * * *", 0, 1_000_000_000_000, CronMissedPolicy.SkipToNext)?
assert skip == .Some(1_200_000_000_000)

let catch_up = next_cron_fire_ns("*/5 * * * *", 0, 1_000_000_000_000, CronMissedPolicy.CatchUp)?
assert catch_up == .Some(300_000_000_000)`);

export const report = excerpt("packages/workflow/tests/concurrency_barrier_tests.blood", "Read both barrier revisions",
`let b2 = complete_child_workflow("bar-e2e", "child-2", ChildOutcome.DeadLettered)?
assert b2.succeeded == 1
assert b2.failed == 0
assert b2.dead_lettered == 1
assert b2.completed
assert b2.revision == 1

let sigs1 = claim_signals(.Some("wf-parent"), "pump", 5_000_000_000, 10)?
assert sigs1.len() == 1
assert sigs1[0].signal_id == new_barrier_signal_id("bar-e2e", 1)?
assert sigs1[0].signal_name == "BatchDone"
ack_signal(sigs1[0])?

let b3 = complete_child_workflow("bar-e2e", "child-2", ChildOutcome.Succeeded)?
assert b3.succeeded == 2
assert b3.failed == 0
assert b3.dead_lettered == 0
assert b3.completed
assert b3.revision == 2`);

export const upcast = excerpt("packages/workflow/tests/upcast_codec_tests.blood", "Read an old snapshot and supply the new field",
`let env = encode_snapshot("wf-upcast", 1, 3, StateV1 { step: "queued" }, 10, 20)
let upgraded = decode_snapshot_with_upcast<StateV2>(env, 2, { ver, raw =>
    if ver != 1 {
        fail EnvelopeError.UpcastFailed {
            from: ver
            to: 2
            detail: "unexpected source version"
        }
    }
    let v1 = std.json.decode<StateV1>(raw) catch {
        b => fail EnvelopeError.UpcastFailed {
            from: ver
            to: 2
            detail: b.format()
        }
    }
    std.json.encode(StateV2 { step: v1.step, attempt: 1 })
})?
assert upgraded == StateV2 { step: "queued", attempt: 1 }`);

export const lostResponse = excerpt("apps/sim/tests/rail/delivery_tests.blood", "Compare the receiver ledger before and after a duplicate",
`assert ingest(mut bank, charge, 5001, true) == "committed"
assert record_delivery(mut payments, charge, "unknown", 5002)
let sender_state = std.json.decode<Ledger>(std.json.encode(payments))?
let receiver_state = std.json.decode<Ledger>(std.json.encode(bank))?
assert due(sender_state, 5101).is_none()
assert due(sender_state, 5102) == .Some(charge.clone())
assert receipt(receiver_state, charge) == "accepted"
assert ingest(mut receiver_state, charge, 5102, false) == "accepted"
assert receiver_state == bank
assert receiver_state.d.authorised_cents == b.count * b.cents
assert record_delivery(mut sender_state, charge, "reconciled", 5103)
assert !record_delivery(mut sender_state, charge, "reconciled", 5104)`);
