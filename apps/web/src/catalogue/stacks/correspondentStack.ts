import { chart, example } from "../protocols.ts";
import type { Workflow } from "../types.ts";

const industry = "FX settlement";
const file = "apps/demo/tests/domains/correspondent_tests.blood";
const ref = (symbol: string, scope: string) => example(symbol, scope, file, file, symbol+" ");
const source = (section: string, rule: string) => ({
  publisher: "Basel Committee on Banking Supervision", title: "Foreign exchange risks · RMA20",
  url: "https://www.bis.org/committees/bcbs/basel-consolidated-guidelines/module/rma/20",
  section, rule, boundary: "Single gross non-PvP settlement. The controls, evidence tokens and exception states illustrate a local implementation. No netting or capital calculation.",
});
const identity = "Pin tenant, trade, generation, nostro account, instruction, counterparty, value date and both currency legs. Use registry IDs that never collide or wrap. A credit also requires a statement ID and reference.";
const exposureStorage = "Retain the trade mandate, contractual and internal cut-offs, stop capability and each exposure change in one ordered journal. A unique trade revision fences the limit entry.";
const creditStorage = "Persist authenticated credits by tenant, nostro, statement ID and credit reference. Enforce one allocation per credit across all trades and revisions.";
const part = (slug: string, role: string, contract: string) => ({id:"fx."+slug,role,contract});

export const correspondentMachines: Workflow[] = [
  {
    id:"fx.recall-window", industry, title:"Unilateral FX cancellation deadline", pattern:"Earlier cut-off",
    summary:"Observe the earlier of the guaranteed correspondent cut-off and the desk’s last reliable internal stop time.",
    keywords:"FX principal exposure cancellation window unilateral recall deadline time zones holidays lead time",
    owner:"The settlement desk calculates both absolute instants before submitting the instruction.",identity,
    source:source("RMA20.27–29","A bank can lose the ability to recall an instruction before settlement day. Its own processing constraints can shorten the guaranteed window."),
    invariant:"At the first unprotected instant the monitor reports exposure. A revised schedule can only shorten the pinned window.",
    recovery:"Missing or expired cut-offs trigger immediate exposure. Rearm the timer at an earlier deadline. Any extension needs a fresh reviewed revision.",
    reference:ref("RecallWindow","Absolute instants use one clock. Zero means no guarantee. Calendar conversion and timer delivery belong to the adapter."),
    ...chart("Assess",["Exposed"],[
      ["Assess","BeforeCutoff","Both deadlines known and strictly in the future","Open","Pin the earlier instant."],
      ["Assess","NoGuarantee","A deadline is absent or already reached","Exposed","Raise exposure immediately."],
      ["Open","StillOpen","Both deadlines still cover the pinned future instant","Open","Ignore any extension and keep the original timer."],
      ["Open","EarlierWindow","An earlier deadline still lies in the future","Open","Replace the timer with the earlier deadline."],
      ["Open","GuaranteeLost","Either guarantee disappears or a new cut-off has already passed","Exposed","Count the trade immediately."],
      ["Open","CutoffReached","Clock reaches the pinned deadline even if the schedule was extended","Exposed","Record loss of recall once."],
    ],[
      ["Early local deadline","BeforeCutoff StillOpen CutoffReached","Exposed","Use the local deadline even when the bank permits later cancellation."],
      ["Schedule shortens","BeforeCutoff EarlierWindow CutoffReached","Exposed","Use the revised earlier deadline."],
      ["Guarantee withdrawn","BeforeCutoff GuaranteeLost","Exposed","Do not continue to rely on the old timer."],
      ["Guarantee missing","NoGuarantee","Exposed","Do not assume a grace period."],
      ["Before deadline","BeforeCutoff","Open","Continue monitoring."],
    ]),
  },
  {
    id:"fx.recall-control", industry, title:"Individual payment stop capability", pattern:"Control withdrawal",
    summary:"Check that the operation can stop this specific outgoing instruction without stopping the entire payment batch.",
    keywords:"FX settlement principal risk stop recall correspondent payment outage",identity,
    owner:"Payments operations attests to the live control over the exact instruction.",
    source:source("RMA20.29","Banks should be able to identify and stop individual payments within guaranteed deadlines without disrupting unrelated payments."),
    invariant:"A valid timetable cannot substitute for the ability to stop one payment.",
    recovery:"Count an unavailable control immediately. Restoring the service cannot erase historic exposure.",
    reference:ref("RecallControl","Checks synthetic capability evidence against the exact mandate generation and instruction. Never sends a cancellation."),
    ...chart("Unchecked",["Unprotected"],[
      ["Unchecked","CanIsolate","A current stop probe identified this instruction","IndividuallyStoppable","Record control evidence."],
      ["Unchecked","NoControl","The individual stop cannot be guaranteed","Unprotected","Identify the exposed instruction."],
      ["IndividuallyStoppable","ProbeRepeated","Same instruction remains stoppable","IndividuallyStoppable","Suppress duplicate proof."],
      ["IndividuallyStoppable","StopLost","The stop path is now unavailable","Unprotected","Report loss once."],
    ],[
      ["Service outage","CanIsolate ProbeRepeated StopLost","Unprotected","Notify the exposure register once."],
      ["Batch-only control","NoControl","Unprotected","Do not rely on a bulk stop."],
      ["Probe confirmed","CanIsolate","IndividuallyStoppable","Check the time window separately."],
    ]),
  },
  {
    id:"fx.nostro-credit", industry, title:"Finality of purchased currency", pattern:"Late receipt after a fail",
    summary:"Keep provisional credits and settlement failures distinct from confirmed final receipt in the correspondent account.",
    keywords:"foreign exchange FX settlement fail nostro agent receipt finality late credit",
    owner:"The receiving bank authenticates finality. The monitor tracks one expected credit.",identity,
    source:source("RMA20.27, 20.30 and 20.32","Measure principal risk through final receipt of the purchased currency. Monitor failed payments and account for outstanding exposures."),
    invariant:"Only final evidence on the pinned mandate and account emits the statement ID and credit reference with that same generation.",
    recovery:"Retain the failure in the audit history and continue investigating late credits. Handle any challenge to finality separately.",
    reference:ref("NostroCredit","The adapter authenticates finality and account identity. The reducer fences the complete mandate and requires both statement and credit IDs."),
    ...chart("Awaiting",["Final"],[
      ["Awaiting","Advice","Nonfinal credit message","Provisional","Continue monitoring."],
      ["Awaiting","Failure","Correspondent reports failure","Failed","Raise a settlement exception."],
      ["Provisional","Failure","The expected credit failed","Failed","Keep exposure open."],
      ["Failed","Advice","Another provisional notice arrives","Failed","Retain the exception."],
      ...["Awaiting","Provisional","Failed"].map((s):Workflow["edges"][number]=>[s,"Irrevocable","Final credit on the pinned mandate and account with statement ID and credit reference","Final","Pass the complete receipt for attribution."]),
    ],[
      ["Direct final credit","Irrevocable","Final","Send one reference."],
      ["Advice becomes final","Advice Irrevocable","Final","No early release."],
      ["Late resolution","Failure Advice Irrevocable","Final","Retain the fail and attribute the late receipt."],
      ["Advice falls through","Advice Failure","Failed","Continue to count exposure."],
    ]),
  },
  {
    id:"fx.nostro-allocation", industry, title:"Allocate a nostro credit to one FX trade", pattern:"Unique attribution",
    summary:"Require one exact candidate with matching counterparty, value date, purchased currency and minor units.",
    keywords:"FX bank statement nostro reconciliation allocation ambiguous amount duplicate",identity,
    owner:"Independent reconciliation owns the allocation and global credit uniqueness check.",
    source:source("RMA20.30","Confirm the account credit and establish which trades settled or failed. This example uses a strict single-trade allocation policy."),
    invariant:"Equal amounts alone never identify a settled trade. Partial or ambiguous credits cannot close it.",
    recovery:"Keep the original statement entry and open a reconciliation break. Investigate split or aggregated credits outside this profile.",
    reference:ref("NostroAllocation","Checks the receipt against the mandate and compares an independently observed statement leg. The journal owns candidate counts and concurrent allocation uniqueness."),
    ...chart("Unassigned",["Assigned","Break"],[
      ["Unassigned","ExactTrade","Bound receipt, one candidate and all four purchased leg fields match","Assigned","Emit the full receipt including statement, credit and generation."],
      ["Unassigned","AmbiguousCredit","No candidate or several plausible candidates","Break","Retain the unallocated credit."],
      ["Unassigned","LegDiffers","The only candidate differs on a trade field","Break","Refer the discrepancy for review."],
    ],[
      ["Unique credit","ExactTrade","Assigned","Pass the credit reference once."],
      ["Same amount twice","AmbiguousCredit","Break","Do not choose the first row."],
      ["Different currency","LegDiffers","Break","Do not coerce a currency."],
    ]),
  },
];

export const correspondentStack: Workflow[] = [
  {
    id:"fx.principal-exposure",industry,title:"Monitor FX principal at risk",pattern:"Loss of either guarantee",
    summary:"Combine the contractual clock with live cancellation capability. Record one exposure when either guarantee falls away.",
    owner:"The settlement risk desk owns the monitoring decision.",identity,
    keywords:"Herstatt risk cancellation deadline bank settlement exposure",
    invariant:"Both the open window and live control must belong to this exact trade generation. An old probe or schedule cannot defer exposure.",
    recovery:"On restart assess the current clock before accepting a stale control report. Report gaps conservatively.",
    composition:{level:"Workflow",storage:exposureStorage,failure:"Absent or inconsistent guarantees count as exposure. Keep later payment failures open.",
      components:[part("recall-window","Clock","Pass the pinned earlier deadline or an exposed state."),part("recall-control","Instruction control","Require a working stop for this instruction.")]},
    reference:ref("PrincipalWatch","Combines both live control states, tests stale generations and missing deadlines, and emits the entire exposed trade mandate."),
    ...chart("Monitoring",["AtRisk"],[
      ["Monitoring","BothLive","Probe and exclusive deadline are both valid","Monitoring","Keep watching both guarantees."],
      ["Monitoring","WindowLost","The deadline passed or cannot be established","AtRisk","Count the trade once."],
      ["Monitoring","StaleControl","Either proof belongs to another mandate generation","AtRisk","Count the current trade without relying on stale proof."],
      ["Monitoring","ControlLost","The payment cannot be isolated reliably","AtRisk","Count the trade once."],
    ],[
      ["Clock expires","BothLive WindowLost","AtRisk","Count from the loss of control."],
      ["Stale probe","StaleControl","AtRisk","Do not rely on another generation’s capability."],
      ["Immediate exception","ControlLost","AtRisk","Do not wait for the deadline."],
      ["Still cancellable","BothLive","Monitoring","Keep the timer armed."],
    ]),
  },
  {
    id:"fx.receipt-reconciliation",industry,title:"Join nostro finality and trade attribution",pattern:"Credit reference agreement",
    summary:"Accept the independent allocation and final credit in either order. Require an identical mandate, statement and credit reference before releasing evidence.",
    keywords:"FX purchased currency nostro bank reconciliation finality",identity,owner:"Independent reconciliation controls the evidence join.",
    invariant:"Both facts must carry the same tenant, trade generation, account, instruction, legs, statement and credit. Unrelated mandates cannot contribute. Conflicting statement or credit IDs leave a break.",
    recovery:"Keep the trade exposed during a break. Resolve the original evidence before opening a corrected revision.",
    composition:{level:"Workflow",storage:creditStorage,failure:"Retain both conflicting references outside the accepted record. Preserve the trade exposure.",
      components:[part("nostro-credit","Receiving account","Final credit provides the complete mandate, statement and credit reference."),part("nostro-allocation","Attribution","Require a unique assignment for that exact scoped receipt.")]},
    reference:ref("ReceiptPair","Tests both arrival orders and rejects cross-tenant, account and revision joins. Reused credit references on different statements leave a break."),
    ...chart("Neither",["Reconciled","Conflict"],[
      ["Neither","FinalCredit","Final evidence for the pinned mandate","HaveCredit","Await assignment."],
      ["Neither","Allocation","Unique allocation for the pinned mandate","HaveAllocation","Await final credit."],
      ["HaveCredit","Allocation","Assignment matches the complete credit","Reconciled","Report the bound receipt once."],
      ["HaveAllocation","FinalCredit","Final receipt matches the complete assignment","Reconciled","Report the bound receipt once."],
      ...["Neither","HaveCredit","HaveAllocation"].map((s):Workflow["edges"][number]=>[s,"ForeignBinding","Tenant, account, generation or other mandate fields differ",s,"Reject without advancing."]),
      ...["HaveCredit","HaveAllocation"].map((s):Workflow["edges"][number]=>[s,"DifferentReference","Same mandate but statement or credit ID differs","Conflict","Suspend release."]),
    ],[
      ["Foreign observations","ForeignBinding FinalCredit ForeignBinding Allocation","Reconciled","Only an exactly bound counterpart can close the pair."],
      ["Credit first","FinalCredit Allocation","Reconciled","Report one trade."],
      ["Allocation first","Allocation FinalCredit","Reconciled","Wait for finality."],
      ["Wrong assigned credit","FinalCredit DifferentReference","Conflict","Retain exposure."],
      ["Wrong bank reference","Allocation ForeignBinding DifferentReference","Conflict","Hold for review."],
    ]),
  },
  {
    id:"fx.correspondent-settlement",industry,title:"Correspondent bank FX settlement risk register",pattern:"Gross non-PvP exposure",
    summary:"Track principal exposure for one foreign exchange trade settled outside payment versus payment. Close only on attributed final receipt.",
    keywords:"FX settlement correspondent banking principal Herstatt risk non-PvP nostro gross foreign exchange",identity,
    owner:"The bank’s risk register owns exposure accounting. Payment execution belongs to the settlement desk.",
    invariant:"Reserve at most once for the pinned generation. Release only that reserve against an exactly bound final receipt. Early receipt closes without a release.",
    recovery:"Rebuild in effective-time order from the immutable journal. Backfill late historical exposure intervals separately. Never send a replacement payment from this register.",
    composition:{level:"System",storage:exposureStorage+" "+creditStorage,failure:"A fail, ambiguous credit or lost report cannot expire measured exposure. Escalate overdue receipts and preserve the measured interval.",
      components:[part("principal-exposure","Payment control","Loss of either guarantee raises exposure for this trade."),part("receipt-reconciliation","Settlement evidence","Only matched final receipt can close it.")]},
    reference:ref("PrincipalRegister","Fences both exposure and receipt by the complete mandate. The adapter supplies effective-time ordering and historical corrections. No funds move."),
    ...chart("Tracking",["Closed"],[
      ...["Tracking","Exposed"].map((s):Workflow["edges"][number]=>[s,"WrongMandate","Signal belongs to another trade, generation, account or currency leg",s,"Reject the signal without changing this reserve."]),
      ["Tracking","Exposure","Recall no longer assured","Exposed","Reserve gross principal once."],
      ["Tracking","Receipt","Final credit attributed before exposure","Closed","Close without releasing a reserve."],
      ["Exposed","RepeatExposure","Same exposure signal","Exposed","Ignore the replay."],
      ["Exposed","Receipt","Reconciled credit for this trade","Closed","Release the reservation once."],
    ],[
      ["Old generation","WrongMandate Exposure WrongMandate","Exposed","A stale receipt cannot release the new reserve."],
      ["Normal exposure interval","Exposure Receipt","Closed","One reserve and one release."],
      ["Credit arrives first","Receipt","Closed","No negative reservation."],
      ["Late receipt after failed delivery","Exposure RepeatExposure Receipt","Closed","No duplicate reserve or premature release."],
    ]),
  },
];
