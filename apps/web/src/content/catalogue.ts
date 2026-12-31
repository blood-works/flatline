import { caseStudy, lessons } from "../catalogue/brief.ts";
import { shell, type DocPage, type DocSection } from "./model.ts";

// Follow the catalogue rather than maintaining a second state graph in prose.
function chapter(id: string, heading: string, paragraphs: string[], label: string, start: string, last: string): DocSection {
  const lesson = lessons.find(([target]) => target === "catalogue#" + id);
  if (!lesson) throw Error("Missing catalogue lesson " + id);
  const { item, scenario, steps } = caseStudy(lesson[1], lesson[2]);
  const lines = item.excerpt?.split("\n") ?? [];
  const first = lines.findIndex(line => line.trimStart().startsWith(start));
  const end = lines.findIndex((line, i) => i >= first && line.trimStart().startsWith(last));
  if (first < 0 || end < first) throw Error("Missing Blood example in " + item.id);
  const indent = lines[first].length - lines[first].trimStart().length;
  return {
    id, heading, paragraphs,
    table: {
      caption: item.reference.symbol + " · " + scenario.name,
      columns: ["Current state", "Event", "Next state", "Action"],
      rows: steps.map(({from, event, to, action}) => [from, event, to, action]),
    },
    examples: [
      { label, source: item.reference.test, language: "blood", code: lines.slice(first, end + 1).map(s => s.slice(indent)).join("\n") },
      shell("Run " + item.reference.symbol, item.reference.command.replace(/^(?=blood )/, "BLOOD_NO_VERDICT_CACHE=1 ")),
    ],
    callout: { tone: "info", title: scenario.expect, body: item.reference.scope },
  };
}

export const catalogue: DocPage = {
  slug: "catalogue", shortTitle: "Using the catalogue",
  title: "The van has gone. Where is parcel 64?",
  summary: "Order 42 is paid. The depot printed label 22 and called the carrier. Then the scanner went offline. A customer wants a refund. Your agent needs to know which event establishes who has the parcel before it changes the refund rule.",
  diagram: { caption: "One parcel, two possible outcomes", paths: [
    ["Missing scan", "Carrier proves collection", "Publish tracking"],
    ["Missing scan", "Collection ruled out", "Verify depot custody", "Start reversal"],
  ] },
  sections: [
    {
      id: "map", heading: "Start with the decision you cannot undo",
      paragraphs: [
        "A refund would move money. Releasing the stock would let another customer buy a parcel that might be in the van. The safe first change is a test that blocks both actions while custody is unknown.",
        "The agent traces the [order system](/statecharts/catalogue/retail.order-system#components) into [parcel dispatch](/statecharts/catalogue/retail.parcel-dispatch#components), then into [carrier handover](/statecharts/catalogue/retail.carrier-handover#scenarios). The catalogue also points back to the workflows that a changed rule would affect.",
        "At the [missing scan](/replay/retail.parcel-dispatch?scenario=Missing%20scan), a label exists but the carrier has yet to confirm collection. A verified scan would allow tracking. A verified refusal would still leave the depot to confirm possession.",
        "The linked Blood tests use synthetic receipts. They let agents explore both outcomes without contacting a carrier.",
      ],
      table: { caption: "Where to start in the catalogue", columns: ["Level", "Question", "Evidence to inspect"], rows: [
        ["System", "Can tracking and reversal both happen?", "Outcomes from the child workflows"],
        ["Workflow", "Which receipt lets dispatch finish?", "Order of decisions and recovery rules"],
        ["Machine", "Does the scan match this parcel?", "State, event, guard and commands"],
        ["Contract", "What did a provider acknowledge?", "Required fields and limits of the response"],
      ] },
    },
    chapter("custody", "A scan arrives for parcel 63", [
      "The carrier sends a real scan with the correct label and the wrong parcel number. Reject it. Then try the correct parcel and the wrong label. Only the pair 64 and 22 lets this workflow report shipment.",
      "Look for the two uses of Lost in the [transition table](/statecharts/catalogue/retail.parcel-dispatch#transitions). Losing a label receipt suspends the purchase. Losing a collection receipt suspends release from the depot. A handler that branches on the event alone would confuse them.",
    ], "Match both parts of the receipt", "let check = sending.step(.Lost)", "assert collected == flatline.state.accept"),
    chapter("reversal", "The depot sends its proof twice", [
      "Rewind to the missing scan. This time the carrier confirms that collection did not occur, every pickup route is closed and the depot verifies possession. The order system can now start a reversal. The same depot notice arrives again while the refund is pending.",
      "The test starts both possible futures from the same snapshot, `sending`. One publishes tracking. The other requests a single reversal. Read the assertions after each choice to see which late messages the system ignores and which it rejects.",
    ], "Fork the same order into two independent test cases", "let shipped = sending.step(.Collected", "assert undo.step(.Collected"),
    chapter("inspection", "The refund succeeds. The box is crushed.", [
      "A refund receipt answers the customer’s question. It tells the warehouse nothing about the contents of the box. Keep the refund recorded, quarantine the parcel and wait for inspection.",
      "Compare the rejected serial, the damaged parcel and the successful inspection below. Only the last branch emits `Restock(18)`. The number 18 identifies the original allocation.",
    ], "Require inspection before restoring stock", "let inspect = paid.state_cloned()", "assert approved == flatline.state.accept"),
    chapter("release", "Apply the same rule to an engineering drawing", [
      "A reviewer approved edition 7. While a worker copies it to private storage, edition 8 supersedes it. A successful upload receipt proves the file arrived. Publishing it would still be a mistake.",
      "The [release register](/statecharts/catalogue/sync-stack.drawing-release#components) checks the current mandate before listing a file. Compare the two calls to `Deliver(5)`. Changing only the current edition changes the command from Announce to Fence.",
    ], "Check the active edition at publication", "assert pending.step(7, .None, .Invalidate)", "assert listed.state_cloned()"),
    chapter("boundary", "A successful batch can hide a failed message", [
      "Suppose two warehouse messages share a request. The response lists message 2 first and reports that it failed. Message 1 succeeded. Retrying the whole batch would submit message 1 twice.",
      "Read the [API contract catalogue](/statecharts/catalogue?level=Contract) for examples of what a provider response establishes. The dedicated two-message machine below goes further and decides which entry needs attention. Before applying it, check the source boundary and test your adapter’s receipt storage.",
    ], "Use the message ID even when the provider changes the order", "let sent = SqsPair.Sending", "assert mixed == flatline.state.accept"),
    chapter("ledger", "The worker loses the receipt for an £87.50 transfer", [
      "The payment service has one approved instruction and a TigerBeetle transfer ID. The worker stops after dispatch. The replacement worker looks up that ID and finds no row. The first request could still arrive, so the [recovery system](/statecharts/catalogue/tigerbeetle.transfer-recovery) leaves the debit parked.",
      "Follow [intake](/statecharts/catalogue/tigerbeetle.transfer-intake) to see how a second ID for the same payment is blocked. Then open [posting proof](/statecharts/catalogue/tigerbeetle.posting-proof). A receipt with the same amount and a different credit account must trigger review. Only an exact match can resolve the original attempt.",
      "The SQLite test reopens the journal after the claim, after the empty lookup and after explicit reconciliation. Compare the other [TigerBeetle systems](/statecharts/catalogue?q=TigerBeetle&level=System) for [partial capture](/statecharts/catalogue/tigerbeetle.card-authorisation), [linked FX settlement](/statecharts/catalogue/tigerbeetle.fx-settlement) and [deposit sweeps](/statecharts/catalogue/tigerbeetle.liquidity-sweep).",
    ], "Change the destination account during recovery", "let waiting = m.step(plan.next", "assert booked.phase == .Recorded"),
    chapter("interbank", "A $100 wire debits the customer by $102", [
      "A correspondent sends $100 through [Fedwire](/statecharts/catalogue/fedwire.customer-settlement). The customer’s bank charges a $2 fee. Its [double-entry journal](/statecharts/catalogue/tigerbeetle.journal-system) debits the customer deposit liability by $102 and credits two accounts. The bank’s cash at the correspondent falls by $100 and its fee income rises by $2.",
      "The [correspondent statement](/statecharts/catalogue/camt.statement-control) opens at $200. It shows the $100 debit and a separate $25 receipt, leaving $125. Only the principal crosses the payment rail. Match both bookings to their own references before closing the day.",
      "The [interbank close](/statecharts/catalogue/banking.interbank-close) accepts the three proofs in any order. In this example a reversal flag arrives after the close notice was queued. Compare the notice against the latest journal revision before acting on it. The SQLite test checks this across three restarts.",
      "Use a [fee correction](/statecharts/catalogue/tigerbeetle.fee-correction) to reduce the fee to $1.25. Returning the original payment requires a [separate wire return](/statecharts/catalogue/fedwire.return-case). A request alone cannot establish that the money came back.",
    ], "Reject the old notice after a statement reversal", "assert done.commands.len() == 1", "assert m.step(revoked.next"),
    {
      id: "treasury", heading: "A payout fails after the books match",
      paragraphs: [
        "A supplier bill shows €95 paid. The bank feed shows £80 leaving the funding account. The wallet shows the corresponding conversion and the payout provider reports partner payment. Then the recipient bank rejects the transfer.",
        "The [supplier reconciliation system](/statecharts/catalogue/finance.supplier-settlement) checks an approved allocation across four independent records. Its [late failure trace](/catalogue/v1/finance.supplier-settlement.brief.json?scenario=Late%20payout%20failure) preserves the original match and opens a review. The SQLite restart test checks that an older match arriving afterwards cannot remove the hold.",
        "Browse [FX, banking and accounting integrations](/statecharts/catalogue?q=treasury&level=System). The [correspondent FX register](/statecharts/catalogue/fx.correspondent-settlement) follows a different boundary. It tracks principal exposure until final credit is allocated to the trade.",
      ],
      examples: [shell("Read the full integration offline", "flatline catalogue show finance.supplier-settlement --format bundle")],
    },
    {
      id: "payment-runs", heading: "One debit funds two payments in different currencies",
      paragraphs: [
        "The [Airwallex batch](/statecharts/catalogue/airwallex.batch-payments) sends €95 and US$125. The payer spends £81 and £102, including fees of £1 and £2. Check the final terms after approval and follow each booked transfer separately. If one payout fails, keep the other transfer ID.",
        "The [combined reconciliation](/statecharts/catalogue/finance.batch-reconciliation) links a posted £183 debit to an existing [Xero batch](/statecharts/catalogue/xero.batch-register) for £180 and a £3 expense. Both Xero markers must be current. The [late return](/catalogue/v1/finance.batch-reconciliation.brief.json?scenario=Late%20payout%20return) shows why earlier notices expire when a payout fails.",
        "For a different provider, check the [finance index](/catalogue/v1/finance.json) for each machine’s source rule and limits. Verify whether the API can create the proposed currencies, how it identifies a posted bank line and where reconciliation can happen. Change the adapter and rerun the disputed cases before changing the workflow.",
      ],
      table: {
        caption: "Evidence required for the example payment run",
        columns: ["Record", "Check", "What remains open"],
        rows: [
          ["Two transfers", "Each beneficiary, transfer ID, target amount and fee", "A booked transfer can still fail."],
          ["Bank debit", "Stable account transaction ID and −£183.00", "A matching amount cannot identify the batch."],
          ["Batch payments", "£80 and £100 in the bank currency", "The two original invoice amounts stay in EUR and USD."],
          ["Fee expense", "One authorised £3.00 spend record", "Both Xero reconciliation flags must still be checked."],
        ],
      },
    },
    {
      id: "provider-sync", heading: "When two systems can change the same record",
      paragraphs: [
        "In the [two-way contact sync](/statecharts/catalogue/xero.contact-sync), compare the last shared email with both current values. Import a Xero-only edit. Export an ERP-only edit once and verify it on readback. If the webhook echoes the same email, advance the checkpoint without sending another update.",
        "Keep [both edits for review](/catalogue/v1/xero.contact-sync.brief.json?scenario=Concurrent%20edits) when the values diverge. Process intervening webhook ranges for unrelated contacts so their events do not look like a gap.",
        "Money requires different evidence. For [post-funded FX settlement](/statecharts/catalogue/fx.postfunded-settlement), wait for the exact conversion status and both wallet postings. Restoring the available balance only addresses the funding shortfall.",
      ],
    },
    {
      id: "receipts", heading: "A reconciled receipt can leave an invoice open",
      paragraphs: [
        "A customer sends €100 for two invoices of €70 and €50. In the [ERPNext receipt](/statecharts/catalogue/erpnext.receivable-sync), the first invoice closes and the second still has €20 due. A customer total alone would miss an allocation to the wrong invoice.",
        "The two slices have a combined carrying value of $110. The bank converts the payment to $112 and takes a $1.50 fee. The statement should show $110.50. The [exchange check](/statecharts/catalogue/erpnext.realised-fx) keeps the $2 gain separate from the fee.",
        "The bank and ERP readbacks may arrive in either order. Follow the [late cancellation](/catalogue/v1/erpnext.receivable-sync.brief.json?scenario=Cancellation%20after%20reconciliation) to see why a delayed notice cannot release the hold after a restart.",
        "Use [Wise](/statecharts/catalogue/wise.multi-currency-transfer) for a partial Swift return, [Stripe](/statecharts/catalogue/banking.stripe-reconciliation) for a net payout and [Business Central](/statecharts/catalogue/erp.business-central-sync) for a conditional invoice edit followed by posting and balance changes.",
      ],
    },
    {
      id: "handoff", heading: "Give the agent a case it can disprove",
      paragraphs: [
        "A scenario brief gives the agent one ordered trace, the decision owner, test command, source and limits. The [missing scan brief](/catalogue/v1/retail.parcel-dispatch.brief.json?scenario=Missing%20scan) is small enough to use on its own.",
        "An agent can fetch the brief from the [portal](/docs/quickstart#live-cluster) or read it offline. It can then compare the last guard in `scenario.steps` with the assertion in `reference.test`.",
        "A design can cite a related test. An API contract can share a reducer with other operations. Require the agent to identify which part of your proposed change is still untested. For the next step, [trace the callers with Blood](/docs/agents#inspect).",
      ],
      examples: [
        shell("Fetch one scenario from the local portal", `curl -fsSG http://127.0.0.1:3000/catalogue/v1/retail.parcel-dispatch.brief.json \\
  --data-urlencode 'scenario=Missing scan'`),
        shell("Read the same trace offline from the checkout root", `node --input-type=module <<'JS'
import { entry } from "./apps/web/src/catalogue/library.ts"
import { agentBrief } from "./apps/web/src/catalogue/brief.ts"
const item = entry("retail.parcel-dispatch")
const scenario = item.scenarios.find(s => s.name === "Missing scan")
const brief = agentBrief(item, scenario)
console.log(JSON.stringify(brief))
JS`),
        { label: "Read-only investigation for a coding agent", language: "text", code: `Use the Missing scan brief for retail.parcel-dispatch.
Find the transition out of CheckingCustody. Compare parcel 63 with
parcel 64, both using label 22. Which exact assertion prevents a
shipment for the wrong parcel? What would fail if we checked only
the label? Run the cited test locally and report its executed count.
Return the file, symbol, state, command and remaining adapter risk.
Do not edit files, contact a carrier or move money.` },
      ],
    },
  ],
};
