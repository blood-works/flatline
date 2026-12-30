import type { PageProps } from "vessel-react";
import { Badge } from "../src/ui/Badge";
import { MetricTile } from "../src/ui/MetricTile";
import "../src/ui/Panel.css";
import "./page.css";

export function load() {
  return {
    families: [
      { name: "sim.payment.saga", queue: "sim.payments" },
      { name: "sim.order.fulfillment", queue: "sim.orders" },
      { name: "sim.doc.pipeline", queue: "sim.docs" },
      { name: "sim.batch.etl", queue: "sim.batch.parent" },
    ],
  };
}

export default function HomePage({ data }: PageProps<typeof load>) {
  return (
    <div className="fl-home-page">
      <title>Flatline · Durable Workflow Simulation Portal</title>
      <meta
        name="description"
        content="Interactive WebAssembly sandbox, live multi-service Blood cluster proxy, and zero-JS developer documentation for Flatline."
      />

      <section className="fl-home-hero">
        <div>
          <div className="fl-home-eyebrow-row">
            <Badge tone="cyan">WASM ABI v1</Badge>
            <Badge tone="ok">0 Imports</Badge>
            <Badge tone="violet">Live Hub Proxy</Badge>
          </div>
          <h1 className="fl-home-title">Crash-resilient durable workflows, proven in real time.</h1>
          <p className="fl-home-lead">
            Flatline pairs pure deterministic Blood 0.0.28 state machines with linear dispatch tickets,
            explicit UnknownOutcome reconciliation, and dual execution modes: an offline freestanding
            WebAssembly sandbox and a live SQLite/PostgreSQL cluster hub.
          </p>
          <div className="fl-home-actions">
            <a href="/docs" className="fl-home-primary">
              Read Zero-JS Docs
            </a>
            <a href="/docs/api-reference" className="fl-home-secondary">
              WASM ABI &amp; API
            </a>
            <a href="/llms.txt" className="fl-home-secondary">
              /llms.txt
            </a>
          </div>
        </div>

        <div className="fl-home-metrics">
          <MetricTile label="Bank Conservation" value="800,000" detail="8 accounts + clearing escrow" tone="ok" />
          <MetricTile label="SKU Conservation" value="240" detail="6 SKUs × 40 finite units" tone="ok" />
          <MetricTile label="Double Executions" value="0" detail="Idempotency oracle invariant" tone="cyan" />
          <MetricTile label="Docs Initial JS" value="0 B" detail="Enforced in vessel.config.json" tone="cyan" />
        </div>
      </section>

      <section className="fl-home-grid">
        <section className="fl-panel">
          <header className="fl-panel-header">
            <h2 className="fl-panel-title">Simulated Workflow Families</h2>
            <Badge tone="neutral">4 Machines</Badge>
          </header>
          <div className="fl-panel-body">
            <ul className="fl-home-flow-list">
              {data.families.map((flow) => (
                <li key={flow.name} className="fl-home-flow-item">
                  <span className="fl-home-flow-name">{flow.name}</span>
                  <span className="fl-home-flow-queue">{flow.queue}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="fl-panel">
          <header className="fl-panel-header">
            <h2 className="fl-panel-title">Tactical C2 Foundation Ready</h2>
            <Badge tone="warn">Task 5 Mount</Badge>
          </header>
          <div className="fl-panel-body">
            <p className="fl-home-note">
              The 5-layer Vessel React foundation, security-hardened <code>/api/live/*</code> proxy,
              freestanding <code>wasmBridge.ts</code> loader, dual-source <code>SimController</code> store,
              and zero-JS <code>/docs</code> hub are active. The interactive Three.js battlefield viewport
              mounts here next without modifying server proxy or docs routes.
            </p>
          </div>
        </section>
      </section>
    </div>
  );
}
