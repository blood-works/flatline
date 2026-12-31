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
  summary: "Order 42 is paid. The depot printed label 22 and called the carrier. Then the scanner went offline. A customer wants a refund. Before an agent changes the retry code, find the event that tells you who has the parcel.",
  diagram: { caption: "One parcel, two possible outcomes", paths: [
    ["Missing scan", "Carrier proves collection", "Publish tracking"],
    ["Missing scan", "Collection ruled out", "Verify depot custody", "Start reversal"],
  ] },
  sections: [
    {
      id: "map", heading: "Start with the decision you cannot undo",
      paragraphs: [
        "A refund would move money. Releasing the stock would let another customer buy a parcel that might be in the van. The safe first change is a test that blocks both actions while custody is unknown.",
        "Open the [order system](/statecharts/catalogue/retail.order-system#components). Follow dispatch into [the parcel workflow](/statecharts/catalogue/retail.parcel-dispatch#components), then into [carrier handover](/statecharts/catalogue/retail.carrier-handover#scenarios). Each page answers a narrower question. Follow Used by to see what depends on the answer.",
        "In the [interactive parcel chart](/replay/retail.parcel-dispatch?scenario=Missing%20scan), pack the parcel, accept the label and lose the scan. Compare a verified scan with a verified refusal. Open Agent brief at the fork to share exactly what the warehouse knows so far.",
        "Run the commands below from the [prepared checkout](/docs/quickstart#prerequisites). The Blood blocks are excerpts from the linked tests. This exercise uses synthetic receipts and makes no carrier requests.",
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
    {
      id: "handoff", heading: "Give the agent a case it can disprove",
      paragraphs: [
        "In any catalogue entry, open a scenario and choose its agent brief. Each brief includes one ordered trace, the decision owner, test command, source and limits. The [missing scan brief](/catalogue/v1/retail.parcel-dispatch.brief.json?scenario=Missing%20scan) is small enough to use on its own.",
        "Choose either command. The first reads a [local portal](/docs/quickstart#live-cluster) on port 3000. The second uses Node 22.24+ from the checkout root with no server. In both results, find the last step in `scenario.steps` and compare its guard with the test in `reference.test`.",
        "A design can cite a related test. An API contract can share a reducer with other operations. Require the agent to identify which part of your proposed change is still untested. For the next step, [trace the callers with Blood](/docs/agents#inspect).",
      ],
      examples: [
        shell("Fetch one scenario from the local portal", `curl -fsSG http://127.0.0.1:3000/catalogue/v1/retail.parcel-dispatch.brief.json \\
  --data-urlencode 'scenario=Missing scan'`),
        shell("Read the same trace offline from the checkout root", `node --input-type=module <<'JS'
import { entry } from "./web/src/catalogue/library.ts"
import { agentBrief } from "./web/src/catalogue/brief.ts"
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
