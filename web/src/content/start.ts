import { caseStudy } from "../catalogue/brief.ts";
import { shell, type DocPage } from "./model.ts";

const { item } = caseStudy("retail.order-system", "Duplicate checkout messages");
const assertions = item.excerpt?.match(/    let dispatch = funding\.step[^]*?assert sending\.step\(\.Paid\(42, 18, 72\)\)\.is_rejected\(\)/)?.[0];
if (!assertions) throw Error("Missing OrderSystem dispatch assertions");

export const cliInstall = "curl -fsSL https://flatline-erp.up.railway.app/install.sh | sh";

export const start: DocPage = {
  slug: "", shortTitle: "Developer handbook",
  title: "How agents build reliable systems",
  summary: "“Ship each paid order once, even if the bank sends two confirmations. If one warehouse goes offline, keep the others moving.” Your agent uses the Flatline catalogue to find a design, writes the rule in Blood and checks how it behaves under failure.",
  sections: [
    {
      id: "install", heading: "Install the Flatline CLI",
      code: shell("Install the signed CLI on macOS or Linux", cliInstall),
      paragraphs: [
        "The installer verifies a signed release and installs `flatline` in `~/.local/bin` without sudo. It supports Apple silicon Macs and Linux on ARM64 or x86-64 (glibc). You need curl, OpenSSL, tar and Python 3.10 or newer. Add `~/.local/bin` to PATH if needed. See the [agent guide](/docs/agents#skills) for local commands.",
      ],
    },
    {
      id: "assignment", heading: "One paid order, one parcel",
      paragraphs: [
        "Order 42 is packed. The payment confirmation arrives twice. To the customer, this is one purchase. To the warehouse, it could look like two instructions to ship.",
        "You decide what a second confirmation means. An identical receipt changes nothing. A different payment reference needs investigation. Your agent turns both cases into tests before changing dispatch.",
        "The agent can start with the [order system bundle](/catalogue/v1/retail.order-system.bundle.json) and its [duplicate checkout scenario](/catalogue/v1/retail.order-system.brief.json?scenario=Duplicate%20checkout%20messages). They connect the business rule to the Blood source and the operations each decision permits.",
      ],
      code: { language: "text", label: "Duplicate dispatch investigation", code: `Read AGENTS.md and the local Blood skills. Check for Blood 0.0.28.
Follow retail.order-system from payment to warehouse dispatch.
Trace order 42, stock receipt 18 and capture 71 through OrderSystem.
Compare a repeated capture 71 with a conflicting capture 72.
Find the assertion that prevents a second dispatch. Run its test.
Retain source, command, executed count and limits with the change.
Explain any customer impact or policy decision still needed.
Use local fixtures only. Leave files unchanged.` },
    },
    {
      id: "context", heading: "Where Bun, Blood and Flatline fit",
      paragraphs: [
        "Imagine a checkout written in TypeScript with Bun. It sends an order ID to a Blood service over HTTP. Flatline keeps the order’s progress and the work still owed. A worker can pick up a stored request after the checkout process has gone away.",
        "Bun is one possible client. The [working example](/docs/quickstart#bun) uses the Flatline demo’s HTTP interface. The workflow lives in the Blood service, where the agent can [trace callers](/docs/agents#inspect), change a decision and test what happens if the worker disappears.",
      ],
      diagram: { caption: "The path of a checkout request", paths: [["Bun checkout", "Blood service", "Flatline store", "Worker"]] },
      bullets: [
        "The [system](/statecharts/catalogue/retail.order-system#components) connects payment, stock and dispatch. It tells the agent which parts of a change can affect each other.",
        "The [parcel workflow](/statecharts/catalogue/retail.parcel-dispatch#components) tracks who has the parcel. A label alone cannot establish that the carrier collected it.",
        "The [handover machine](/statecharts/catalogue/retail.carrier-handover#scenarios) checks the parcel and label together. A scan for the next box leaves this one waiting.",
      ],
      code: shell("Find the order design and its source", `blood --frozen run flatline.cli.main -- --json catalogue search order --level System
blood --frozen run flatline.cli.main -- catalogue show retail.order-system --format bundle`),
    },
    {
      id: "test", heading: "What stops a second parcel?",
      paragraphs: [
        "Two versions of the code could both say “dispatching”. One could still send the warehouse a second instruction. The agent checks the commands the code emits. In this catalogue example, the first receipt authorises dispatch, the repeat is ignored and the conflicting receipt is rejected.",
      ],
      guarantee: {
        given: "The OrderSystem fixture for order 42, allocation 18 and capture 71.",
        required: "Accept the first payment and emit the dispatch command. Ignore the identical receipt and reject capture 72.",
        forbidden: "A second dispatch from either follow-up event.",
        excludes: "Physical delivery, carrier deduplication and crash recovery in a deployed store.",
      },
      examples: [
        { label: "OrderSystem · Three payment decisions", language: "blood", source: item.reference.test, code: assertions.replace(/^    /gm, "") },
        shell("Run the parent and child workflow tests", item.reference.command),
      ],
    },
    {
      id: "change", heading: "Then the business opens a second warehouse",
      paragraphs: [
        "Now one order can legitimately leave in two boxes. The old rule would block the second parcel. This is where the agent needs a decision from you. Can the first box leave while the other warehouse is offline? Can the customer cancel just the delayed part?",
        "If partial shipment is allowed, the agent can propose a dispatch key for each parcel, keep the original payment reference and add a test for two valid shipments plus one duplicate. The [missing scan scenario](/docs/catalogue#custody) gives it a failure to handle before a refund can begin.",
      ],
      table: { caption: "What changes for the customer", columns: ["When this happens", "The proposed policy"], rows: [
        ["A confirmation arrives twice", "Each eligible parcel still gets one dispatch instruction."],
        ["A carrier accepts a booking but loses the reply", "That parcel waits for confirmation. The warehouse avoids a second booking."],
        ["One warehouse is offline", "The other can ship its parcel. The customer sees which part is delayed."],
      ] },
    },
    {
      id: "performance", heading: "How fast can the healthy warehouse keep shipping?",
      paragraphs: [
        "Suppose the business wants 99 of every 100 orders at the healthy warehouse dispatched within two minutes, even during an outage. That gives the agent a workload to model and a deadline to measure. A fast decision in isolation says little about time spent waiting in a queue.",
        "The agent can vary [worker limits](/docs/operations#limits), interrupt a dependency and compare completion times, duplicate bookings and cost per completed order. More workers may shorten the queue or overwhelm the carrier. The useful answer is which configuration meets the target at the lower cost.",
        "Two minutes is an example target. Flatline’s [published measurements](/performance) cover specific workloads. A proposed deployment still needs measurements at its own traffic levels, including [recovery after the backlog builds](/docs/operations#availability).",
      ],
    },
    {
      id: "patterns", heading: "What comes back to you",
      paragraphs: [
        "A useful update might read “The second warehouse can keep shipping. Six parcels still lack a carrier receipt. Should we offer customers a split delivery or hold the whole order?” The figures here are illustrative. The question is a business decision.",
        "The agent keeps the tests, failure traces and unresolved assumptions alongside the change. A second agent can follow the [same scenario](/catalogue/v1/retail.parcel-dispatch.brief.json?scenario=Missing%20scan&step=3) and challenge the implementation. The [agent index](/llms.txt) and [structured guide index](/docs.json) supply that context.",
        "The same approach applies to [publishing an approved report](/docs/agent-tools#machine), [recovering a failed import](/docs/cookbook#parallel) and [a payment with a missing receipt](/docs/payment-recovery). [State Academy](/academy) shows these decisions in motion.",
      ],
    },
  ],
};
