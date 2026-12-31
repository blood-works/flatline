import { Fragment, useEffect, useRef, useState, type Ref } from "react";
import { useAnimation } from "../site/useAnimation";
import type { ChartKind, loadCharts, Status } from "./controller";
import "./flows.css";

type Charts = Awaited<ReturnType<typeof loadCharts>>;
type Example = { title: string; heading: string; description: string; path: string[] };
const cases: Record<ChartKind, Example> = {
  stock: {
    title: "Backorders",
    heading: "Fill a backorder when stock arrives.",
    description:
      "A customer orders two filters. The warehouse has none. A delivery of five restarts the order. Even if the delivery notice arrives twice, the warehouse gets one pick request for two filters.",
    path: [
      "Web order",
      "Check stock",
      "Save order",
      "Receive stock",
      "Recheck",
      "Reserve",
      "Send to fulfilment",
    ],
  },
  enrichment: {
    title: "AI enrichment",
    heading: "Resume AI enrichment after an outage.",
    description:
      "A reviewer corrects a company name extracted from a case file. The AI service goes offline before submission. A new worker restores the approval and retries on schedule, without repeating the review.",
    path: [
      "Read file",
      "Extract entities",
      "Review",
      "Approve",
      "Service outage",
      "Restore",
      "Retry",
      "Index",
    ],
  },
  supply: {
    title: "Stock reservation",
    heading: "Reserve stock once.",
    description:
      "The warehouse sets aside three parts. The worker crashes before it records the confirmation. Its replacement checks the original reservation and dispatches the order without taking another three parts from stock.",
    path: ["Order", "Reserve", "Lose confirmation", "Check stock", "Authorise", "Dispatch"],
  },
  trade: {
    title: "Trade settlement",
    heading: "Settle a trade once.",
    description:
      "The ledger debits 2,662 units from the buyer’s account. The reply never arrives. A replacement worker finds the debit in the ledger and credits the seller without charging the buyer again.",
    path: ["Match tickets", "Debit", "Check ledger", "Credit", "Settle"],
  },
  shop: {
    title: "Order fulfilment",
    heading: "Ship one parcel per order.",
    description:
      "The carrier collects a parcel but the warehouse never gets a receipt. The ERP finds the original shipment and returns its tracking number to Amazon or eBay. No replacement leaves the warehouse.",
    path: [
      "Import order",
      "Reserve",
      "Authorise",
      "Pick and pack",
      "Confirm dispatch",
      "Capture payment",
    ],
  },
  document: {
    title: "Document review",
    heading: "Keep the reviewer’s decision.",
    description:
      "Two scans leave the text unclear. A reviewer approves the document, then the indexing worker crashes. Its replacement checks the index and adds the missing entry without asking for another review.",
    path: ["Read twice", "Human review", "Index", "Verify missing entry", "Retry"],
  },
  batch: {
    title: "Batch processing",
    heading: "Retry only the failed job.",
    description:
      "Four jobs build one report. Job 2 stops while the others finish. Flatline saves their results, confirms that job 2 never ran and retries it before merging all four results.",
    path: ["Split into four jobs", "Check job 2", "Retry job 2", "Wait for all four", "Merge"],
  },
};
const examples = Object.keys(cases) as ChartKind[];
const counters: Record<ChartKind, [string, string, string]> = {
  stock: ["Available", "Reserved", "Pick requests"],
  enrichment: ["Extractions", "Approvals", "Indexed"],
  supply: ["Available", "Reserved", "Dispatched"],
  shop: ["Available", "Reserved", "Dispatched"],
  trade: ["Buyer", "In clearing", "Seller"],
  document: ["First read", "Second read", "Indexed"],
  batch: ["Pending", "Succeeded", "Failed"],
};

// Mount a new line only when its explanation changes. A balance update within
// the same state must not restart the reveal.
function Explanation({ status }: { status?: Status }) {
  return (
    <p
      key={status?.message}
      className={"flowMessage " + (status?.tone ?? "") + (status?.animate ? " changed" : "")}
    >
      {status?.message.split(" ").map((word, i) => (
        <Fragment key={i}>
          {i > 0 ? " " : null}
          <span style={{ animationDelay: Math.min(i * 16, 144) + "ms" }}>{word}</span>
        </Fragment>
      ))}
    </p>
  );
}

function Chart({
  family,
  embedded,
  preview,
  charts,
  unavailable,
}: {
  family: ChartKind;
  embedded: boolean;
  preview?: Ref<HTMLDivElement>;
  charts?: Charts;
  unavailable: boolean;
}) {
  const { title, heading, description, path } = cases[family];
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<Status>();
  const [draw, setDraw] = useState<ReturnType<Charts["createChart"]>>(null);
  useEffect(() => {
    if (!canvas.current || !charts) return;
    const paint = charts.createChart(family, canvas.current, setStatus);
    setDraw(() => paint);
  }, [charts, family]);
  useAnimation(canvas, draw);
  const illustrative = family === "stock" || family === "enrichment";
  const source = !charts
    ? "summary"
    : illustrative
      ? "illustrative"
      : charts.recorded
        ? "recorded"
        : "wasm";
  return (
    <section
      className="flowSection"
      data-flow={family}
      id={embedded ? "replay" : family}
      data-source={source}
    >
      <div className="size flowIntro">
        <h2>{heading}</h2>
        <p>
          {description}
          {unavailable ? " Static example." : source === "recorded" ? " Showing a recorded run." : ""}
        </p>
      </div>
      <div className="flowSpace" ref={preview}>
        <canvas ref={canvas} role="img" aria-label={title + ". " + path.join(", then ") + "."} />
        <ol className="flowFallback">
          {path.map((label) => (
            <li key={label}>{label}</li>
          ))}
        </ol>
      </div>
      <div className="size flowResult">
        <Explanation status={status} />
        <dl>
          {counters[family].map((label, j) => {
            const value = status?.balances[j] ?? "—";
            return (
              <div key={label}>
                <dt>{label}</dt>
                <dd data-balance="" key={value} className={status?.animate ? "changed" : undefined}>
                  {value}
                </dd>
              </div>
            );
          })}
        </dl>
      </div>
    </section>
  );
}

export function FlowSections({ embedded = false }: { embedded?: boolean }) {
  const preview = useRef<HTMLDivElement>(null);
  const [charts, setCharts] = useState<Charts>();
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    function load() {
      import("./controller")
        .then(({ loadCharts }) => loadCharts(embedded ? ["supply"] : examples, signal))
        .then((result) => {
          if (!signal.aborted) setCharts(result);
        })
        .catch((err) => {
          if (!signal.aborted) {
            console.error("Unable to prepare Flatline examples", err);
            setUnavailable(true);
          }
        });
    }

    // The home hero can paint without downloading or starting the simulation engine.
    if (!preview.current) {
      load();
      return () => request.abort();
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting || signal.aborted) return;
      observer.disconnect();
      load();
    });
    observer.observe(preview.current);
    return () => {
      observer.disconnect();
      request.abort();
    };
  }, [embedded]);

  if (embedded) {
    return <Chart family="supply" embedded preview={preview} charts={charts} unavailable={unavailable} />;
  }
  return (
    <>
      <div className="size flowHeader">
        <h1>Statecharts</h1>
        <div className="flowLinks">
          {examples.map((k) => (
            <a key={k} href={"#" + k}>
              {cases[k].title}
            </a>
          ))}
        </div>
      </div>
      {examples.map((k) => (
        <Chart key={k} family={k} embedded={false} charts={charts} unavailable={unavailable} />
      ))}
      <div className="size origin">
        <h2>About these statecharts</h2>
        <p>
          The backorder and AI examples use simulated inputs and restore saved state in the browser. The
          other five workflows run in Flatline’s WebAssembly engine. Background traffic comes from
          recorded runs. External services, reviews and marketplace orders are simulated.
        </p>
        <div className="facts">
          <a className="line" href="/evidence/cases.json" download>
            Transfer and order traces
          </a>
          <a className="line" href="/evidence/extra.json" download>
            Document and batch traces
          </a>
          <a className="line" href="/evidence/traffic.json" download>
            Background traffic
          </a>
          <a className="line" href="/docs#unknown">
            Developer guide
          </a>
        </div>
      </div>
    </>
  );
}
