import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Capital markets";
const file = "apps/demo/tests/stacks/fix_stack_tests.blood";
const identity = "Use a fresh case key for the venue session, business date, order chain, cancellation request and immutable report interval. The adapter binds original quantity, prior cumulative fill and the report sequence.";
function source(rule:string): Authority {
  return {
    publisher:"FIX Trading Community", title:"FIX Latest as of EP284 · Order State Changes",
    url:"https://www.fixtrading.org/wp-content/uploads/download-manager-files/FIX-Latest-as-of-EP284-Order-State-Changes.pdf#page=13",
    section:"B.1.b and B.1.c · pages 13–14", rule,
    boundary:"Selected pending-cancel paths for an already part-filled order and one further trade. The adapter verifies sequence and identifiers. Direct rejections before pending, multiple intervening trades, busts and replacements require different cases.",
  };
}
function ref(symbol:string,scope:string) {
  return example(symbol, scope + " Synthetic integer quantities and read-only receipts. No order entry or trading.", file,file,symbol);
}

export const fixMachines:Workflow[] = [
  {
    id:"fix.trade-delta", industry, title:"Execution quantity during cancellation", pattern:"Incremental fill conservation",
    summary:"Validate the trade quantity against the previous cumulative fill. Check the new working quantity before interpreting the cancel result.",
    keywords:"FIX LastQty CumQty OrderQty LeavesQty fill crossing execution pending",identity,
    owner:"The execution ledger owns the ordered and deduplicated trade reports for one client order.",
    invariant:"The cumulative increase equals the last quantity. The new cumulative plus working quantity equals the pinned order quantity.",
    recovery:"Quarantine inconsistent counters. Repair sequence gaps and look up the original execution before rebuilding the interval.",
    source:source("While the cancel remains pending, trades increase CumQty by LastQty and reduce LeavesQty against the unchanged OrderQty."),
    reference:ref("FixTrade","Checks addition by bounded differences, rejects foreign intervals and distinguishes a partial from a complete fill."),
    ...chart("Before",["Partial","Exhausted","Conflict"],[
      ["Before","PartialFill","Positive delta and exact positive remainder","Partial","Emit the validated quantities."],
      ["Before","LastFill","Positive delta reaches the original quantity and zero leaves","Exhausted","Emit a fully executed report."],
      ["Before","Mismatch","Delta or remainder inconsistent","Conflict","Withhold execution evidence."],
    ],[
      ["Still working","PartialFill","Partial","Retain the open remainder."],
      ["Last unit","LastFill","Exhausted","Do not infer a cancel acknowledgement."],
      ["Bad delta","Mismatch","Conflict","Issue no balance."],
    ]),
  },
  {
    id:"fix.remainder", industry, title:"Cancelled quantity attribution", pattern:"Terminal balance partition",
    summary:"Distinguish a cancelled residual from a complete execution and from an order still working after a rejected request.",
    keywords:"FIX OrdStatus cancel reject too late cancelled remaining quantity",identity,
    owner:"The reconciliation adapter reconstructs quantities from the execution ledger and the final response.",
    invariant:"Cancelled units are the unfilled balance only after confirmed cancellation. A rejected request cannot cancel any quantity.",
    recovery:"Check the current execution report and order history. A cancel reject alone need not carry quantity fields. Never substitute zero for a missing amount.",
    source:source("Successful cancellation sets leaves to zero with prior fills preserved. Rejection can leave the order partially filled, or filled when cancellation arrived too late."),
    reference:ref("FixRemainder","Consumes a normalised closing snapshot. Deriving the cancelled residual is a local accounting policy."),
    ...chart("Check",["Cancelled","StillOpen","Consumed","Discrepancy"],[
      ["Check","Cancelled","Unfilled quantity positive and working quantity zero","Cancelled","Attribute the remainder to cancellation."],
      ["Check","PartialReject","Positive working quantity equals unfilled quantity","StillOpen","Keep the remainder working."],
      ["Check","TooLate","Cumulative equals ordered and working is zero","Consumed","Classify all units as executed."],
      ["Check","Invalid","Counters contradict the disposition","Discrepancy","Withhold the closing record."],
    ],[
      ["Cancelled balance","Cancelled","Cancelled","Preserve the executed part."],
      ["Request refused","PartialReject","StillOpen","Cancel zero units."],
      ["Fully traded","TooLate","Consumed","No open or cancelled units remain."],
      ["Unexplained residual","Invalid","Discrepancy","Review the source snapshot."],
    ]),
  },
  {
    id:"fix.cancel-link", industry, title:"Cancellation report identity chain", pattern:"Original and request identifiers",
    summary:"Keep the original order identifier on the intervening execution and the cancellation pair on both request responses.",
    keywords:"FIX ClOrdID OrigClOrdID execution report cancel request",identity,
    owner:"The session adapter binds the original order and cancellation identifiers before assigning a case key.",
    invariant:"The two identifiers must differ. An execution reported under the cancellation request cannot satisfy this sequence.",
    recovery:"Recover the original session sequence before linking a later response. Reject crossed sessions and reports for another amendment.",
    source:source("The pending and final responses identify request Y against original X. The execution that crosses that request still refers to X."),
    reference:ref("FixChain","Tests the expected message order, swapped identifiers and a response addressed to another request."),
    ...chart("Requested",["Linked"],[
      ["Requested","Pending","Distinct request and original identifiers match","Pending","Pin both identities."],
      ["Pending","WrongTrade","Trade names the request instead of the original","Pending","Reject the execution."],
      ["Pending","Trade","Execution names the original","Crossed","Await the original response pair."],
      ["Crossed","WrongFinal","Another request is named","Crossed","Reject the unrelated result."],
      ["Crossed","Final","Both identifiers match","Linked","Emit the linked case."],
    ],[
      ["Linked response","Pending Trade Final","Linked","Produce one identity confirmation."],
      ["Wrong execution","Pending WrongTrade","Pending","No linkage."],
      ["Superseding request","Pending Trade WrongFinal","Crossed","Wait for the correct pair."],
    ]),
  },
  {
    id:"fix.pending-precedence", industry, title:"Pending cancel status precedence", pattern:"Concurrent execution and request outcome",
    summary:"A trade can consume the remaining quantity while the cancellation is still pending. Require a distinct final response.",
    keywords:"FIX execution report Pending Cancel OrdStatus ExecType CxlRejReason fill",identity,
    owner:"The status projection owns one pending request and the ordered status observations in its interval.",
    invariant:"A full trade during pending cancellation still needs an attributed final reject in this scenario. A partial trade allows cancellation or rejection.",
    recovery:"Hold the pending state on missing confirmation and request authoritative history. Do not resubmit the cancellation.",
    source:source("Pending Cancel takes precedence during the crossing execution. A final response resolves to cancelled, still partially filled, or filled after a too-late rejection."),
    reference:ref("FixPrecedence","Trade inputs carry a pending-status flag and an independent full-fill flag. The adapter maps response types and status codes."),
    ...chart("Open",["Resolved"],[
      ["Open","Pending","Pending cancellation is acknowledged","Pending","Retain the request as unresolved."],
      ["Pending","Partial","Reported pending and partial execution","PartFilled","Wait for the final disposition."],
      ["Pending","Full","Reported pending and complete execution","FullyFilled","Do not infer cancellation."],
      ["PartFilled","Cancel","Final cancellation confirmed","Resolved","Report cancelled."],
      ["PartFilled","Reject","Rejected and still partially filled","Resolved","Report working balance."],
      ["FullyFilled","TooLate","Rejected as too late with filled status","Resolved","Report the full fill."],
    ],[
      ["Cancel wins residual","Pending Partial Cancel","Resolved","Preserve earlier fills."],
      ["Reject with residual","Pending Partial Reject","Resolved","Keep working units."],
      ["Fill wins","Pending Full TooLate","Resolved","Cancel no units."],
    ]),
  },
];

export const fixStack:Workflow[] = [
  {
    id:"fix.quantity-file", industry, title:"Execution and residual reconciliation", pattern:"Two-report quantity proof",
    summary:"Compare the intervening trade and closing ledger. A changed cumulative quantity signals an incomplete interval.",
    keywords:"FIX cumulative quantities fill trade reconciliation conservation",identity,
    owner:"The quantity control service reconciles two independently checked observations from the same interval.",
    invariant:"The total and executed units must agree across reports. Working and cancelled units must exactly partition the intervening remainder.",
    recovery:"Retain the immutable reports, rebuild the interval on a sequence gap and escalate any additional execution before filing.",
    composition:{level:"Workflow", components:[
      {id:"fix.trade-delta",role:"Execution control",contract:"Pass the validated fill and its working units. A failed check maps to Invalid."},
      {id:"fix.remainder",role:"Closing ledger",contract:"Send the verified terminal quantities for the same key. Map a discrepancy to Invalid."},
    ],storage:"Journal the fill first. Commit the closing balance and notice atomically at the pinned revision.",
    failure:"Hold on an inconsistent total, shifted cumulative or unexplained residual. A different interval cannot replace the first observation."},
    reference:ref("FixQuantityFile","Assumes verified typed child results. Tests a contradictory pair of individually balanced observations."),
    ...chart("AwaitFill",["Balanced","Held"],[
      ["AwaitFill","Validated","Trade checked for this key","AwaitClose","Pin trade quantities."],
      ["AwaitFill","Invalid","Trade arithmetic failed","Held","Open execution review."],
      ["AwaitClose","Balanced","Total, cumulative and residual equations agree","Balanced","Emit one closing record."],
      ["AwaitClose","Mismatch","A check failed or two reports disagree","Held","Escalate the mismatch."],
    ],[
      ["Matched","Validated Balanced","Balanced","Report the reconciled units."],
      ["Bad execution","Invalid","Held","Do not wait for a compensating report."],
      ["Intervening change","Validated Mismatch","Held","Do not publish either counter as final."],
    ]),
  },
  {
    id:"fix.cancel-decision", industry, title:"Correlated cancel disposition", pattern:"Independent report checks",
    summary:"Join the identity chain and the final status in either processing order. A timeout produces a review case.",
    keywords:"FIX session response order status pending cancel reject race",identity,
    owner:"The cancellation review service owns the identity and response evidence for one interval.",
    invariant:"Exactly one linked original and one compatible final status are required. Identical duplicates do not complete the other branch.",
    recovery:"Persist the first result and reload it before accepting the second. Reject conflicting statuses. Preserve unresolved cases for manual reconstruction.",
    composition:{level:"Workflow", components:[
      {id:"fix.cancel-link",role:"Identity service",contract:"Send the key only after validating the original trade and final request pair."},
      {id:"fix.pending-precedence",role:"Status service",contract:"Send one terminal outcome for the interval. Treat missing evidence at the local deadline as Unresolved."},
    ],storage:"Keep the pending observation, deadline and deduplication keys under one case revision. Record the paired notice with closure.",
    failure:"Refer an unresolved chain, ambiguous status or timeout. Do not manufacture a successful cancellation."},
    reference:ref("FixDisposition","Checks both orders of the identity and outcome reports, including a repeated and a contradictory status."),
    ...chart("Waiting",["Complete","Held"],[
      ["Waiting","Linked","Identity verified","Identity","Await the disposition."],
      ["Waiting","Status","Final status verified","Status","Await the identifier check."],
      ["Identity","Status","Status for the same key","Complete","Emit the linked outcome."],
      ["Status","Linked","Identity for the same key","Complete","Emit the linked outcome."],
      ["Waiting","Expiry","No complete evidence at deadline","Held","Escalate the case."],
      ["Status","Expiry","Identity still missing","Held","Preserve the outcome."],
      ["Identity","Expiry","Status still missing","Held","Preserve the identifiers."],
    ],[
      ["IDs first","Linked Status","Complete","One paired decision."],
      ["Status first","Status Linked","Complete","One paired decision."],
      ["No replies","Expiry","Held","No decision."],
      ["Missing identity","Status Expiry","Held","Keep the status for review."],
      ["Missing status","Linked Expiry","Held","Keep the chain for review."],
    ]),
  },
  {
    id:"fix.cancel-register", industry, title:"Exchange cancellation evidence register", pattern:"Execution and cancellation audit",
    summary:"Reconstruct a trade that crosses a pending cancellation. File one balanced record only when the request identity, status and quantities agree.",
    keywords:"FIX securities banking order management broker cancel race execution reports back office",identity,
    owner:"The back office owns the case register. The session reader and quantity ledger independently validate the same frozen report interval.",
    invariant:"The outcome and amounts must agree on the case and disposition. A filed record is an observation of the interval with no trading authority.",
    recovery:"Retain early reports in a durable inbox. Rebuild a new version on subsequent executions or corrections. Keep unattributed responses out of the journal.",
    composition:{level:"System",components:[
      {id:"fix.cancel-decision",role:"Request review",contract:"Provide the linked disposition. Map unresolved evidence to Exception and preserve raw reports externally."},
      {id:"fix.quantity-file",role:"Balance control",contract:"Attach verified closing quantities for the same interval. Buffer early balances and refer held results."},
    ],storage:"Store one immutable case per ordered report interval. Commit journal output and a unique outbox key with the final version check.",
    failure:"On a contradiction retain both versions for investigation. A later correction creates a superseding interval and never overwrites the original."},
    reference:ref("FixRegister","Integration drives all four child reducers through cancellation, rejection with a remainder and a too-late rejection after a full fill."),
    ...chart("Pending",["Filed","Review"],[
      ["Pending","Outcome","Identity and final status linked","Verify","Check the balance proof."],
      ["Pending","Exception","No linked disposition","Review","Refer the unresolved response."],
      ["Verify","Quantities","Same key and same disposition","Filed","File one balance."],
      ["Verify","Contradiction","Different disposition for this key","Review","Keep both reports."],
      ["Verify","Exception","Quantity service could not reconcile","Review","Escalate the interval."],
    ],[
      ["Agreement","Outcome Quantities","Filed","File once without sending any order."],
      ["Session issue","Exception","Review","Hold without a status."],
      ["Inconsistent reports","Outcome Contradiction","Review","Do not choose the latest response."],
      ["Incomplete ledger","Outcome Exception","Review","Rebuild the interval."],
    ]),
  },
];
