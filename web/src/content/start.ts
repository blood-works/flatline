import { caseStudy } from "../catalogue/brief.ts";
import { shell, type DocPage } from "./model.ts";

const { item } = caseStudy("retail.order-system", "Duplicate checkout messages");
const assertions = item.excerpt?.match(/    let dispatch = funding\.step[^]*?assert sending\.step\(\.Paid\(42, 18, 72\)\)\.is_rejected\(\)/)?.[0];
if (!assertions) throw Error("Missing OrderSystem dispatch assertions");

export const start: DocPage = {
  slug: "", shortTitle: "Developer handbook",
  title: "Build business logic with a coding agent",
  summary: "Give your agent a rule your business depends on. Use the Flatline catalogue to find a working pattern, Blood to inspect the code and local tests to check what happens when a worker fails.",
  sections: [
    {
      id: "assignment", heading: "One paid order should ship once",
      paragraphs: [
        "A warehouse gets two payment confirmations for order 42. If both trigger dispatch, two parcels leave. Ask your agent to work out which receipt it can trust before it changes the code.",
        "Give it the [order system bundle](/catalogue/v1/retail.order-system.bundle.json) and the [duplicate checkout brief](/catalogue/v1/retail.order-system.brief.json?scenario=Duplicate%20checkout%20messages). Paste this task into a coding agent in the [prepared checkout](/docs/quickstart#prerequisites).",
      ],
      code: { language: "text", label: "Get the agent task", code: `Read AGENTS.md and the local Blood skills. Check for Blood 0.0.28.
Follow retail.order-system from payment to warehouse dispatch.
Trace order 42, stock receipt 18 and capture 71 through OrderSystem.
Compare a repeated capture 71 with a conflicting capture 72.
Find the assertion that prevents a second dispatch. Run its test.
Report the symbol, command, executed count and untested assumptions.
Use local fixtures only. Leave files unchanged.` },
    },
    {
      id: "context", heading: "Find the pieces of your system",
      paragraphs: [
        "Search for the work your system does. Start with [systems](/statecharts/catalogue?level=System) for the overall design, then follow a child workflow to the decision you need. An agent can [search in JSON](/catalogue/v1/search?q=order&level=System) or use the CLI offline.",
        "Run these commands at the repository root after [setup](/docs/quickstart#prerequisites). The first command searches the local catalogue. The second prints the design and its Blood sources together.",
      ],
      code: shell("Find the order design and its source", `blood --frozen run flatline.cli.main -- --json catalogue search order --level System
blood --frozen run flatline.cli.main -- catalogue show retail.order-system --format bundle`),
      diagram: { caption: "Follow one branch of the order design", paths: [["Order system", "Parcel dispatch", "Carrier handover"]] },
      bullets: [
        "Read `architecture.links` for the evidence each child owes its parent. [View the handoffs in Mermaid](/catalogue/v1/retail.order-system.architecture.mmd).",
        "For each entry in `records`, read `reference.scope` and use `sources[record.sourceIndex]` to find the code. Select the smallest example that exercises the business rule.",
        "Give a second agent the [missing scan brief](/catalogue/v1/retail.parcel-dispatch.brief.json?scenario=Missing%20scan&step=3). Ask what the warehouse can do while custody is unknown. [Compare the evidence](/docs/catalogue#custody).",
      ],
    },
    {
      id: "test", heading: "Check the command the worker receives",
      paragraphs: [
        "The first payment authorises dispatch. An identical receipt does nothing. A different capture for the same order is a conflict. The test checks all three decisions, so a second dispatch cannot hide behind an unchanged order status.",
      ],
      examples: [
        { label: "OrderSystem · Three payment decisions", language: "blood", source: item.reference.test, code: assertions.replace(/^    /gm, "") },
        shell("Run the parent and child workflow tests", item.reference.command),
      ],
      callout: { tone: "info", title: "What these tests cover", body: item.reference.scope },
    },
    {
      id: "change", heading: "Adapt the pattern to your business",
      paragraphs: [
        "Suppose an order can ship from two warehouses. The example assumes one parcel. Ask the agent to write a failing test where the second parcel can leave and a duplicate for the first cannot. Decide who owns each parcel ID and how much can be refunded before implementing the change.",
        "Use [Blood’s signature and caller queries](/docs/agents#inspect) to locate the decision. Keep it in [flatline.state](/docs/state-machines#step). Have [flatline.workflow](/docs/durable-workflows#identity) record the intent before a worker contacts a carrier. If the reply goes missing, keep that parcel unresolved until someone verifies the original booking.",
      ],
      table: { caption: "Evidence to request with a change", columns: ["Failure to reproduce", "What the agent should demonstrate"], rows: [
        ["Repeated confirmation", "One dispatch per eligible parcel. Conflicting receipts are rejected."],
        ["Worker stops after booking", "The original key survives restart. No second booking while the outcome is unknown."],
        ["One warehouse is offline", "Unrelated work continues. Report the waiting orders and how long they waited."],
      ] },
    },
    {
      id: "patterns", heading: "Start from another business rule",
      paragraphs: [
        "For a document system, [keep approvals tied to the reviewed version](/docs/agent-tools#machine). For a data platform, [recover one failed partition](/docs/cookbook#parallel). For an integration, [recover changes made during a full import](/docs/storage#sqlite).",
        "Ask for a [counterexample](/docs/verification#model), a [restart test](/docs/storage#sqlite) and [evidence of service availability](/docs/operations#evidence). Record the exact commands, tests executed, skips and remaining gaps. A simulated recovery cannot establish a production uptime target.",
        "For automated discovery, give the agent [the reading list](/llms.txt), [section index](/docs.json) and [catalogue filters](/catalogue/v1/manifest.json). For a guided introduction to states and events, start at [State Academy](/academy).",
      ],
    },
  ],
};
