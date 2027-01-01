import { chart, example } from "./protocols.ts";
import type { Edge, WaitRule, Workflow } from "./types.ts";
import { waiters } from "./generated/waiters.ts";

type Acceptor = WaitRule["acceptors"][number];
type Trace = [name: string, path: string, end: string, expect: string];

function words(name: string) {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .replace(/[_-]/g, " ");
}

function condition(a: Acceptor): string {
  if (a.kind === "success") return a.expected === "true" ? "any successful response" : "any operation error";
  if (a.kind === "errorType") return "error type " + a.expected.split("#").pop();
  const text = JSON.stringify(a.expected);
  switch (a.comparator) {
    case "stringEquals": return a.path + " equals the string " + text;
    case "booleanEquals": return a.path + " equals the boolean " + a.expected;
    case "allStringEquals": return a.path + " is a nonempty list with every string equal to " + text;
    case "anyStringEquals": return a.path + " contains at least one string equal to " + text;
    default: throw new Error("Unsupported waiter comparator " + a.comparator);
  }
}

// Match order is part of the pinned model. A broad success matcher closes only
// its own response class, so an error-specific acceptor can still follow it.
function machine(rule: WaitRule): Workflow {
  const operation = rule.operation.split("#").pop()!;
  const delay = rule.minDelay === rule.maxDelay ? rule.minDelay + " seconds" :
    rule.minDelay + " to " + rule.maxDelay + " seconds";
  const edges: Edge[] = [
    ["Waiting", "Stale", "Wrong binding, key or attempt", "Waiting", "Reject without consuming the scheduled wake."],
    ["Waiting", "Wake", "Current wake at or after due time and before the deadline", "Polling", "Advance the attempt and request one " + operation + " poll."],
    ["Waiting", "Deadline", "Current clock reaches the local deadline", "TimedOut", "End the wait without a final poll."],
    ["Polling", "Stale", "Response belongs to a different rule, key or attempt", "Polling", "Reject and preserve the active attempt."],
    ["Polling", "Deadline", "Deadline reached during this poll, including a late current response", "TimedOut", "Stop locally without adopting a late result."],
  ];
  const traces: Trace[] = [
    ["Stale wake", "Stale Wake", "Polling", "Only the current wake issues " + operation + "."],
    ["Deadline before dispatch", "Deadline", "TimedOut", "Do not send a poll or infer a change to the resource."],
    ["Late callback", "Wake Stale Deadline", "TimedOut", "Discard stale evidence. A current reply at the deadline cannot extend the wait."],
  ];

  let catchesOutput = false;
  let catchesError = false;
  let retry = "";
  let successful = "";
  const successConditions: string[] = [];
  function response(event: string, name: string, guard: string, state: string) {
    let target: string;
    let action: string;
    let expect: string;
    switch (state) {
      case "success":
        target = "Succeeded";
        action = "Complete " + rule.name + " with the current observation.";
        expect = "Accept the matched evidence and stop polling.";
        successful ||= event;
        break;
      case "failure":
        target = "Failed";
        action = "Stop the waiter and preserve the failure evidence.";
        expect = "Report waiter failure without another poll.";
        break;
      case "retry":
        target = "Waiting";
        action = "Arm the saved attempt with validated jitter (" + delay + "), subject to the attempt cap and deadline.";
        expect = "Schedule a wake without issuing an immediate poll.";
        retry ||= event;
        break;
      default: throw new Error("Unsupported waiter outcome " + state);
    }
    edges.push(["Polling", event, "Current response before deadline. " + guard, target, action]);
    traces.push([name, "Wake " + event, target, expect]);
  }

  for (const [index, a] of rule.acceptors.entries()) {
    const error = a.kind === "errorType" || (a.kind === "success" && a.expected === "false");
    if (error ? catchesError : catchesOutput) continue;
    if (a.kind === "success") {
      if (error) catchesError = true;
      else catchesOutput = true;
    }
    const predicate = condition(a);
    const n = index + 1;
    const value = a.kind === "success" ? (error ? "Error" : "Output") : a.expected.split("#").pop()!;
    const event = "Match" + n + "_" + value.replace(/[^a-zA-Z0-9]+/g, "_");
    response(event, "Rule " + n + " · " + predicate, "First match is rule " + n + " · " + predicate + ".", a.state);
    if (a.state === "success") successConditions.push(predicate);
  }
  if (!catchesOutput) response("OtherOutput", "Unmatched response", "Successful output matches no acceptor.", "retry");
  if (!catchesError) response("OtherError", "Unmatched error", "Operation error matches no acceptor.", "failure");
  if (!successful) throw new Error("No reachable success in " + rule.id);
  if (retry) {
    edges.push(["Polling", "InvalidDelay", "Retry selected but delay falls outside the current attempt bounds", "Polling", "Reject the delay without issuing a new poll."]);
    traces.push(["Invalid jitter", "Wake InvalidDelay", "Polling", "Keep the observation available for a corrected scheduling decision."]);
    traces.push(["Insufficient retry window", "Wake " + retry + " Deadline", "TimedOut", "Arm at the deadline when the proposed wake leaves at most the minimum delay. No last poll."]);
    edges.push(["Waiting", "Early", "Current wake before the saved due time and deadline", "Waiting", "Keep the original timer and attempt."]);
    traces.push(["Retry then completion", "Wake " + retry + " Early Wake " + successful, "Succeeded",
      "Ignore the early wake. Accept the next matching observation on a fresh attempt."]);
  }

  const service = /^(AWS|Amazon)\b/.test(rule.service) ? rule.service : "AWS " + rule.service;
  const success = successConditions.length === 1
    ? "The waiter succeeds on the first applicable match for " + successConditions[0] + "."
    : "One of " + successConditions.length + " success rules must match first. Example · " + successConditions[0] + ".";
  return {
    id: rule.id, title: service + " · " + words(rule.name), industry: "Cloud infrastructure",
    pattern: "Smithy waiter", waiter: rule,
    summary: "Poll " + operation + " for " + rule.name + ". " + success,
    keywords: ["AWS", rule.service, rule.name, operation, rule.operation, words(operation), "Smithy waiter polling timeout stale attempt",
      ...rule.acceptors.flatMap(a => [a.path, a.comparator, a.expected])].join(" "),
    owner: service + " supplies " + operation + " observations. The caller owns the wait key, deadline, durable timer and response correlation.",
    identity: "Bind " + rule.name + " to the pinned rule revision, AWS account, region, endpoint and immutable " + operation +
      " request. Start at attempt zero with the first wake immediately due. Correlate each later wake and response by key and attempt.",
    invariant: "Evaluate the ordered acceptors once for the active " + operation + " response before the deadline. The first match wins. A waiter outcome only describes the observation, never permission to repeat the initiating command.",
    recovery: "Persist phase, attempt and due time with the intent. Renew the deadline alarm each attempt. For attempt n from 1, choose jitter in seconds from " +
      rule.minDelay + " through min(" + rule.maxDelay + ", " + rule.minDelay + " × 2^(n−1)). Arm at the deadline if the delay leaves at most " +
      rule.minDelay + " seconds. Reconcile uncertain in-flight work explicitly. Timeout ends local observation only.",
    source: {
      publisher: "AWS", title: service + " · Smithy service model", url: rule.publication,
      section: rule.operation + " · smithy.waiters#waitable · " + rule.name,
      rule: rule.name + " defines " + rule.acceptors.length + " ordered acceptor" + (rule.acceptors.length === 1 ? "" : "s") +
        " for " + operation + " with retry bounds of " + delay + ".",
      boundary: "The pinned model supplies matchers and Smithy retries unmatched successes and fails unmatched errors. Flatline adds attempt fencing and a strict deadline with no final poll at expiry.",
    },
    reference: example("WaitRule", "Shared pure reducer over generated waiter data. The adapter authenticates replies, evaluates JMESPath into unique typed fields and supplies jitter. Missing or mistyped values do not match. Duplicate paths are rejected. No live AWS calls.",
      "packages/patterns/waiter.blood", "packages/patterns/tests/unit/waiter_tests.blood", "WaitRule"),
    ...chart("Waiting", ["Succeeded", "Failed", "TimedOut"].filter(t => edges.some(edge => edge[3] === t)), edges, traces),
  };
}

export const waiterMachines: Workflow[] = waiters.map(machine);
