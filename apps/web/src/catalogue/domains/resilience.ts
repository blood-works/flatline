import {chart,example} from "../protocols.ts";
import type {Workflow} from "../types.ts";

const file = "apps/demo/tests/stacks/sync_stack_tests.blood";
export const backoff: Workflow = {
  id: "resilience.backoff", title: "Bounded retry after a pre-send failure",
  industry: "API synchronisation", pattern: "Capped exponential backoff",
  summary: "Pace safe retries with a deadline, a retry count and a server delay floor. Stop on an uncertain write.",
  keywords: "retry after timer jitter schedule backoff 429 503 retryable safe idempotent worker lost reply throttle",
  owner: "The workflow scheduler owns retry time. One fenced worker owns each attempt. Disable separate retries at the HTTP client, queue and supervisor.",
  identity: "Keep the original activity key and payload. Persist the attempt fence, retry count, chosen delay, absolute deadline and wake generation. Translate a valid server delay to nanoseconds before scheduling.",
  invariant: "A single current wake may request a new claim. A timeout after possible transmission cannot authorise another write. The due time must precede the business deadline.",
  recovery: "Reload the durable due time after restart. Recheck eligibility on wake and spend shared retry capacity once at claim time. Reconcile UnknownOutcome explicitly. An HTTP status alone cannot prove non-execution.",
  source: {
    publisher: "IETF", title: "RFC 9110 · HTTP Semantics", url: "https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2",
    section: "9.2.2 · Idempotent methods and 10.2.3 · Retry-After",
    rule: "Repeated non-idempotent requests need a specific safety basis. Retry-After can specify a delay or an HTTP date.",
    boundary: "Flatline policy limits this example to confirmed pre-send failures. The deadline, delay cap, retry count, generation fence and jitter are application choices.",
  },
  reference: example("BackoffMachine","Uses flatline.workflow.RetryPolicy over pkg/schedule. Test jitter is fixed for reproducibility. Persist timers atomically and match the real store attempt before dispatch.",file,file,"BackoffMachine"),
  ...chart("Attempt",["Succeeded","Failed","Investigating","Exhausted"],[
    ["Attempt","Applied","Matching attempt and authoritative receipt","Succeeded","Close once."],
    ["Attempt","Permanent","Definitive terminal refusal","Failed","Keep the refusal for the owner."],
    ["Attempt","Uncertain","Possible external effect","Investigating","Park the intent. Arm no timer."],
    ["Attempt","NotSent","Proven non-dispatch, retries left and due before deadline","Waiting","Arm one timer at the later of the scheduled time and provider minimum."],
    ["Attempt","Limit","No retries remain or delay exceeds available time","Exhausted","Stop and notify the caller."],
    ["Waiting","Early","Stale generation or wake before due time","Waiting","Preserve the original timer."],
    ["Waiting","Wake","Matching generation, due and before deadline","Attempt","Request a new fenced claim on the original key."],
    ["Waiting","Expired","Matching wake at or after the deadline","Exhausted","Issue no command."],
  ],[
    ["First attempt","Applied","Succeeded","No retry."],
    ["Old timer","NotSent Early Wake Applied","Succeeded","One claim after the due time."],
    ["Unknown outcome","Uncertain","Investigating","No silent retry."],
    ["Permanent error","Permanent","Failed","No timer."],
    ["Retry limit","NotSent Wake NotSent Wake Limit","Exhausted","Stop after two retries in the test policy."],
    ["Deadline missed","NotSent Expired","Exhausted","A delayed wake cannot start work."],
  ]),
};
