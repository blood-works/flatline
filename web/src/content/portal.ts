import { flowLinks, paymentBrief } from "./flowLinks.ts";

// Short, stable reading guides for interactive pages. Never cache live readings here.
export const portal = [
  {
    path: "/", title: "Flatline for Blood",
    body: "[Build business logic with an agent](/docs), [recover a payment](/docs/payment-recovery) or [trace its safety test](/docs/agents). The homepage shows a synthetic stock reservation, a measured simulation feed and historical native measurements. Use [the repository](https://github.com/blood-works/flatline) for the implementation.",
  },
  {
    path: "/why", title: "Why Blood and Flatline",
    body: "Use compiler queries to trace ownership, explicit effects and direct callers. Define what the worker may do when it loses a reply. A known pre-submission outage can permit a delayed retry. An ambiguous payment needs its original provider receipt. [Inspect the engineering method](/docs/agents#inspect) and [test the model](/docs/verification).",
  },
  {
    path: "/statecharts", title: "Statecharts",
    body: `Give your AI agents the context to build fault-tolerant systems. [Browse statecharts](/statecharts/catalogue) or [download the payment recovery brief](${paymentBrief}) for the rules and tests that prevent a duplicate debit. [Learn to read a statechart](/academy). These seven synthetic examples use in-memory TypeScript checkpoints, seeded WASM sessions or a labelled recorded fallback. The related records illustrate decisions that may use different fixtures. No provider accounts are connected.`,
    links: [
      ["stock", "Backorders", "One delivery received twice must produce one pick request."],
      ["enrichment", "AI enrichment", "Preserve the approval after a known pre-submission outage."],
      ["supply", "Stock reservation", "Check the reservation before committing more units."],
      ["trade", "Trade settlement", "Find the debit before crediting the seller."],
      ["shop", "Order fulfilment", "Verify the original carrier booking."],
      ["document", "Document review", "Check for an existing index entry before retrying."],
      ["batch", "Batch processing", "Resolve the outstanding child before merging."],
    ].map(([key, title, rule]) => {
      const link = flowLinks[key as keyof typeof flowLinks];
      return [key, title, rule + " [" + link.label + "](" + link.guide + ") · [Related record](/catalogue/v1/" + link.id + ".md)"];
    }),
  },
  {
    path: "/reliability", title: "Live simulations",
    body: "The continuous soak test follows [European order flow](/reliability#orders) through simulated outages in Manchester, Rotterdam and Leipzig. Inspect the [service topology](/reliability#deployment) and [test method](/reliability#method). GET /api/reliability returns a window of frames. Elapsed time runs from started_ms to sampled_ms and includes interruptions. The open order trace leaves gaps between missing samples. GET /api/history returns aggregate evidence or null when unconfigured. Check freshness, reporting services, gaps and mismatches before interpreting counts. [Read the audit procedure](/docs/operations#evidence). Process uptime and regional audit coverage cannot establish user availability.",
  },
  {
    path: "/performance", title: "Performance and recovery evidence",
    body: "Historical results at revision 803eec3 on Apple M5 Pro, 48 GiB, macOS 26.5.1, Blood 0.0.28. [Native log](/evidence/native.txt) reports median and p95 nanoseconds per iteration over 50 samples per operation. [Storage log](/evidence/storage.txt) covers five seeds per store with cuts on SimFs only. [Reproduction script](/evidence/storage.sh.txt). These runs measure specific workloads and simulated faults. They cannot predict production throughput or availability.",
  },
  {
    path: "/sponsor", title: "Maintenance sponsorship",
    body: "The [maintenance proposal](/maintenance.txt) describes a proposed comparison of lost acknowledgements on SQLite and PostgreSQL across Blood releases. See [current evidence](/performance#storage) for the completed simulation. The proposal makes no claim of completed cross-release coverage or sponsorship.",
  },
];

export function markdownPath(path: string) {
  return path === "/" ? "/markdown/home" : "/markdown" + path;
}
