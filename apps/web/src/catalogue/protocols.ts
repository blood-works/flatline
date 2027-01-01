import type { Edge, Scenario, Workflow } from "./types.ts";

// A protocol supplies the transition rules. Industry authors supply the business
// identity, authority, decision and evidence. Each case is an adaptation guide.
export type Design = Omit<Workflow, "id" | "industry">;
type Chart = Pick<Workflow, "edges" | "scenarios" | "initial" | "terminals">;
type Trace = [name: string, path: string, end: string, expect: string];

export function chart(initial: string, terminals: string[], edges: Edge[], traces: Trace[]): Chart {
  const scenarios: Scenario[] = traces.map(([name, path, end, expect]) =>
    ({ name, events: path.split(" "), end, expect }));
  return { initial, terminals, edges, scenarios };
}

export function example(symbol: string, scope: string, file = "packages/workflow/engine/coordination.blood",
  test = "packages/workflow/tests/intent_recovery_tests.blood", filter = "reconcile ConfirmedNotExecuted"): Workflow["reference"] {
  return { symbol, file, test, scope,
    command: `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test ${test} -k '${filter}'` };
}

export function dispatch(title: string, authority: string, key: string, proof: string): Design {
  return {
    title, pattern: "Intent reconciliation",
    summary: `Resolve a lost reply by checking ${proof} with ${authority}.`,
    keywords: "worker died crash duplicate timeout missing response idempotency reconciliation UnknownOutcome reconcile_intent",
    owner: `The request journal serialises submissions. The external authority is ${authority}. Only its final evidence can resolve an uncertain effect.`,
    identity: `One operation per tenant and ${key}. Bind the payload to this identity. Persist the original activity key, provider reference and attempt before accepting results.`,
    invariant: `Accept at most one effect per ${key}. A competing worker cannot replace a pending instruction or infer failure from silence.`,
    recovery: `Query ${authority} using the original key. Match ${proof} and the full request. Require an explicit, audited reconcile_intent decision. Treat absence as inconclusive if the lookup can lag or the original attempt could still commit. Discard decisions for earlier attempts, even on the same key.`,
    reference: example("reconcile_intent", "The store test covers attempt fencing and confirmed non-execution. Implement authoritative lookup, evidence validation and provider deduplication separately.", undefined, undefined, "reconcile ConfirmedNotExecuted"),
    ...chart("Ready", ["Recorded", "Refused"], [
      ["Ready","Submit",`Fresh ${key} and valid payload`,"Pending","Commit the intent and snapshot together."],
      ["Pending","Replay","Identical business key and payload","Pending","Return current status without a new intent."],
      ["Pending","Conflict","Same business key with changed payload","Pending","Reject the conflicting submission. Do not change the original."],
      ["Pending","Claim","Due, unpaused and exclusively leased","InFlight","Pass the original key to the provider."],
      ["InFlight","Receipt",`Matching ${proof}, original key and current attempt`,"Recorded","Consume the ticket and retain the receipt."],
      ["InFlight","Rejection","Definitive terminal refusal for the current key and attempt","Refused","Record failure without scheduling another attempt."],
      ["InFlight","Lost","Result ambiguous or lease recovered","UnknownOutcome","Park the effect and preserve the key."],
      ["UnknownOutcome","Inconclusive","Incomplete or conflicting evidence","UnknownOutcome","Escalate for investigation. Do not submit."],
      ["UnknownOutcome","ConfirmedSucceeded",`Explicit reconciliation against ${proof}`,"Recorded","Record the original output and process its outbox signal."],
      ["UnknownOutcome","ConfirmedFailed","Explicitly reconciled definitive failure","Refused","Record the failure and consume its signal."],
      ["UnknownOutcome","ConfirmedNotExecuted","Fresh proof for the current attempt of no execution and no possible late commit","Pending","Reopen the same intent with its counters preserved."],
      ["UnknownOutcome","StaleEvidence","Proof refers to an earlier attempt on the same key","UnknownOutcome","Reject the decision and request fresh evidence."],
      ["InFlight","Stale","Receipt from a superseded lease","InFlight","Reject the stale update. Retain the current lease."],
    ], [
      ["Direct confirmation","Submit Claim Receipt","Recorded",`Keep one receipt for the ${key}.`],
      ["Duplicate request","Submit Replay Claim Receipt","Recorded","Dispatch once despite two submissions."],
      ["Key collision","Submit Conflict Claim Receipt","Recorded","Only the original payload may take effect."],
      ["Provider refusal","Submit Claim Rejection","Refused","Close the request with no retry."],
      ["Worker crash","Submit Claim Lost","UnknownOutcome","A replacement worker cannot claim the effect."],
      ["Lookup lag","Submit Claim Lost Inconclusive","UnknownOutcome",`A missing record at ${authority} cannot release the key.`],
      ["Lost success","Submit Claim Lost ConfirmedSucceeded","Recorded",`Recover ${proof} without repeating the effect.`],
      ["Lost refusal","Submit Claim Lost ConfirmedFailed","Refused","Observe one failure signal and no new intent."],
      ["Proved absence","Submit Claim Lost ConfirmedNotExecuted Claim Receipt","Recorded","Reuse the key under a newer attempt."],
      ["Stale worker","Submit Claim Lost ConfirmedNotExecuted Claim Stale","InFlight","The expired attempt cannot settle the new lease."],
      ["Delayed operator decision","Submit Claim Lost ConfirmedNotExecuted Claim Lost StaleEvidence","UnknownOutcome","Proof for the first attempt cannot authorise a third dispatch."],
    ]),
  };
}

export function reserve(title: string, pool: string, unit: string, rule: string): Design {
  return {
    title, pattern: "Expiring reservation",
    summary: `Hold ${unit} only while ${rule}. Resolve confirmation and expiry in one ledger.`,
    keywords: "inventory allocation capacity competing requests oversell timer race expiry release",
    owner: `The ${pool} ledger owns all holds and confirmed allocations against its capacity. Use one serialisation boundary per pool, including competing request IDs.`,
    identity: `Key by tenant, ${pool} and reservation ID. Bind the positive quantity of ${unit}, eligibility version and absolute deadline to a hold generation.`,
    invariant: `Active holds plus allocations cannot exceed issued ${unit}. Recheck that ${rule} when committing. A hold can convert or release once.`,
    recovery: "Attach the expiry timer to the hold transition. Use the ledger clock at decision time, including when timer delivery is late. On a revision conflict reload the winning outcome. Terminal holds reject late changes and retain the original receipt.",
    reference: example("ExpiringMachine", "This reducer checks allocation and expiry against one serialised ledger balance. Implement atomic pool ownership, durable timers and the business eligibility check.", "apps/demo/tests/domains/coordination_tests.blood", "apps/demo/tests/domains/coordination_tests.blood", "ExpiringMachine"),
    ...chart("Open", ["Committed","Released","Denied"], [
      ["Open","Hold",`Quantity available and ${rule}`,"Held",`Reserve ${unit} and arm the generation timer.`],
      ["Open","Short","Insufficient free capacity","Denied","Return a shortage without a partial hold."],
      ["Open","Ineligible","Eligibility check fails","Denied","Keep all capacity free."],
      ["Held","Confirm",`Current hold, before deadline and ${rule}`,"Committed","Convert the hold and cancel its timer atomically."],
      ["Held","Invalidated","Eligibility revoked before commit","Released","Return held capacity and close the request."],
      ["Held","Cancel","Matching live cancellation","Released","Return capacity and cancel the timer."],
      ["Held","Due","Matching timer at or after deadline","Released","Release once."],
      ["Held","Late","Confirmation at or after deadline","Released","Refuse confirmation and release the hold."],
      ["Held","OldTimer","Wrong generation","Held","Ignore without touching the current timer."],
      ["Held","Replay","Identical request and payload","Held","Return the existing hold with its original expiry."],
    ], [
      ["Confirmation","Hold Confirm","Committed",`Allocate ${unit} once. Deduct nothing extra at confirmation.`],
      ["Competition","Short","Denied","A losing request cannot create a negative balance."],
      ["Eligibility failure","Ineligible","Denied","Do not arm a timer."],
      ["Revoked eligibility","Hold Invalidated","Released",`Return all held ${unit}.`],
      ["Cancellation","Hold Cancel","Released","No committed allocation survives."],
      ["Timer wins","Hold Due","Released","Close the hold without fulfilment."],
      ["Delayed timer","Hold Late","Released","Refuse even though the timer has yet to arrive."],
      ["Reused slot","Hold OldTimer Confirm","Committed","An old expiry cannot cancel the current generation."],
      ["Duplicate intake","Hold Replay","Held","Keep a single hold and the original deadline."],
    ]),
  };
}

export function matchPair(title: string, left: string, right: string, fields: string): Design {
  const sides = [left, right];
  return {
    title, pattern: "Two-sided match",
    summary: `Compare ${left} and ${right} on ${fields}. Isolate discrepancies before closing the pair.`,
    keywords: "reconciliation join out of order mismatch discrepancy manual review conflict duplicate cut-off",
    owner: "A reconciliation journal owns the link and the unique claim on each source record. Each producer owns its own immutable, final observation.",
    identity: `Use a shared case ID within the tenant and distinct source record IDs. Require a one-to-one relationship between ${left} and ${right}. Compare normalised ${fields} without lossy rounding.`,
    invariant: `A record can belong to only one closed pair. Both sources must agree on ${fields}. Treat split, ambiguous or corrected records as separate review cases.`,
    recovery: "Retain the first observation through restarts. Commit both unique claims before acknowledging a match. Late evidence after cut-off belongs to the existing review case. Never fabricate the other side.",
    reference: example("PayoutMachine","Adapt the two arrival orders and conflict branch. Replace the amount comparison with the domain fields and enforce cross-case uniqueness at storage.", "apps/demo/tests/domains/catalogue_tests.blood","apps/demo/tests/domains/catalogue_tests.blood","PayoutMachine"),
    ...chart("Empty", ["Matched","Review"], sides.flatMap((side,i): Edge[] => {
      const waiting = i ? "RightOnly" : "LeftOnly";
      return [
        ["Empty",i ? "Right" : "Left",`Final ${side} record`,waiting,"Retain evidence and arm the cut-off."],
        [waiting,"Replay","Same source ID and payload",waiting,"Ignore the duplicate."],
        [waiting,"Pair",`Before cut-off, unique ${sides[1-i]} counterpart agrees on ${fields}`,"Matched","Claim both IDs and close the match."],
        [waiting,"Conflict","Changed evidence, conflicting values or reuse","Review","Freeze automated matching and retain both versions."],
        [waiting,"Cutoff","Cut-off reached before matching, even if the timer arrives late","Review",`Investigate the missing or late counterpart from ${sides[1-i]}.`],
      ];
    }), sides.flatMap((side, i): Trace[] => {
      const first = i ? "Right" : "Left";
      return [
        [`First arrival · ${side}`,first,i ? "RightOnly" : "LeftOnly","Persist evidence without claiming a match."],
        [`Join after ${side}`,first+" Pair","Matched",`Both records agree on ${fields}.`],
        [`Replay · ${side}`,first+" Replay Pair","Matched","Only two distinct records are consumed."],
        [`Dispute · ${side}`,first+" Conflict","Review","No final link may be published."],
        [`Orphan · ${side}`,first+" Cutoff","Review",`Open one case for the missing ${sides[1-i]} record.`],
      ];
    })),
  };
}

export function approve(title: string, subject: string, reviewer: string, check: string): Design {
  return {
    title, pattern: "Revision approval",
    summary: `Require the ${reviewer} to check ${check} against the exact ${subject} revision.`,
    keywords: "human review four eyes approval maker checker stale version separation duties dual control",
    owner: `The ${subject} registry owns the active revision. The author proposes a change and an independent ${reviewer} decides it.`,
    identity: `Bind a review ID to tenant, ${subject} ID, monotonic revision and immutable content digest. Authenticate both actors. Bind decisions and timers to the assignment generation and deadline. Retain the decision ID.`,
    invariant: `Only an independent, currently authorised ${reviewer} may approve the current content. The approval covers ${check} on that revision alone.`,
    recovery: "Resume from the saved proposal and receipt. A newer revision invalidates outstanding decisions. Recheck the revision at the point of use. Treat a duplicate decision as a read and quarantine a conflicting one.",
    reference: example("ReviewMachine", "The reducer checks assignment freshness, deadlines and reviewer independence. Authenticate identities and persist the immutable content and review journal.", "apps/demo/tests/domains/replication_tests.blood", "apps/demo/tests/domains/replication_tests.blood", "ReviewMachine"),
    ...chart("Draft", ["Approved","Rejected","Withdrawn"], [
      ["Draft","Submit",`Complete ${subject} with author identity`,"Review","Freeze content and open one review."],
      ["Review","Approve",`Current independent ${reviewer} confirms ${check} before expiry`,"Approved","Persist the decision against the exact revision."],
      ["Review","Reject","Current independent reviewer rejects this revision before expiry","Rejected","Record the reason and prevent use."],
      ["Review","Revise","Author submits a newer revision","Review","Replace the pending digest and invalidate old tokens."],
      ["Review","Stale","Revision, digest or assignment mismatch","Review","Reject without deciding the new version."],
      ["Review","Self","Author attempts to approve","Review","Deny and audit the attempted self-approval."],
      ["Review","Timeout","Current assignment has expired","Review","Invalidate the old assignment. Escalate to another authorised reviewer with a fresh deadline."],
      ["Review","Withdraw","Valid withdrawal before decision","Withdrawn","Close the outstanding request."],
      ["Review","Replay","Same submission ID and content","Review","Keep a single active review."],
    ], [
      ["Independent sign-off","Submit Approve","Approved",`Record the checked ${subject} digest.`],
      ["Failed check","Submit Reject","Rejected",`Do not release the ${subject}.`],
      ["Revised submission","Submit Revise Approve","Approved","Only the second revision is covered."],
      ["Late decision","Submit Revise Stale","Review","Keep the latest revision blocked."],
      ["Self-approval","Submit Self","Review","The author's decision has no effect."],
      ["Overdue review","Submit Timeout","Review","Escalation cannot substitute for consent."],
      ["Old reviewer replies","Submit Timeout Stale","Review","Only the new assignment can decide."],
      ["Withdrawal","Submit Withdraw","Withdrawn","No decision can be reused."],
      ["Resubmission","Submit Replay Approve","Approved","Reuse the review ID and record one decision."],
    ]),
  };
}

export function stream(title: string, source: string, sink: string, change: string): Design {
  return {
    title, pattern: "Ordered inbox",
    summary: `Apply ${change} from ${source} to ${sink} without skipping a sequence number.`,
    keywords: "out of order consumer replay offsets duplicate checkpoint stream CDC gap crash restart",
    owner: `The publisher is ${source}. The consumer owns a single writer per ordered partition of ${sink}. The destination must retain durable write receipts.`,
    identity: `Deduplicate at the sink by tenant, source generation, partition and contiguous sequence across all consumer epochs. Bind ${change} to a payload digest. Use the epoch only to fence writes.`,
    invariant: `A checkpoint through n means every change through n is durable at ${sink}. A key reused with a different payload halts the partition.`,
    recovery: `Read the committed cursor and inspect the destination receipt before advancing. For uncertain external writes reconcile the original intent explicitly. Rebuild from an agreed snapshot if ${source} cannot fill a gap. Never reset the cursor to the latest offset.`,
    reference: example("InboxMachine", "The reducer models one immutable item under a live epoch. Supply the ordered source, fenced sink, durable receipts and explicit reconciliation of an uncertain write.", "apps/demo/tests/domains/replication_tests.blood", "apps/demo/tests/domains/replication_tests.blood", "InboxMachine"),
    ...chart("Reading", ["Applied","Blocked"], [
      ["Reading","Next","Next contiguous item under current epoch, with no prior intent or receipt","Writing",`Atomically persist one intent for ${change} and the Writing state.`],
      ["Reading","Resume","Next contiguous item matches an existing pending intent under the current fence","Writing","Resume the saved intent without creating a new one. Respect existing leases."],
      ["Reading","Recover","Next contiguous item matches an unresolved dispatch","Checking","Inspect the original intent. Await a live lease or recover an expired one before reconciling."],
      ["Reading","Recorded","Next contiguous item has a matching durable receipt and succeeded intent under verified ownership","Applied","Commit the missing checkpoint under the current fence without another write."],
      ["Reading","Future","A predecessor is missing","Gap","Hold this item without acknowledging past the gap."],
      ["Gap","Filled","Predecessors committed and cursor reloaded","Reading","Re-evaluate the buffered item."],
      ["Gap","Pruned","Missing history is unavailable","Blocked","Request a consistent snapshot."],
      ["Reading","Old","Earlier offset with identical durable receipt","Applied","Acknowledge the replay without writing."],
      ["Reading","Conflict","Known sequence with changed content","Blocked","Quarantine the conflicting payload."],
      ["Writing","Committed","Matching durable receipt and live fence","Applied","Advance the cursor before acknowledging the input."],
      ["Writing","Crash","Destination outcome unknown","Checking","Park pending explicit reconciliation."],
      ["Checking","Found","Matching receipt explicitly reconciled and ownership verified","Applied","Commit the cursor without another write."],
      ["Checking","Unclear","Evidence unresolved","Checking","Retain the old cursor and escalate."],
      ["Checking","ConfirmedNotExecuted","Live owner explicitly reconciles proof of non-execution with no possible late commit","Writing","Use the original pending intent and the current consumer fence."],
      ...(["Writing","Checking"] as const).flatMap((s): Edge[] => [
        [s,"Failed",s === "Writing" ? "Definitive terminal sink refusal" : "Explicitly reconciled terminal failure","Blocked","Preserve the last valid checkpoint and escalate."],
        [s,"Fenced","Consumer superseded","Blocked","Stop this worker. The new owner must check receipts."],
      ]),
    ], [
      ["Contiguous write","Next Committed","Applied",`Advance only after ${sink} confirms the write.`],
      ["Restart before dispatch","Resume Committed","Applied","Reuse the pending intent and write once."],
      ["Rebalance during dispatch","Recover Unclear","Checking","A new epoch cannot authorise a duplicate write."],
      ["Restart before checkpoint","Recorded","Applied","Advance past the verified receipt with zero additional sink calls."],
      ["Out of order","Future Filled Next Committed","Applied","Recover predecessors first."],
      ["Retention gap","Future Pruned","Blocked","Keep the last valid checkpoint."],
      ["Replayed input","Old","Applied","Acknowledge without another write."],
      ["Sequence collision","Conflict","Blocked","No overwrite under the old key."],
      ["Crash after write","Next Crash Found","Applied",`Recover the existing ${sink} receipt.`],
      ["No receipt yet","Next Crash Unclear","Checking","Neither resend nor acknowledge."],
      ["Proved absence","Next Crash ConfirmedNotExecuted Committed","Applied","Resume under the same key and acknowledge only after commit."],
      ["Refused output","Next Failed","Blocked","Do not skip the failed position."],
      ["Confirmed refusal","Next Crash Failed","Blocked","Never acknowledge a failed sink write."],
      ["Ownership lost during lookup","Next Crash Fenced","Blocked","The former owner cannot advance the checkpoint."],
      ["Rebalance","Next Fenced","Blocked","A stale writer cannot commit an offset."],
    ]),
  };
}

export function batch(title: string, children: string, output: string, condition: string): Design {
  return {
    title, pattern: "Fan-out and convergence",
    summary: `Assemble ${output} from ${children} only when ${condition}.`,
    keywords: "batch barrier fan out fan in partial failure child workflow retry dead letter DLQ merge parallel",
    owner: `The parent owns an immutable manifest of ${children}. Each child owns its result. Only the parent may release ${output}.`,
    identity: "Partition by tenant, run ID and manifest revision. Use one child ID per expected item. Pin the input version and retain output digests across retries.",
    invariant: `Require one verified success per manifest member and check that ${condition}. Counts alone cannot establish membership. Any unresolved child blocks release.`,
    recovery: "Reload the manifest and barrier. Check for missing children after partial launch. Resume only absent submissions by stable ID. Reconcile unknown effects before replay. A dead letter needs explicit replay after diagnosis. Keep successful siblings immutable.",
    reference: example("BatchParentMachine","Add manifest membership and domain validation. The simulation demonstrates barrier convergence and child replay.","packages/sim-core/flows/batch.blood","packages/sim-core/tests/flows_e2e_tests.blood","batch etl e2e"),
    ...chart("Planned", ["Released","Review"], [
      ["Planned","Start","Non-empty frozen manifest","Gathering",`Attach the barrier and record work for ${children}.`],
      ["Planned","Empty","No expected members","Review","Do not treat zero results as success."],
      ["Gathering","Result","New verified child, more expected","Gathering","Record one success."],
      ["Gathering","Duplicate","Same child and digest","Gathering","Acknowledge without incrementing."],
      ["Gathering","Conflict","Changed result or unexpected child","Review","Freeze output and retain evidence."],
      ["Gathering","Failed","Manifest member reports a terminal failure","Review","Retain successful results. A failed child cannot be replayed as a dead letter."],
      ["Gathering","DeadLetter","A member exhausted known retries","Paused","Preserve completed work and raise a case."],
      ["Paused","Replay","Operator authorises replay of the identified dead letter with its original payload","Gathering","Replay just the failed child. Fold in buffered receipts."],
      ["Gathering","Complete","All expected members have succeeded","Validating","Seal the result set."],
      ["Validating","Pass",condition,"Released",`Publish a single pointer to ${output}.`],
      ["Validating","Fail","Aggregate check failed","Review","Keep the previous output visible."],
    ], [
      ["Single member","Start Complete Pass","Released",`One complete ${output} is visible.`],
      ["Empty input","Empty","Review","No empty publication."],
      ["Partial results","Start Result","Gathering","Withhold publication."],
      ["Duplicate report","Start Result Duplicate","Gathering","Count the child once."],
      ["Changed result","Start Result Conflict","Review","Keep both digests for investigation."],
      ["Terminal failure","Start Failed","Review","Review the failure and withhold the output."],
      ["Exhausted child","Start DeadLetter","Paused","No automatic release or replay."],
      ["Selective replay","Start Result DeadLetter Replay Complete Pass","Released","Keep prior successes and publish once."],
      ["Aggregate mismatch","Start Complete Fail","Review",`Withhold ${output} even though children succeeded.`],
    ]),
  };
}

export function handoff(title: string, resource: string, outgoing: string, incoming: string): Design {
  return {
    title, pattern: "Fenced handover",
    summary: `Move authority over ${resource} from ${outgoing} to ${incoming} without overlapping writers.`,
    keywords: "lease fencing failover primary ownership leader election split brain epoch migration partition",
    owner: `A strongly consistent ownership registry serialises the transfer. Both ${outgoing} and ${incoming} must write through a gate that checks the current epoch on every commit.`,
    identity: `Key by tenant, ${resource} ID and handover ID. Persist the old epoch, proposed successor, final committed cursor and receipt from the write gate.`,
    invariant: `At most one epoch may change ${resource}. A network partition or lease expiry alone never grants write authority.`,
    recovery: "Read back the authoritative epoch and cursor after a lost reply. Keep both writers blocked if ownership is ambiguous. A reversal needs a fresh epoch. Flatline worker leases cannot fence an external database on their own.",
    reference: example("GateMachine", "This example fences a proposal and sealed cursor before enabling the next epoch. Supply the shared gate, durable drain and authenticated grant receipts.", "apps/demo/tests/domains/coordination_tests.blood", "apps/demo/tests/domains/coordination_tests.blood", "GateMachine"),
    ...chart("Owned", ["Transferred","Aborted"], [
      ["Owned","Propose","Expected owner and epoch match","Draining",`Stop admitting new work at ${outgoing}.`],
      ["Owned","Stale","Expected epoch changed","Aborted","Reject the obsolete proposal."],
      ["Draining","Busy","Unresolved operations remain","Draining","Reconcile outstanding effects before advancing."],
      ["Draining","Cancel","Original owner and epoch still live with no seal or transfer initiated","Aborted","Resume the original writer."],
      ["Draining","Seal","Drain complete and write gate atomically closes old epoch","Sealed","Capture the final cursor at the gate."],
      ["Sealed","Partition","Cannot establish successor readiness","Sealed","Keep writes disabled."],
      ["Sealed","CaughtUp","Target verified through the sealed cursor","Switching",`Request conditional ownership for ${incoming} at the next epoch.`],
      ["Switching","Lost","Gate response missing","Checking","Park the request and inspect the gate."],
      ["Checking","Unknown","Read-back inconclusive","Checking","Keep both clients paused."],
      ["Checking","Verified","Current gate epoch, proposal and successor explicitly reconciled as committed","Transferred","Enable only the new owner."],
      ["Checking","ConfirmedNotExecuted","Explicit non-execution with no late grant possible, gate still sealed and target ready","Switching","Resume the same conditional grant intent. Never reactivate the sealed epoch."],
      ["Switching","Granted","Gate confirms the current proposal, successor and epoch","Transferred","Enable the fenced successor."],
    ], [
      ["Transfer","Propose Seal CaughtUp Granted","Transferred",`Only ${incoming} has the new epoch.`],
      ["Stale proposal","Stale","Aborted","Do not freeze the current owner."],
      ["Outstanding work","Propose Busy","Draining","No new owner while effects are unresolved."],
      ["Cancelled drain","Propose Cancel","Aborted",`Retain ${outgoing} as writer.`],
      ["Target offline","Propose Seal Partition","Sealed","No writer can use the previous epoch."],
      ["Recovered target","Propose Seal Partition CaughtUp Granted","Transferred","Verify the sealed cursor before enabling writes."],
      ["Lost grant","Propose Seal CaughtUp Lost Verified","Transferred","Read the existing grant without repeating it."],
      ["Grant never ran","Propose Seal CaughtUp Lost ConfirmedNotExecuted Granted","Transferred","Reconcile before resuming the same proposal under the seal."],
      ["Split network","Propose Seal CaughtUp Lost Unknown","Checking","No unilateral failback."],
    ]),
  };
}

export function version(title: string, subject: string, destination: string, revoked: string): Design {
  return {
    title, pattern: "Version fence",
    summary: `Keep an old ${subject} update from restoring ${revoked} at ${destination}.`,
    keywords: "tombstone cache invalidation revocation delete stale publish replication late delivery outbox",
    owner: `One source sequences complete snapshots per ${subject}. The destination, ${destination}, stores a version fence with each visible value or tombstone.`,
    identity: "Key by tenant, entity ID, source generation and revision. Store a digest of the operation and payload. Never reset sequence numbers within a generation. Pin the authoritative generation before processing any event. Reject retired generations even if their sequence is higher.",
    invariant: `Visibility follows the highest accepted version. Withdrawal hides ${revoked} and keeps its fence. A later release requires fresh authority and a newer complete snapshot.`,
    recovery: "On generation change, fence old writers and install a verified baseline including deletion fences before admitting replay. Apply the value and watermark atomically. Retain tombstones until every stale replay source is retired. Use a synchronous authority check when stale reads are unacceptable.",
    reference: example("RevisionFenceMachine", "The reducer pins a source generation and gates restoration on fresh authority. Supply the authoritative sequencer, visible value and atomic publication.", "apps/demo/tests/domains/replication_tests.blood", "apps/demo/tests/domains/replication_tests.blood", "RevisionFenceMachine"),
    ...chart("Empty", ["Review"], [
      ["Empty","Publish","Authorised snapshot","Visible",`Install the ${subject} and its version atomically.`],
      ["Empty","Withdraw","Valid deletion arrives first","Hidden","Write a tombstone even without a visible value."],
      ["Visible","Withdraw","Newer authoritative deletion","Hidden",`Remove ${revoked} and advance the fence.`],
      ["Hidden","Restore","Newer snapshot and fresh authority","Visible","Replace tombstone with the new version."],
      ["Visible","Update","Newer authorised snapshot","Visible","Advance the version and value together."],
      ...(["Visible","Hidden"] as const).flatMap((s): Edge[] => [
        [s,"Stale","Lower version",s,"Ignore the superseded operation."],
        [s,"Duplicate","Equal version and digest",s,"Acknowledge without changing visibility."],
        [s,"Conflict","Equal version with different digest","Review","Suspend serving this record and quarantine both payloads."],
      ]),
      ["Hidden","Withdraw","Higher deletion version","Hidden","Advance the fence without restoring visibility."],
    ], [
      ["Initial release","Publish","Visible",`Serve the authorised version at ${destination}.`],
      ["Withdrawal","Publish Withdraw","Hidden",`Stop serving ${revoked}.`],
      ["Publish arrives late","Withdraw Stale","Hidden","Preserve the deletion fence."],
      ["Withdrawal arrives late","Publish Update Stale","Visible","Preserve the newer authorised value."],
      ["Repeated deletion","Withdraw Duplicate","Hidden","No version change."],
      ["New deletion","Withdraw Withdraw","Hidden","Keep the higher fence."],
      ["Conflicting publish","Publish Conflict","Review","Hide the disputed value."],
      ["Disputed withdrawal","Withdraw Conflict","Review","Do not restore a disputed record."],
      ["Fresh authorisation","Withdraw Restore Duplicate","Visible","Expose the replacement exactly once."],
    ]),
  };
}
