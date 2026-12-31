import { Badge } from "../../ui/Badge";
import { CodeBlock } from "../../ui/CodeBlock";
import { MetricTile } from "../../ui/MetricTile";
import styles from "./MarketingSections.module.css";

const GUARANTEES = [
  {
    tag: "INVARIANT 01",
    title: "Never silently retry UnknownOutcome",
    body: "Crashed or lease-expired InFlight activities transition straight to UnknownOutcome and wait for explicit reconcile_intent(). Non-idempotent side effects never replay blind.",
  },
  {
    tag: "INVARIANT 02",
    title: "Linear DispatchTicket accountability",
    body: "DispatchTicket is a linear struct sealed to flatline.workflow. Blood's type system requires consuming every lease via complete_activity, fail_activity*, or mark_unknown_outcome.",
  },
  {
    tag: "INVARIANT 03",
    title: "Fencing & optimistic concurrency",
    body: "Workflow commits require matching expected_revision while intent settlements check monotonic expected_attempt, preventing stale workers from overwriting fresh state.",
  },
  {
    tag: "INVARIANT 04",
    title: "Zero-import freestanding WASM core",
    body: "flatline.state, flatline.patterns, and flatline.sim.core carry zero host I/O capabilities and compile straight to wasm32-unknown-unknown with zero imports.",
  },
] as const;

const PROOF_ROWS = [
  {
    cohort: "Primary 4-backend soak",
    backends: "200 Memory · 50 SimFs · 5 NVMe SQLite · 3 live PG 16",
    seeds: "258",
    workflows: "17,416",
    transitions: "59,966",
    crashes: "6,340",
    powerCuts: "220",
    doubleExec: "0",
    total: false,
  },
  {
    cohort: "Extended adversarial chaos",
    backends: "Memory + heavy SimFs WAL+FULL disk faults",
    seeds: "320",
    workflows: "24,181",
    transitions: "84,516",
    crashes: "12,855",
    powerCuts: "80",
    doubleExec: "0",
    total: false,
  },
  {
    cohort: "Combined verified corpus",
    backends: "All 4 stores · 6 continuous oracles · 100% drained",
    seeds: "578",
    workflows: "41,597",
    transitions: "144,482",
    crashes: "19,195",
    powerCuts: "300",
    doubleExec: "0",
    total: true,
  },
] as const;

const CLI_SNIPPET = `# Run the multi-service local mesh (SQLite WAL + hub + 2 workers + producer)
blood --frozen run flatline.sim.main -- serve --sqlite ./flatline-live.db --port 8081

# Run deterministic VOPR power-cut stress simulation across 5 seeds
blood --frozen run flatline.sim.main -- run --profile combined --seeds 0:5 --store simfs --json

# Export all 4 @derive(verify.Statechart) Mermaid state machines
blood --frozen run flatline.sim.main -- statecharts --json`;

const HTTP_SNIPPET = `# With the Vessel portal running on port 3000, submit a local demo event
curl -sS -X POST http://127.0.0.1:3000/api/live/live/events \\
  -H 'content-type: application/json' \\
  -d '{"family":"payment","emitter_label":"quickstart"}'

# Inspect live cluster stats, workers, and zero-double-exec oracle
curl -sS http://127.0.0.1:3000/api/live/live/stats

# Scrape real Prometheus 0.0.4 histograms and counters
curl -sS http://127.0.0.1:3000/api/live/metrics | head -n 20`;

export function MarketingSections() {
  return (
    <div className={styles.wrap}>
      <section className={styles.intro}>
        <div>
          <div className={styles.eyebrowRow}>
            <Badge tone="cyan">Built in Blood 0.0.28</Badge>
            <Badge tone="ok">Flatline v0.1.0</Badge>
            <Badge tone="violet">15 Workspace Packages</Badge>
          </div>
          <h1 className={styles.h1}>Durable workflows tested through outages.</h1>
          <p className={styles.lead}>
            Flatline is a native Blood state machine and crash-resilient workflow kernel. Every
            transition is guarded by optimistic concurrency, every worker lease is tracked as a
            linear <code>DispatchTicket</code>, and every crashed in-flight activity stops inside
            an explicit <code>UnknownOutcome</code> shield instead of silently re-running.
          </p>
          <div className={styles.ctaRow}>
            <a href="/docs" className={styles.ctaPrimary}>
              Read Documentation
            </a>
            <a href="/docs/api-reference" className={styles.ctaSecondary}>
              WASM ABI &amp; HTTP API
            </a>
            <a href="/docs/agents" className={styles.ctaSecondary}>
              AI Agent Guide
            </a>
            <a href="/llms.txt" className={styles.ctaSecondary}>
              /llms.txt
            </a>
          </div>
        </div>

        <div className={styles.kpiGrid}>
          <MetricTile
            label="Chaos Seeds Verified"
            value="578"
            detail="Memory · SQLite · SimFs · PG 16"
            tone="cyan"
          />
          <MetricTile
            label="Power Cuts Survived"
            value="300"
            detail="WAL + synchronous=FULL + SimFs"
            tone="ok"
          />
          <MetricTile
            label="Double Executions"
            value="0"
            detail="41,597 workflows · 144,482 tx"
            tone="ok"
          />
          <MetricTile
            label="Docs Initial JS"
            value="0 B"
            detail="Enforced in vessel.config.json"
            tone="cyan"
          />
        </div>
      </section>

      <section className={styles.section} aria-labelledby="guarantees-heading">
        <div>
          <div className={styles.sectionEyebrow}>Compile-Time &amp; Runtime Safety</div>
          <h2 id="guarantees-heading" className={styles.h2}>
            Four guarantees enforced across every store
          </h2>
        </div>
        <div className={styles.guaranteeGrid}>
          {GUARANTEES.map((g) => (
            <article key={g.tag} className={styles.card}>
              <span className={styles.cardTag}>{g.tag}</span>
              <h3 className={styles.cardTitle}>{g.title}</h3>
              <p className={styles.cardBody}>{g.body}</p>
            </article>
          ))}
        </div>
      </section>

      <section className={styles.section} aria-labelledby="vopr-heading">
        <div className={styles.sectionHeader}>
          <div>
            <div className={styles.sectionEyebrow}>Deterministic Verification</div>
            <h2 id="vopr-heading" className={styles.h2}>
              578-seed VOPR &amp; power-cut proof corpus
            </h2>
          </div>
          <Badge tone="ok">100% Drained · 0 Violations</Badge>
        </div>
        <p className={styles.sectionDesc}>
          Four concurrent workflow families (<code>PaymentSaga</code>,{" "}
          <code>OrderFulfillment</code>, <code>DocPipeline</code>, and <code>BatchETL</code>)
          share a double-entry 8-account bank (800,000) and 6-SKU inventory oracle (240 units) under
          periodic worker crashes, duplicate webhooks, disk write errors, and simulated power cuts.
        </p>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Cohort</th>
                <th scope="col">Backends</th>
                <th scope="col">Seeds</th>
                <th scope="col">Workflows</th>
                <th scope="col">Transitions</th>
                <th scope="col">Crashes</th>
                <th scope="col">Power Cuts</th>
                <th scope="col">Double-Exec</th>
              </tr>
            </thead>
            <tbody>
              {PROOF_ROWS.map((row) => (
                <tr key={row.cohort} className={row.total ? styles.totalRow : undefined}>
                  <td>{row.cohort}</td>
                  <td>{row.backends}</td>
                  <td className={styles.numCell}>{row.seeds}</td>
                  <td className={styles.numCell}>{row.workflows}</td>
                  <td className={styles.numCell}>{row.transitions}</td>
                  <td className={styles.numCell}>{row.crashes}</td>
                  <td className={styles.numCell}>{row.powerCuts}</td>
                  <td className={styles.okText}>{row.doubleExec}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="arch-heading">
        <div>
          <div className={styles.sectionEyebrow}>Dual-Engine Topology</div>
          <h2 id="arch-heading" className={styles.h2}>
            Multi-service Blood architecture
          </h2>
        </div>
        <div className={styles.archFrame}>
          <svg
            viewBox="0 0 980 260"
            className={styles.archSvg}
            role="img"
            aria-label="Flatline multi-service architecture: browser connects to Vessel /api/live proxy forwarding to flatline-hub backed by SQLite WAL or PostgreSQL 16 and polled by worker-alpha and worker-beta, alongside the zero-import flatline_sim.wasm browser sandbox."
          >
            <defs>
              <marker id="arrowCyan" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#22d3ee" />
              </marker>
              <marker id="arrowEmerald" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#10b981" />
              </marker>
              <marker id="arrowViolet" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#a78bfa" />
              </marker>
            </defs>

            {/* Browser console */}
            <rect x="24" y="42" width="176" height="84" rx="10" fill="#0d1524" stroke="#22d3ee" strokeOpacity="0.55" />
            <text x="112" y="72" textAnchor="middle" fill="#67e8f9" fontSize="11" fontFamily="monospace" fontWeight="700">BROWSER · WEBGL2</text>
            <text x="112" y="94" textAnchor="middle" fill="#e6edf7" fontSize="13" fontWeight="700">Workflow console</text>
            <text x="112" y="112" textAnchor="middle" fill="#94a3b8" fontSize="10" fontFamily="monospace">Three.js + telemetry</text>

            {/* WASM Sandbox */}
            <rect x="24" y="160" width="176" height="72" rx="10" fill="#0a1222" stroke="#a78bfa" strokeOpacity="0.55" />
            <text x="112" y="186" textAnchor="middle" fill="#c4b5fd" fontSize="10" fontFamily="monospace" fontWeight="700">ZERO-IMPORT WASM</text>
            <text x="112" y="206" textAnchor="middle" fill="#e6edf7" fontSize="12" fontWeight="700">flatline_sim.wasm</text>
            <text x="112" y="222" textAnchor="middle" fill="#94a3b8" fontSize="9.5" fontFamily="monospace">Private offline sandbox</text>

            {/* Proxy */}
            <rect x="256" y="42" width="184" height="84" rx="10" fill="#0d1524" stroke="#38bdf8" strokeOpacity="0.48" />
            <text x="348" y="72" textAnchor="middle" fill="#7dd3fc" fontSize="10" fontFamily="monospace" fontWeight="700">VESSEL SERVER PROXY</text>
            <text x="348" y="94" textAnchor="middle" fill="#e6edf7" fontSize="13" fontWeight="700">/api/live/*</text>
            <text x="348" y="112" textAnchor="middle" fill="#94a3b8" fontSize="9.5" fontFamily="monospace">Allowlist · 64K · 20/min</text>

            {/* Hub */}
            <rect x="498" y="42" width="176" height="84" rx="10" fill="#0d1524" stroke="#10b981" strokeOpacity="0.58" />
            <text x="586" y="72" textAnchor="middle" fill="#6ee7b7" fontSize="10" fontFamily="monospace" fontWeight="700">HTTP HUB &amp; ADMIN</text>
            <text x="586" y="94" textAnchor="middle" fill="#e6edf7" fontSize="13" fontWeight="700">flatline-sim hub</text>
            <text x="586" y="112" textAnchor="middle" fill="#94a3b8" fontSize="9.5" fontFamily="monospace">/live/* · /metrics · /admin</text>

            {/* Store */}
            <rect x="742" y="42" width="214" height="84" rx="10" fill="#091826" stroke="#22d3ee" strokeOpacity="0.65" />
            <text x="849" y="72" textAnchor="middle" fill="#67e8f9" fontSize="10" fontFamily="monospace" fontWeight="700">DURABLE STORE (29 OPS)</text>
            <text x="849" y="94" textAnchor="middle" fill="#e6edf7" fontSize="13" fontWeight="700">SQLite WAL / PG 16</text>
            <text x="849" y="112" textAnchor="middle" fill="#94a3b8" fontSize="9.5" fontFamily="monospace">OCC revision + attempt fence</text>

            {/* Producer */}
            <rect x="498" y="160" width="176" height="72" rx="10" fill="#0d1524" stroke="#f59e0b" strokeOpacity="0.48" />
            <text x="586" y="186" textAnchor="middle" fill="#fcd34d" fontSize="10" fontFamily="monospace" fontWeight="700">EVENT PRODUCER</text>
            <text x="586" y="206" textAnchor="middle" fill="#e6edf7" fontSize="12" fontWeight="700">flatline-sim producer</text>
            <text x="586" y="222" textAnchor="middle" fill="#94a3b8" fontSize="9.5" fontFamily="monospace">POST /live/events</text>

            {/* Workers */}
            <rect x="742" y="160" width="214" height="72" rx="10" fill="#0d1524" stroke="#10b981" strokeOpacity="0.52" />
            <text x="849" y="186" textAnchor="middle" fill="#6ee7b7" fontSize="10" fontFamily="monospace" fontWeight="700">LEASED RUNNERS</text>
            <text x="849" y="206" textAnchor="middle" fill="#e6edf7" fontSize="12" fontWeight="700">worker-alpha · worker-beta</text>
            <text x="849" y="222" textAnchor="middle" fill="#94a3b8" fontSize="9.5" fontFamily="monospace">SKIP LOCKED + DispatchTicket</text>

            {/* Connectors */}
            <line x1="112" y1="126" x2="112" y2="156" stroke="#a78bfa" strokeWidth="1.8" markerEnd="url(#arrowViolet)" />
            <line x1="200" y1="84" x2="252" y2="84" stroke="#22d3ee" strokeWidth="1.8" markerEnd="url(#arrowCyan)" />
            <line x1="440" y1="84" x2="494" y2="84" stroke="#22d3ee" strokeWidth="1.8" markerEnd="url(#arrowCyan)" />
            <line x1="674" y1="84" x2="738" y2="84" stroke="#10b981" strokeWidth="1.8" markerEnd="url(#arrowEmerald)" />
            <line x1="586" y1="160" x2="586" y2="130" stroke="#22d3ee" strokeWidth="1.8" markerEnd="url(#arrowCyan)" />
            <line x1="849" y1="160" x2="849" y2="130" stroke="#10b981" strokeWidth="1.8" markerEnd="url(#arrowEmerald)" />
          </svg>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="quickstart-heading">
        <div>
          <div className={styles.sectionEyebrow}>Run Locally</div>
          <h2 id="quickstart-heading" className={styles.h2}>
            Blood CLI &amp; HTTP quickstart
          </h2>
        </div>
        <div className={styles.snippetGrid}>
          <CodeBlock label="Start cluster & run VOPR checks" language="sh" code={CLI_SNIPPET} />
          <CodeBlock label="Exercise live API & Prometheus" language="sh" code={HTTP_SNIPPET} />
        </div>
      </section>

      <section className={styles.bottomCta}>
        <div>
          <h2 className={styles.bottomTitle}>Explore the zero-JS documentation hub</h2>
          <p className={styles.bottomSub}>
            Pure HTML references for engineers and autonomous agents — plus machine-readable{" "}
            <code>/llms.txt</code> and Blood 0.0.28 skill conventions.
          </p>
        </div>
        <div className={styles.ctaRow}>
          <a href="/docs" className={styles.ctaPrimary}>
            Open /docs
          </a>
          <a href="/docs/agents" className={styles.ctaSecondary}>
            AI Agent Skills
          </a>
        </div>
      </section>
    </div>
  );
}
