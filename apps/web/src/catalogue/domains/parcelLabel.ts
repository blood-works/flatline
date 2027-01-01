import { chart, example } from "../protocols.ts";
import type { Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/parcel_label_tests.blood";

export const parcelLabel: Workflow = {
  id: "logistics.parcel-label-purchase", title: "Parcel label purchase",
  industry: "Logistics", pattern: "Single purchase attempt and receipt reconciliation",
  summary: "Buy one label for a sealed parcel. Report a proven pre-send failure to dispatch or reconcile an uncertain postage debit before allowing collection.",
  keywords: "carrier postage tracking reference shipping warehouse label receipt parcel fulfilment reconciliation",
  owner: "Dispatch owns the retry budget and sealed parcel. The label buyer owns one fenced attempt. The carrier label service supplies authoritative evidence of purchase or definitive refusal.",
  identity: "Bind tenant, carrier account, parcel serial and label issue number to an immutable request covering address, weight and service class. Keep that purchase key across retries. Match the active store attempt on every signal and wrap every response with both identifiers.",
  invariant: "Persist the intent before sending. Accept a positive label handle only after matching the tracking reference, service class and postage debit to this purchase. A label does not prove custody. Only proven non-dispatch can yield BeforeSend.",
  recovery: "Persist Lost before dispatch can observe a reconciliation result. Sequence the outbox per purchase. Under exclusive ownership, inspect the current UnknownOutcome and use reconcile_intent with evidence for that attempt. Absence in a delayed index is inconclusive. Require explicit proof that the carrier refused and cannot still issue a label before VerifiedRefusal.",
  reference: example("ParcelLabelMachine", "Pure single-attempt reducer checks parcel serial, attempt, receipt handle and command sequencing. The adapter validates purchase evidence and persists ordered signals. Dispatch alone schedules a retry.", file, file, "ParcelLabelMachine"),
  ...chart("Ready", ["Issued","Declined","Unsent"], [
    ["Ready","BuyLabel","Sealed parcel and active attempt have positive identifiers","Buying","Request the original purchase once."],
    ["Buying","Replay","Same purchase request repeated","Buying","Ignore without another postage debit."],
    ["Buying","Stale","Receipt belongs to a different attempt","Buying","Ignore without starting collection."],
    ["Buying","BeforeSend","Worker confirms the request never left","Unsent","Return control to the dispatch retry policy."],
    ["Buying","Label","Matching verified carrier receipt with positive label ID","Issued","Return the parcel and label to dispatch."],
    ["Buying","Refused","Carrier definitively refused the purchase","Declined","Notify dispatch to verify depot possession."],
    ["Buying","Lost","Transmission possible and purchase outcome uncertain","Resolving","Notify dispatch of Lost and inspect the original purchase."],
    ["Resolving","Inconclusive","Lookup cannot exclude a pending debit","Resolving","Retain the hold without purchasing again."],
    ["Resolving","Late","Ordinary label reply arrives during reconciliation","Resolving","Reject direct completion and route evidence for review."],
    ["Resolving","VerifiedLabel","Explicit reconciliation confirms this parcel and label","Issued","Return the recovered receipt once."],
    ["Resolving","VerifiedRefusal","Original attempt conclusively refused","Declined","Notify dispatch without ordering a replacement."],
  ], [
    ["Repeated request","BuyLabel Replay Stale Label","Issued","Return the active label once. Never issue a second purchase."],
    ["Request not transmitted","BuyLabel BeforeSend","Unsent","Leave the retry decision to dispatch."],
    ["Service refused","BuyLabel Refused","Declined","No collection or automatic retry."],
    ["Missing carrier reply","BuyLabel Lost Inconclusive Late VerifiedLabel","Issued","Use only the reconciled label. No further postage request."],
    ["Definitive refusal recovered","BuyLabel Lost VerifiedRefusal","Declined","Require a separate depot check before reversal."],
  ]),
};
