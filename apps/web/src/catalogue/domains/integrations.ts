import type { Workflow } from "../types.ts";

function reducer(symbol: string, scope: string): Workflow["reference"] {
  const file = "apps/demo/tests/domains/integration_tests.blood";
  return { file, test: file, symbol, command: `blood --frozen test ${file} -k ${symbol}`,
    scope: "Pure transitions with synthetic evidence. " + scope };
}

function trace(name: string, events: string, end: string, expect: string) {
  return { name, events: events.split(" "), end, expect };
}

export const integrations: Workflow[] = [
  {
    id: "integrations.stripe-webhook-catchup", title: "Stripe webhook outage catch-up",
    industry: "API synchronisation", pattern: "Shared event inbox",
    summary: "Merge Stripe event backfill and live webhook retries into a single durable processing claim per destination.",
    keywords: "payments Stripe webhook backfill delivery_success ending_before automatic retry deduplication inbox outbox missed events",
    source: {
      publisher: "Stripe", title: "Manage webhook endpoints",
      url: "https://docs.stripe.com/events/manage-webhook-endpoints",
      section: "Process undelivered events, List webhook events and Respond to automatic retries",
      rule: "The Events API lists up to 30 days of events. delivery_success=false means at least one endpoint failed. Manual processing leaves automatic retries active.",
      boundary: "One event for one destination. The inbox, canonical comparison, acknowledgement after durable enqueue and business effect key are application choices.",
    },
    owner: "Stripe owns event history. The receiver serialises both ingestion paths against the same inbox row and commits its work item in that transaction.",
    identity: "Pin account, live or test mode, destination and event ID. Verify live signatures over the raw body. Scope authenticated API results to subscribed types. Compare canonical event content at a pinned schema version.",
    invariant: "At most one work item per inbox key. Reply 2xx only after durable capture. Different event IDs can describe the same effect, so enforce a separate business key at application time.",
    recovery: "Start with ending_before set to the last event before the outage and auto-paginate in chronological order. Advance only over committed captures. Reconcile provider resources for older gaps. Resolve uncertain downstream effects explicitly before Commit.",
    initial: "Missing", terminals: ["Conflict"],
    edges: [
      ["Missing", "Webhook", "Verified delivery for this key", "Queued", "Insert the inbox row and work item together, then acknowledge."],
      ["Missing", "Backfill", "Authenticated matching Events API record", "Queued", "Capture once without a webhook response."],
      ["Queued", "Commit", "Claim and effect receipt match the stored digest", "Applied", "Persist the application receipt."],
      ...["Queued", "Applied"].flatMap((from): Workflow["edges"] => [
        [from, "Retry", "Verified live delivery matches stored content", from, "Acknowledge without enqueueing."],
        [from, "Rescan", "Backfill matches stored content", from, "Keep the existing claim."],
        [from, "Mismatch", "Trusted record has conflicting canonical content", "Conflict", "Preserve receipts and hold the key for investigation."],
      ]),
    ],
    scenarios: [
      trace("Live delivery wins", "Webhook Rescan Retry Commit Retry Rescan", "Applied", "One application despite both delivery paths repeating."),
      trace("Backfill wins", "Backfill Retry Commit Mismatch", "Conflict", "Keep the applied receipt and withhold a second effect."),
      trace("Conflict before work", "Backfill Mismatch", "Conflict", "Freeze pending work and investigate."),
    ],
    reference: reducer("StripeInbox", "Webhook includes signature validity. Backfill assumes an authenticated response. A number stands for canonical content. Applied retains the deduplication record."),
  },
  {
    id: "integrations.github-webhook-repair", title: "GitHub failed webhook redelivery",
    industry: "API synchronisation", pattern: "Delivery repair",
    summary: "Recover a failed GitHub webhook by checking the receiver inbox before scheduling a single redelivery and awaiting a durable receipt.",
    keywords: "software developer tools GitHub REST hook redelivery failure scheduled job repository delivery history receiver deduplication",
    source: {
      publisher: "GitHub", title: "Handling failed webhook deliveries",
      url: "https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries",
      section: "Handling delivery failures",
      rule: "GitHub does not automatically redeliver failed webhooks. A scheduled process can inspect deliveries and request redelivery through the REST API.",
      boundary: "One original failed delivery. A single repair budget, proof of receiver deduplication and an independent inbox receipt are local requirements.",
    },
    owner: "A repair worker owns the redelivery request. The receiving service alone can attest that it durably captured the original event.",
    identity: "Bind installation, hook, original delivery ID, event action and verified payload. Link redelivery attempts to the original case. Claim it once across overlapping scans.",
    invariant: "HTTP acceptance of a redelivery cannot close the case. Send at most one request and require receiver deduplication across original and redelivered events.",
    recovery: "Scan with overlap and inspect prior attempts before dispatch. If the response is lost, reconcile the command against delivery history. A receiver receipt can close the delivery gap while an uncertain command remains separately parked for explicit resolution.",
    initial: "Failed", terminals: ["Recovered", "Escalated"],
    edges: [
      ["Failed", "Request", "No receipt or pending repair and receiver deduplicates", "Requesting", "Commit a unique redelivery intent."],
      ["Requesting", "Accepted", "Redelivery request accepted", "Waiting", "Observe receiver without another request."],
      ["Requesting", "Lost", "Command result unknown", "Checking", "Park command and inspect attempt history."],
      ["Checking", "Unclear", "No conclusive attempt evidence", "Checking", "Keep the dispatch blocked."],
      ["Checking", "Verified", "Matching attempt explicitly reconciled", "Waiting", "Wait for durable capture."],
      ...["Failed", "Requesting", "Checking", "Waiting"].flatMap((from): Workflow["edges"] => [
        [from, "Receipt", "Matching durable receiver record", "Recovered", "Close delivery gap and retain separate command evidence."],
        [from, "Exhausted", "Repair unsafe or deadline reached without receipt", "Escalated", "Assign investigation without another automatic resend."],
      ]),
    ],
    scenarios: [
      trace("Original captured", "Receipt", "Recovered", "Skip redelivery entirely."),
      trace("Unsafe receiver", "Exhausted", "Escalated", "No duplicate exposure."),
      trace("Concurrent receipt", "Request Receipt", "Recovered", "Do not request again."),
      trace("Command deadline", "Request Exhausted", "Escalated", "Preserve the outstanding intent."),
      trace("Missing response", "Request Lost Unclear Verified Receipt", "Recovered", "One request despite the missing acknowledgement."),
      trace("Late capture", "Request Lost Receipt", "Recovered", "Retain uncertain dispatch evidence separately."),
      trace("Ambiguous history", "Request Lost Exhausted", "Escalated", "Leave dispatch blocked."),
      trace("Unconfirmed capture", "Request Accepted Exhausted", "Escalated", "Acceptance alone never closes the gap."),
    ],
    reference: reducer("GithubRepair", "Request carries the receiver safety check. Receipt is independent of Accepted. History correlation and explicit command reconciliation belong to the adapter."),
  },
  {
    id: "integrations.xero-webhook-recovery", title: "Xero webhook subscription recovery",
    industry: "API synchronisation", pattern: "Subscription revalidation",
    summary: "Revalidate a disabled Xero webhook, then prove coverage for every connected organisation before declaring recovery.",
    keywords: "accounting bookkeeping Xero invoice contacts webhook tenant intent to receive replay disabled retry signature",
    source: {
      publisher: "Xero", title: "Webhooks",
      url: "https://developer.xero.com/documentation/guides/webhooks/overview",
      section: "Intent to receive and webhook subscription statuses",
      rule: "Answer valid probes with 2xx and invalid signatures with 401. Re-enable a disabled subscription through validation. Xero retains events in retry or disabled status for up to 31 days.",
      boundary: "This outage model treats uncertain retention as a rebuild. Organisation reconciliation and the recovery barrier are local safeguards.",
    },
    owner: "Xero owns subscription status. The integration operator re-enables the app webhook. Each organisation worker attests to its own resource coverage.",
    identity: "Pin app, endpoint, outage revision and a snapshot of connected tenant IDs. Validate the signature over raw bytes and partition event work by tenant, resource and change identity.",
    invariant: "A successful probe never applies accounting data. Healthy delivery alone cannot mark projections current. Include every tenant in the recovery set or explicitly resolve changed access.",
    recovery: "Reply within five seconds after durable capture of ordinary deliveries. Keep live events during replay or rebuild. Compare affected resources against authoritative reads and drain buffered changes through the reconciliation cutoff before closing.",
    initial: "Retry", terminals: ["Current"],
    edges: [
      ...["Retry", "Validating", "Replaying", "Rebuilding"].map((from): Workflow["edges"][number] =>
        [from, "Disabled", "Current subscription status is disabled", "Disabled", "Alert the operator and invalidate incomplete coverage."]),
      ["Disabled", "Reenabled", "Operator initiated reactivation", "Validating", "Await intent probes."],
      ["Validating", "Valid", "Valid probe signature", "Validating", "Reply 204 without business work."],
      ["Validating", "Invalid", "Invalid probe signature", "Validating", "Reply 401 without business work."],
      ...["Retry", "Validating"].flatMap((from): Workflow["edges"] => [
        [from, "Replay", "Healthy with outage inside retention", "Replaying", "Compare replay with tenant projections."],
        [from, "Gap", "Healthy but coverage outside retention or uncertain", "Rebuilding", "Schedule authoritative resource reads."],
      ]),
      ["Replaying", "Mismatch", "Reconciliation reveals missing changes", "Rebuilding", "Rebuild affected tenant projections."],
      ["Replaying", "Checked", "Every tenant verified through cutoff", "Current", "Close the replay barrier."],
      ["Rebuilding", "Restored", "Rebuild and buffered changes verified for all tenants", "Current", "Publish the recovered revision."],
    ],
    scenarios: [
      trace("Short outage", "Replay Checked", "Current", "Avoid a rebuild after full reconciliation."),
      trace("Probe sequence", "Disabled Reenabled Invalid Valid Replay Mismatch Restored", "Current", "Neither probe advances business data. Repair the missing records."),
      trace("Long outage", "Gap Disabled Reenabled Gap Restored", "Current", "Complete fresh reads after reactivation."),
      trace("Repeated disablement", "Replay Disabled Reenabled Disabled", "Disabled", "Invalidate prior incomplete checks and alert again."),
    ],
    reference: reducer("XeroRecovery", "Healthy carries replay eligibility. Checked and Restored summarise durable tenant evidence. HTTP verification and resource reads stay external."),
  },
  {
    id: "integrations.sqs-batch-send", title: "Amazon SQS partial batch send",
    industry: "API synchronisation", pattern: "Per-message send receipts",
    summary: "Account for two independent sends in a single SQS response. Preserve successful message IDs even when the other entry failed.",
    keywords: "cloud messaging Amazon Web Services AWS SQS queue SendMessageBatch partial failure batch errors Successful Failed SenderFault",
    source: {
      publisher: "Amazon Web Services", title: "SendMessageBatch",
      url: "https://docs.aws.amazon.com/AWSSimpleQueueService/latest/APIReference/API_SendMessageBatch.html",
      section: "Request parameters and response elements",
      rule: "A batch contains up to ten entries. A 200 response can contain both successes and failures. Correlate results by request entry ID and retain the MessageId of each success.",
      boundary: "A fixed pair of independent messages illustrates all outcome combinations. FIFO ordering and consumer processing are outside this producer model.",
    },
    owner: "The outbox sender owns a sealed batch manifest and durable per-message outcomes. SQS acceptance only attests to enqueueing.",
    identity: "Bind queue URL and batch attempt to entries 1 and 2. Map each to its own stable business event ID and content digest. Check receipt integrity and keep returned message IDs or error code and SenderFault per entry.",
    invariant: "Never resend a successful entry because a sibling failed. Require a complete, unique partition across both response arrays. Quarantine ambiguous responses while preserving any individual evidence.",
    recovery: "Inspect failures individually. Correct sender faults before authorising new work. Reconcile uncertain sends from retained responses or correlated positive evidence. An empty queue cannot establish non-delivery. Escalate unresolved cases and deduplicate at consumers.",
    initial: "Sending", terminals: ["Accepted", "Review", "Escalated"],
    edges: [
      ["Sending", "Ambiguous", "Lost reply, missing, duplicated or foreign entry ID", "Uncertain", "Hold the attempt and preserve all evidence."],
      ["Uncertain", "Inconclusive", "Cannot establish both outcomes", "Escalated", "Keep both sends fenced for investigation."],
      ...["Sending", "Uncertain"].flatMap((from): Workflow["edges"] => {
        const basis = from === "Sending" ? "Validated response" : "Explicit reconciliation";
        return [
          [from, "Both", basis + " confirms two successful sends", "Accepted", "Store both receipts without inferring consumption."],
          [from, "FirstOnly", basis + " confirms entry 1 and rejects 2", "Review", "Preserve receipt 1 and inspect only failure 2."],
          [from, "SecondOnly", basis + " confirms entry 2 and rejects 1", "Review", "Preserve receipt 2 and inspect only failure 1."],
          [from, "Neither", basis + " confirms two failures", "Review", "Inspect both errors independently."],
        ];
      }),
    ],
    scenarios: [
      trace("Full acceptance", "Both", "Accepted", "Store two message IDs."),
      trace("Second failed", "FirstOnly", "Review", "Inspect only the second message."),
      trace("First failed", "SecondOnly", "Review", "Inspect only the first message."),
      trace("Two failures", "Neither", "Review", "Retain both errors with distinct keys."),
      trace("Recovered receipts", "Ambiguous Both", "Accepted", "Do not replay the batch."),
      trace("First proven", "Ambiguous FirstOnly", "Review", "Only the second entry can need repair."),
      trace("Second proven", "Ambiguous SecondOnly", "Review", "Only the first entry can need repair."),
      trace("Recovered errors", "Ambiguous Neither", "Review", "Record definitive failure for both before review."),
      trace("Missing proof", "Ambiguous Inconclusive", "Escalated", "No automatic repeat of either send."),
    ],
    reference: reducer("SqsPair", "Response carries two ID and success pairs in either order. Lost also covers incomplete replies. Reconciled requires explicit evidence for each item. The adapter persists receipts."),
  },
  {
    id: "integrations.graph-read-throttle", title: "Microsoft Graph throttled read",
    industry: "API synchronisation", pattern: "Retry-After timer",
    summary: "Respect a Graph 429 delay across worker restarts. Fence stale timers and bound the number of requests for one read.",
    keywords: "enterprise Microsoft Graph GET 429 rate limiting throttling retry after exponential backoff idempotency scheduler timer",
    source: {
      publisher: "Microsoft", title: "Microsoft Graph throttling guidance",
      url: "https://learn.microsoft.com/en-us/graph/throttling",
      section: "Best practices to handle throttling",
      rule: "After HTTP 429, delay the next request by the Retry-After interval. Use exponential backoff when the header is absent.",
      boundary: "One safe GET. Three attempts, two and four second fallback delays and manual handling of uncertain dispatches are local policy. This example excludes writes and JSON batches.",
    },
    owner: "A tenant-scoped scheduler owns the timer and retry budget. The reader applies a result only to the matching read generation.",
    identity: "Bind tenant, caller permissions, resource URL, query and read revision. Persist attempt number and absolute due time in seconds. Use a trusted clock and round receipt time up to avoid early execution.",
    invariant: "Only a definitive 429 allows the next read. Consume a matching due timer once with the next intent. A stale callback cannot publish results or consume another attempt.",
    recovery: "Restore the persisted deadline after restart. Honour longer shared throttles as well. Reject malformed delays for review. A lost dispatch outcome needs explicit reconciliation. Do not reuse this policy for non-idempotent mutations.",
    initial: "Requested", terminals: ["Complete", "Stopped"],
    edges: [
      ["Requested", "Throttle", "Matching 429, positive Retry-After, budget and representable deadline", "Cooling", "Persist deadline and schedule a fenced timer."],
      ["Requested", "Fallback", "Matching 429, missing header and valid retry budget and deadline", "Cooling", "Wait two seconds on the first attempt or four on the second."],
      ["Cooling", "Early", "Timer is stale or deadline not reached", "Cooling", "Ignore and preserve the current deadline."],
      ["Cooling", "Due", "Current timer matured with budget remaining", "Requested", "Increment attempt and issue one GET."],
      ["Requested", "Success", "Matching validated response", "Complete", "Publish this read revision."],
      ["Requested", "Stop", "429 exceeds budget or clock range, or result is uncertain", "Stopped", "Stop scheduling and request review."],
    ],
    scenarios: [
      trace("Server delay", "Throttle Early Due Success", "Complete", "Wait the full delay and perform one additional read."),
      trace("No header", "Fallback Due Fallback Early Due Stop", "Stopped", "Back off twice and prevent a fourth attempt."),
      trace("Unknown result", "Stop", "Stopped", "Record the gap without automatic replay."),
    ],
    reference: reducer("GraphRead", "Limited carries attempt, receipt time and delay in seconds. Zero encodes an absent header. Wake carries attempt and current time. The scheduler persists deadlines and enforces shared limits."),
  },
  {
    id: "integrations.event-grid-validation", title: "Azure Event Grid endpoint validation",
    industry: "API synchronisation", pattern: "Subscription handshake",
    summary: "Verify the intended subscription before echoing its challenge. Gate business processing on confirmed provisioning.",
    keywords: "cloud Azure Event Grid webhook endpoint validation subscription handshake validationCode validationResponse synchronous provisioning",
    source: {
      publisher: "Microsoft", title: "Validate webhook endpoints with Event Grid schema",
      url: "https://learn.microsoft.com/en-us/azure/event-grid/end-point-validation-event-grid-events-schema",
      section: "Synchronous handshake and validation details",
      rule: "For a synchronous SubscriptionValidation event, return HTTP 200 with validationResponse echoing validationCode within 30 seconds. HTTP 202 does not complete the handshake.",
      boundary: "Event Grid schema only. This model excludes manual validation URLs and CloudEvents. Waiting for separate provisioning evidence is an application gate.",
    },
    owner: "The endpoint owner approves a pending subscription. Event Grid owns provisioning. A separate consumer processes ordinary events after activation.",
    identity: "Pin the expected tenant, topic, subscription, endpoint and deployment revision from trusted configuration. Authenticate the caller independently of header values. Match aeg-event-type SubscriptionValidation and Microsoft.EventGrid.SubscriptionValidationEvent.",
    invariant: "Only an intended valid challenge receives its own code. Never follow a supplied validation URL automatically. Repeated challenges cannot provision a second consumer.",
    recovery: "Respond synchronously to each matching challenge. Keep early business deliveries out of the handshake and buffer authenticated data durably until activation. On deadline, inspect control-plane status and explicitly reconcile before replacing a subscription.",
    initial: "Pending", terminals: ["Enabled", "Failed"],
    edges: [
      ...["Pending", "Responded"].flatMap((from): Workflow["edges"] => [
        [from, "Challenge", "Expected owner, subscription, schema, header and nonempty code", "Responded", "Echo this code as validationResponse with HTTP 200."],
        [from, "Expired", "Provisioning deadline reached without confirmed activation", "Failed", "Keep consumer disabled and inspect provider status."],
      ]),
      ["Responded", "Provisioned", "Control plane confirms this subscription revision", "Enabled", "Activate the consumer once and release buffered data."],
    ],
    scenarios: [
      trace("Repeated challenge", "Challenge Challenge Provisioned", "Enabled", "Echo each code and enable processing only once."),
      trace("No challenge", "Expired", "Failed", "Leave the consumer disabled."),
      trace("Response lost", "Challenge Expired", "Failed", "Investigate provisioning before replacing anything."),
    ],
    reference: reducer("GridHandshake", "Challenge holds two validation flags and an opaque code handle. The adapter checks request identity, emits the synchronous response and observes provisioning separately."),
  },
];
