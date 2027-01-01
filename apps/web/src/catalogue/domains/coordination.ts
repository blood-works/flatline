import { chart, example, type Design } from "../protocols.ts";
import { sector } from "./sector.ts";
import type { Workflow } from "../types.ts";

// One durable hold at a time. The authority must serialise commit and release
// against the same hold token. A time-limited quote alone cannot implement this.
function saga(title: string, key: string, resource: string, condition: string, proof: string): Design {
  return {
    title, pattern: "Compensating saga",
    summary: `Reserve ${resource}. Commit only after ${condition}. Release the hold on definitive refusal.`,
    keywords: "saga hold rollback compensate unwind failed release unknown outcome lost confirmation reconcile_intent",
    owner: `The coordinator owns the decision. One allocation service serialises holds, commitments and releases for ${resource}. Require durable holds and mutually exclusive final operations on each token.`,
    identity: `Bind tenant, ${key} and payload digest to one saga. Persist the hold token and use distinct intent keys for reserve, commit and release. Correlate replies to the step, token and current attempt.`,
    invariant: `A hold can become either committed or released once. Preserve it while the commitment is uncertain. Require ${proof} before declaring success. Never release a committed allocation as compensation.`,
    recovery: "Inspect the allocation journal for the exact step. Use explicit reconcile_intent with authoritative evidence. ConfirmedNotExecuted reopens that step only if a late commit is impossible. If evidence conflicts, freeze the saga. Escalate a failed release with the token and reason. A cancellation after commitment needs a separate business operation.",
    reference: example("SagaTracker", "The tracker orders compensation of confirmed steps. Implement token fencing, adapter receipts and uncertain outcome handling at the durable workflow boundary.", "packages/patterns/saga.blood", "packages/patterns/tests/unit/saga_unit_tests.blood", "SagaTracker executes exact LIFO"),
    ...chart("Open", ["Committed", "Refused", "Released", "Escalated"], [
      ["Open", "Request", `New ${key} and valid quantity`, "Reserving", `Record one hold intent for ${resource}.`],
      ["Reserving", "Held", "Current hold receipt and exclusive token", "Held", "Record the completed step and token before checking eligibility."],
      ["Reserving", "Denied", "Definitive refusal without a hold", "Refused", "Stop without compensation."],
      ["Reserving", "Lost", "Hold outcome unknown", "CheckingHold", "Retain the reserve key. Do not request another hold."],
      ["CheckingHold", "Found", "Explicitly reconciled active hold", "Held", "Adopt the original token."],
      ["CheckingHold", "Failed", "Explicitly reconciled final failure", "Refused", "Close without issuing a release."],
      ["CheckingHold", "Absent", "Explicitly confirmed non-execution with no late effect possible", "Reserving", "Allow the same reserve intent under a fresh attempt."],
      ["Held", "Eligible", condition, "Committing", "Persist one conditional commitment against the active token."],
      ["Held", "Invalid", "Eligibility refused or withdrawn before commit intent", "Releasing", "Begin compensation of the confirmed hold."],
      ["Held", "Duplicate", "Same token and hold receipt", "Held", "Ignore the duplicate confirmation."],
      ["Committing", "Accepted", `Current attempt with ${proof}`, "Committed", "Record the final allocation and close the saga."],
      ["Committing", "Rejected", "Final refusal and the hold is still active", "Releasing", "Record the refusal and issue a conditional release."],
      ["Committing", "Lost", "Commit reply missing or lease expired", "CheckingCommit", "Block both release and resubmission."],
      ["CheckingCommit", "Unclear", "Evidence missing or inconsistent", "CheckingCommit", "Escalate the investigation without changing the hold."],
      ["CheckingCommit", "Found", `Explicitly reconciled success with ${proof}`, "Committed", "Adopt the original receipt without compensation."],
      ["CheckingCommit", "Failed", "Explicitly reconciled refusal with live hold", "Releasing", "Compensate once using the original token."],
      ["CheckingCommit", "Absent", "Confirmed non-execution, old attempt fenced and eligibility still valid", "Committing", "After explicit reconciliation reuse the same commit intent."],
      ["Releasing", "Freed", "Matching release receipt", "Released", "Record the completed compensation."],
      ["Releasing", "Failed", "Definitive release failure", "Escalated", "Preserve the outstanding token for manual resolution."],
      ["Releasing", "Lost", "Release outcome unknown", "CheckingRelease", "Hold the case open without sending a second release."],
      ["CheckingRelease", "Found", "Explicitly reconciled release receipt", "Released", "Retain the original receipt without another release."],
      ["CheckingRelease", "Absent", "Confirmed non-execution, old attempt fenced and hold active", "Releasing", "Explicitly reconcile before resuming the original release."],
      ["CheckingRelease", "Failed", "Explicitly reconciled final release failure", "Escalated", "Record the unresolved allocation and stop."],
    ], [
      ["Allocation", "Request Held Eligible Accepted", "Committed", `Keep ${proof} and issue no release.`],
      ["Refused hold", "Request Denied", "Refused", "No release without a confirmed hold."],
      ["Duplicate confirmation", "Request Held Duplicate Invalid Freed", "Released", "Compensate only one confirmed step."],
      ["Recovered hold", "Request Lost Found Eligible Accepted", "Committed", "Use the existing token. Do not reserve twice."],
      ["Lost denial", "Request Lost Failed", "Refused", "No token to compensate."],
      ["Hold never executed", "Request Lost Absent Held Invalid Freed", "Released", "Reuse the reserve key and release one hold."],
      ["Lost commitment", "Request Held Eligible Lost Unclear", "CheckingCommit", `Do not return ${resource} to the pool.`],
      ["Recovered commitment", "Request Held Eligible Lost Found", "Committed", "Keep the allocation. No compensation."],
      ["Confirmed refusal", "Request Held Eligible Lost Failed Freed", "Released", "Release only after authoritative refusal."],
      ["Fenced commit", "Request Held Eligible Lost Absent Accepted", "Committed", "One successful commitment under a fresh attempt."],
      ["Failed compensation", "Request Held Eligible Rejected Failed", "Escalated", "Keep the unresolved hold visible."],
      ["Lost release", "Request Held Invalid Lost Found", "Released", "Recover the release receipt without freeing twice."],
      ["Unexecuted release", "Request Held Invalid Lost Absent Freed", "Released", "One effective release against the original token."],
      ["Failed release confirmed", "Request Held Invalid Lost Failed", "Escalated", "No automated release loop."],
    ]),
  };
}

// The receiver commits an inbox claim, its local effect and a returnable receipt
// together. A transport acknowledgement can precede that transaction.
function outbox(title: string, change: string, receiver: string, effect: string, proof: string): Design {
  return {
    title, pattern: "Transactional outbox",
    summary: `Deliver ${change} to ${receiver}. Close delivery only when the recipient records ${proof}.`,
    keywords: "transactional outbox inbox signal message deduplication acknowledgement receipt at least once delivery relay broker",
    owner: `The source owns ${change} and commits its outbox intent in the same transaction. The receiver, ${receiver}, owns ${effect}. It commits an inbox claim, local effect and receipt atomically. Further external work needs its own intent.`,
    identity: `Bind the message ID to tenant, producer, aggregate, revision, event index and recipient. Persist the payload digest. Authenticate the receiver and match ${proof}, message ID and digest to the expected destination. Keep receipts for the entire replay horizon.`,
    invariant: `No published event without a committed source change. A replay may read the first receipt but cannot duplicate ${effect}. A broker acknowledgement alone cannot prove application. Use independent events or enforce per-aggregate ordering separately.`,
    recovery: `Recover expired in-flight deliveries as UnknownOutcome. Query ${receiver} by message ID. Explicitly reconcile the original intent only on authoritative evidence. A missing receipt cannot rule out delayed delivery. Keep the outbox record through reconciliation and quarantine conflicts without undoing the source change.`,
    reference: example("OutboxMachine", "The reducer checks receipt identity and attempt fencing. Implement transactional intent persistence, receiver deduplication and authenticated acknowledgement in the adapters.", "apps/demo/tests/domains/coordination_tests.blood", "apps/demo/tests/domains/coordination_tests.blood", "OutboxMachine"),
    ...chart("Draft", ["Delivered", "Quarantined", "Aborted"], [
      ["Draft", "Commit", "Source revision matches and message ID is fresh", "Queued", `Persist ${change} and one delivery intent atomically.`],
      ["Draft", "Rollback", "Source transaction failed", "Aborted", "Expose neither change nor message."],
      ["Queued", "Replay", "Original source event with identical payload", "Queued", "Read the saved intent without publishing a second event."],
      ["Queued", "Claim", "Current relay owns the fenced attempt", "Sending", `Send the stored envelope to ${receiver}.`],
      ["Sending", "Accepted", "Transport accepted the message", "Sending", "Wait for an application receipt within the lease."],
      ["Sending", "Applied", `Authentic matching receipt for ${proof} and current attempt`, "Delivered", "Record recipient commit evidence and complete the intent."],
      ["Sending", "Duplicate", "Existing inbox claim and matching original receipt under the current attempt", "Delivered", `Read the original receipt without duplicating ${effect}.`],
      ["Sending", "Refused", "Authenticated final rejection with no application", "Quarantined", "Retain the committed source event and rejection for repair."],
      ["Sending", "Stale", "Superseded relay attempt", "Sending", "Reject the stale completion without changing ownership."],
      ["Sending", "Lost", "Relay failed, lease expired or receipt cannot be trusted", "Checking", "Mark the uncertain intent and hold further dispatch."],
      ["Checking", "Verified", `Explicitly reconciled durable receipt for ${proof}`, "Delivered", "Retain the original application receipt."],
      ["Checking", "Unknown", "Missing, lagging or contradictory evidence", "Checking", "Escalate while keeping the intent parked."],
      ["Checking", "Conflict", "Receiver confirms the same ID with a different digest", "Quarantined", "Isolate both records. Keep any unresolved intent parked."],
      ["Checking", "Rejected", "Explicitly reconciled definitive receiver refusal", "Quarantined", "Keep the refusal and source record together."],
      ["Checking", "Absent", "Explicit proof of non-execution and no queued or late delivery possible", "Queued", "Reconcile as not executed. Preserve the message ID and original intent."],
    ], [
      ["Recipient commit", "Commit Claim Applied", "Delivered", `Keep ${proof} and one application receipt.`],
      ["Transaction abort", "Rollback", "Aborted", "No orphan event reaches the relay."],
      ["Intake replay", "Commit Replay Claim Duplicate", "Delivered", `Only one durable instance of ${effect}.`],
      ["Broker confirmation only", "Commit Claim Accepted Lost Unknown", "Checking", "Do not report successful application or resend."],
      ["Lost receipt", "Commit Claim Lost Verified", "Delivered", "Recover the recipient receipt without a second application."],
      ["Final refusal", "Commit Claim Refused", "Quarantined", "Keep the source revision committed."],
      ["Corrupt replay", "Commit Claim Lost Conflict", "Quarantined", "No automatic overwrite or replacement envelope."],
      ["Recovered refusal", "Commit Claim Lost Rejected", "Quarantined", "Require a repair decision without dropping the event."],
      ["Old worker", "Commit Claim Lost Absent Claim Stale Applied", "Delivered", "Only the current lease may record completion."],
    ]),
  };
}

export const coordination: Workflow[] = [
  ...sector("manufacturing", "Manufacturing", {
    "production-kit-commitment": saga("Production kit commitment", "build and kit line", "matched component sets", "the released work order confirms the kit revision", "the kit allocation receipt naming the build and lot"),
    "inspection-hold-notification": outbox("Inspection hold notification", "a failed inspection", "the quality case service", "an investigation case", "a case number tied to the inspected lot"),
  }),
  ...sector("automotive", "Automotive", {
    "workshop-lift-assignment": saga("Workshop lift assignment", "repair order and appointment", "a compatible lift slot", "the technician roster confirms coverage", "the workshop booking naming the lift and time"),
    "vehicle-sale-handover": outbox("Vehicle sale handover", "a completed vehicle sale", "the dealer service desk", "a customer handover task", "the task ID linked to the vehicle and sale"),
  }),
  ...sector("wholesale", "Wholesale", {
    "preorder-stock-commitment": saga("Preorder stock commitment", "buyer preorder line", "units from a confirmed inbound shipment", "the buyer accepts the revised arrival date", "the allocation against the purchase order line"),
    "supplier-shortage-claim": outbox("Supplier shortage claim", "a signed shortage report", "the supplier disputes service", "a shortage claim", "a claim ID for the delivery and missing quantity"),
  }),
  ...sector("logistics", "Logistics", {
    "return-journey-booking": saga("Return journey booking", "return consignment and leg", "backhaul pallet space", "the collection site accepts the loading window", "the confirmed return booking and load reference"),
    "damaged-freight-referral": outbox("Damaged freight referral", "a damage observation", "the freight claims desk", "a damage assessment task", "the assessment ID with the incident and evidence digest"),
  }),
  ...sector("construction", "Construction", {
    "crane-hire-commitment": saga("Crane hire commitment", "site lift package and hire date", "a hire fleet slot", "the site confirms access for that delivery", "the hire contract line with the agreed dates"),
    "defect-rectification-referral": outbox("Defect rectification referral", "a signed defect report", "the subcontractor work queue", "a rectification ticket", "the ticket ID with the defect and drawing revision"),
  }),
  ...sector("aviation", "Aviation", {
    "passenger-reaccommodation": saga("Passenger reaccommodation", "disrupted ticket coupon and change request", "a replacement flight seat", "the passenger accepts the alternative flight", "the replacement seat booking for the passenger"),
    "delayed-baggage-tracing": outbox("Delayed baggage tracing", "a missing bag report", "the baggage tracing service", "a tracing file", "the file number and missing tag reference"),
  }),
  ...sector("maritime", "Maritime", {
    "container-equipment-release": saga("Container equipment release", "booking and equipment line", "empty containers at the depot", "the vessel booking confirms the equipment requirement", "the equipment assignment with depot and container numbers"),
    "port-services-request": outbox("Port services request", "a confirmed vessel call", "the port agency desk", "a service coordination file", "the agency file number for the vessel and call"),
  }),
  ...sector("agriculture", "Agriculture", {
    "cooperative-drying-allocation": saga("Cooperative drying allocation", "grower consignment and intake window", "grain dryer capacity", "the intake desk confirms the delivery slot", "the dryer booking with intake ticket and tonnage"),
    "crop-grade-dispute-intake": outbox("Crop grade dispute intake", "a contested grade decision", "the independent grading desk", "a reassessment case", "the case ID linked to the sealed sample"),
  }),
  ...sector("energy", "Energy", {
    "meter-replacement-crew-booking": saga("Meter replacement crew booking", "exchange order and service date", "a field appointment", "the occupant confirms site access", "the confirmed crew visit for the supply point"),
    "reading-anomaly-referral": outbox("Reading anomaly referral", "a flagged meter interval", "the metering exception queue", "a reading investigation", "the investigation ID for the meter and interval"),
  }),
  ...sector("water", "Water utilities", {
    "inspection-equipment-booking": saga("Inspection equipment booking", "survey and equipment request", "a camera kit for the survey day", "the survey crew accepts the appointment", "the kit booking with asset serial and survey date"),
    "supply-interruption-case-intake": outbox("Supply interruption case intake", "a customer interruption report", "the incident triage service", "a triage record", "the triage ID and originating report reference"),
  }),
  ...sector("retail", "Retail", {
    "exchange-item-commitment": saga("Exchange item commitment", "return line and exchange request", "replacement stock", "the returns desk confirms the original item was accepted", "the replacement allocation with return ID and SKU"),
    "loyalty-purchase-delivery": outbox("Loyalty purchase delivery", "a completed checkout", "the loyalty ledger", "a purchase accrual entry", "the points journal reference and eligible spend"),
  }),
  ...sector("documents", "Documents", {
    "archive-box-placement": saga("Archive box placement", "archive transfer and box barcode", "a vault shelf position", "the records team accepts the transfer manifest", "the assigned shelf location for that box"),
    "signed-copy-registration": outbox("Signed copy registration", "a completed signing event", "the records register", "a signed document entry", "the registration number and signed file digest"),
  }),
];
