import { CLI_SNIPPET, HTTP_SNIPPET } from "../../content/consoleExamples.ts";
import styles from "./MarketingSections.module.css";

const GUARANTEES = [
  {
    title: "Check before retrying",
    body: <>If a worker crashes or its lease expires, an in-flight activity enters <code>UnknownOutcome</code>. Check the provider’s record and call <code>reconcile_intent()</code> before deciding whether to retry.</>,
  },
  {
    title: "Account for every lease",
    body: <>Blood requires a worker to consume its linear <code>DispatchTicket</code> with <code>complete_activity</code>, <code>fail_activity*</code> or <code>mark_unknown_outcome</code>.</>,
  },
  {
    title: "Reject stale writes",
    body: <>Flatline checks <code>expected_revision</code> on workflow commits and <code>expected_attempt</code> on intent settlements. A late worker cannot overwrite a newer result.</>,
  },
] as const;

const MEASURES = [
  ["seeds", "Seeds"],
  ["workflows", "Workflows"],
  ["transitions", "Transitions"],
  ["crashes", "Crashes"],
  ["powerCuts", "Power cuts"],
  ["doubleExec", "Double executions"],
] as const;

const PROOF_ROWS = [
  {
    cohort: "Four storage backends",
    backends: "200 in memory, 50 on SimFs, 5 on NVMe SQLite and 3 on PostgreSQL 16",
    seeds: "258",
    workflows: "17,416",
    transitions: "59,966",
    crashes: "6,340",
    powerCuts: "220",
    doubleExec: "0",
    total: false,
  },
  {
    cohort: "Additional disk fault tests",
    backends: "Memory and SimFs with SQLite WAL and synchronous = FULL",
    seeds: "320",
    workflows: "24,181",
    transitions: "84,516",
    crashes: "12,855",
    powerCuts: "80",
    doubleExec: "0",
    total: false,
  },
  {
    cohort: "All runs",
    backends: "No outstanding work at the end of any run",
    seeds: "578",
    workflows: "41,597",
    transitions: "144,482",
    crashes: "19,195",
    powerCuts: "300",
    doubleExec: "0",
    total: true,
  },
] as const;

export function MarketingSections() {
  return (
    <div className={styles.wrap}>
      <section className={`size ${styles.intro}`} aria-labelledby="guarantees-heading">
        <div>
          <h1 id="guarantees-heading">Workflow console</h1>
          <p className={styles.lead}>
            Stop a relay during a payment. Open the stack inspector to see which worker
            claimed the charge and whether the bank replied.
          </p>
          <p className="small">Flatline 0.1.0 · Blood 0.0.28 (pre-alpha)</p>
          <a href="/docs" className="line">Developer guides</a>
        </div>
        <div>
          {GUARANTEES.map(({ title, body }) => (
            <article key={title}>
              <h2>{title}</h2>
              <p>{body}</p>
            </article>
          ))}
        </div>
      </section>

      <section className={styles.proof} aria-labelledby="vopr-heading">
        <div className="size">
          <h2 id="vopr-heading">Recovery across 578 seeds</h2>
          <p className={styles.lead}>
            All 41,597 workflows finished without a double execution. The tests injected
            worker crashes, duplicate webhooks, disk errors and simulated power cuts.
          </p>
          <table>
            <thead>
              <tr>
                <th scope="col">Test group</th>
                {MEASURES.map(([key, label]) => <th key={key} scope="col">{label}</th>)}
              </tr>
            </thead>
            <tbody>
              {PROOF_ROWS.map((row) => (
                <tr key={row.cohort}>
                  <th scope="row">{row.cohort}<span>{row.backends}</span></th>
                  {MEASURES.map(([key, label]) => (
                    <td key={key}><span aria-hidden="true">{label}</span>{row[key]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p>PaymentSaga, OrderFulfillment, DocPipeline and BatchETL share eight bank accounts
            (800,000 units) and six stock items (240 units). Six checks ran throughout the tests.</p>
        </div>
      </section>

      <section className="size" aria-labelledby="arch-heading">
        <h2 id="arch-heading">How the console connects</h2>
        <p className={styles.lead}>
          The browser can run the WebAssembly sandbox offline. Its simulation module has no host imports.
          In cluster mode, Vessel forwards requests to the hub, where workers claim tasks backed by SQLite or PostgreSQL.
        </p>
        <p className={styles.hint}>Scroll across to follow the connection from browser to storage.</p>
        <div className={styles.scroll} role="region" aria-labelledby="arch-heading" tabIndex={0}>
          <svg
            viewBox="0 0 980 260"
            className={styles.archSvg}
            role="img"
            aria-label="Flatline multi-service architecture: browser connects to Vessel /api/live proxy forwarding to flatline-hub backed by SQLite WAL or PostgreSQL 16 and polled by worker-alpha and worker-beta, alongside the zero-import flatline_sim.wasm browser sandbox."
          >
            <defs>
              <marker id="consoleArrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--red)" />
              </marker>
            </defs>

            {/* Browser console */}
            <rect x="24" y="42" width="176" height="84" fill="white" stroke="#a6adb4" />
            <text x="112" y="72" textAnchor="middle" fill="var(--grey)" fontSize="11" fontFamily="var(--code)" fontWeight="580">BROWSER · WEBGL2</text>
            <text x="112" y="94" textAnchor="middle" fill="var(--ink)" fontSize="13" fontWeight="580">Workflow console</text>
            <text x="112" y="112" textAnchor="middle" fill="var(--grey)" fontSize="11" fontFamily="var(--code)">Three.js + telemetry</text>

            {/* WASM Sandbox */}
            <rect x="24" y="160" width="176" height="72" fill="white" stroke="#a6adb4" />
            <text x="112" y="186" textAnchor="middle" fill="var(--grey)" fontSize="11" fontFamily="var(--code)" fontWeight="580">ZERO-IMPORT WASM</text>
            <text x="112" y="206" textAnchor="middle" fill="var(--ink)" fontSize="12" fontWeight="580">flatline_sim.wasm</text>
            <text x="112" y="222" textAnchor="middle" fill="var(--grey)" fontSize="11" fontFamily="var(--code)">Private offline sandbox</text>

            {/* Proxy */}
            <rect x="256" y="42" width="184" height="84" fill="white" stroke="#a6adb4" />
            <text x="348" y="72" textAnchor="middle" fill="var(--grey)" fontSize="11" fontFamily="var(--code)" fontWeight="580">VESSEL SERVER PROXY</text>
            <text x="348" y="94" textAnchor="middle" fill="var(--ink)" fontSize="13" fontWeight="580">/api/live/*</text>
            <text x="348" y="112" textAnchor="middle" fill="var(--grey)" fontSize="11" fontFamily="var(--code)">Allowlist · 64K · 20/min</text>

            {/* Hub */}
            <rect x="498" y="42" width="176" height="84" fill="white" stroke="#a6adb4" />
            <text x="586" y="72" textAnchor="middle" fill="var(--grey)" fontSize="11" fontFamily="var(--code)" fontWeight="580">HTTP HUB &amp; ADMIN</text>
            <text x="586" y="94" textAnchor="middle" fill="var(--ink)" fontSize="13" fontWeight="580">flatline-sim hub</text>
            <text x="586" y="112" textAnchor="middle" fill="var(--grey)" fontSize="11" fontFamily="var(--code)">/live/* · /metrics · /admin</text>

            {/* Store */}
            <rect x="742" y="42" width="214" height="84" fill="white" stroke="#a6adb4" />
            <text x="849" y="72" textAnchor="middle" fill="var(--grey)" fontSize="11" fontFamily="var(--code)" fontWeight="580">DURABLE STORE (29 OPS)</text>
            <text x="849" y="94" textAnchor="middle" fill="var(--ink)" fontSize="13" fontWeight="580">SQLite WAL / PG 16</text>
            <text x="849" y="112" textAnchor="middle" fill="var(--grey)" fontSize="11" fontFamily="var(--code)">OCC revision + attempt fence</text>

            {/* Producer */}
            <rect x="498" y="160" width="176" height="72" fill="white" stroke="#a6adb4" />
            <text x="586" y="186" textAnchor="middle" fill="var(--grey)" fontSize="11" fontFamily="var(--code)" fontWeight="580">EVENT PRODUCER</text>
            <text x="586" y="206" textAnchor="middle" fill="var(--ink)" fontSize="12" fontWeight="580">flatline-sim producer</text>
            <text x="586" y="222" textAnchor="middle" fill="var(--grey)" fontSize="11" fontFamily="var(--code)">POST /live/events</text>

            {/* Workers */}
            <rect x="742" y="160" width="214" height="72" fill="white" stroke="#a6adb4" />
            <text x="849" y="186" textAnchor="middle" fill="var(--grey)" fontSize="11" fontFamily="var(--code)" fontWeight="580">LEASED RUNNERS</text>
            <text x="849" y="206" textAnchor="middle" fill="var(--ink)" fontSize="12" fontWeight="580">worker-alpha · worker-beta</text>
            <text x="849" y="222" textAnchor="middle" fill="var(--grey)" fontSize="11" fontFamily="var(--code)">SKIP LOCKED + DispatchTicket</text>

            {/* Connectors */}
            <line x1="112" y1="126" x2="112" y2="156" stroke="var(--red)" strokeWidth="1.5" markerEnd="url(#consoleArrow)" />
            <line x1="200" y1="84" x2="252" y2="84" stroke="var(--red)" strokeWidth="1.5" markerEnd="url(#consoleArrow)" />
            <line x1="440" y1="84" x2="494" y2="84" stroke="var(--red)" strokeWidth="1.5" markerEnd="url(#consoleArrow)" />
            <line x1="674" y1="84" x2="738" y2="84" stroke="var(--red)" strokeWidth="1.5" markerEnd="url(#consoleArrow)" />
            <line x1="586" y1="160" x2="586" y2="130" stroke="var(--red)" strokeWidth="1.5" markerEnd="url(#consoleArrow)" />
            <line x1="849" y1="160" x2="849" y2="130" stroke="var(--red)" strokeWidth="1.5" markerEnd="url(#consoleArrow)" />
          </svg>
        </div>
      </section>

      <section className={`size ${styles.quickstart}`} aria-labelledby="quickstart-heading">
        <h2 id="quickstart-heading">Run a local cluster</h2>
        <div className={styles.examples}>
          <div>
            <h3 id="cli-example">Start the cluster and run checks</h3>
            <pre tabIndex={0} aria-labelledby="cli-example"><code>{CLI_SNIPPET}</code></pre>
          </div>
          <div>
            <h3 id="http-example">Send an event and inspect metrics</h3>
            <pre tabIndex={0} aria-labelledby="http-example"><code>{HTTP_SNIPPET}</code></pre>
          </div>
        </div>
        <nav aria-label="Console resources">
          <a className="line" href="/docs/api-reference">WASM and HTTP reference</a>
          <a className="line" href="/docs/agents">Coding agent guide</a>
          <a className="line" href="/llms.txt">/llms.txt</a>
        </nav>
      </section>
    </div>
  );
}
