import type { CSSProperties } from "react";
import type { PageProps } from "vessel-react";
import "./performance.css";

export const prerender = true;

export function load() {
  // Preserve the precision of the December run in /evidence/native.txt.
  const benchmarks = [
    ["SQLite unsigned integer codec", "1.20", "1.36", "1.8"],
    ["Saga lifecycle", "43.90", "49.98", "1.9"],
    ["Idempotency key generation", "46.22", "49.37", "1.9"],
    ["Confidence routing and batch tracking", "47.20", "51.08", "1.8"],
    ["Five-event state replay", "59.03", "63.91", "1.9"],
    ["Retry delay calculation", "79.67", "85.95", "1.8"],
    ["Snapshot JSON round trip", "1121.5", "1209.1", "1.9"],
    ["In-memory workflow and activity", "2222.0", "2489.5", "2.1"],
  ] as const;

  const axis = [1, 10, 100, 1_000, 10_000];

  function position(ns: string) {
    const fraction = Math.log10(Number(ns)) / Math.log10(axis[axis.length - 1]);
    return `${(100 * fraction).toFixed(4)}%`;
  }

  return {
    axis: axis.map((ns) => ns.toLocaleString("en-GB")),
    benchmarks: benchmarks.map(([operation, median, p95, rss]) => ({
      operation,
      median,
      p95,
      rss,
      plot: { "--median": position(median), "--p95": position(p95) } as CSSProperties,
    })),
  };
}

function NativeBenchmarks({ data }: PageProps<typeof load>) {
  return (
    <section id="native" aria-labelledby="native-heading">
      <div className="row perf-head">
        <h2 id="native-heading">Native benchmarks</h2>
        <div className="perf-key" aria-hidden="true">
          <span>Median</span>
          <span>95th percentile</span>
        </div>
      </div>
      {/* Keep table semantics when the narrow layout switches to grid. */}
      <table className="perf-table" role="table" aria-labelledby="native-heading" aria-describedby="bench-context">
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader" scope="col">Operation</th>
            <th role="columnheader" scope="col" className="plot" aria-hidden="true">
              Time per iteration in ns <span>· logarithmic scale</span>
              <div className="axis">
                {data.axis.map((ns) => <span key={ns}>{ns}</span>)}
              </div>
            </th>
            <th role="columnheader" scope="col">Median <small>ns/iter</small></th>
            <th role="columnheader" scope="col">p95 <small>ns/iter</small></th>
            <th role="columnheader" scope="col">Peak RSS <small>MiB</small></th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {data.benchmarks.map(({ operation, median, p95, rss, plot }) => (
            <tr key={operation} role="row">
              <th role="rowheader" scope="row">{operation}</th>
              <td role="cell" className="plot" aria-hidden="true">
                <div style={plot} />
              </td>
              <td role="cell"><span aria-hidden="true">Median · ns/iter</span>{median}</td>
              <td role="cell"><span aria-hidden="true">p95 · ns/iter</span>{p95}</td>
              <td role="cell"><span aria-hidden="true">Peak RSS · MiB</span>{rss}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row perf-note">
        <p className="small" id="bench-context">
          50 samples per operation, sorted by median time. Peak RSS is the highest resident memory use of the process.
        </p>
        <a className="line" href="/evidence/native.txt">View raw results</a>
      </div>
    </section>
  );
}

function Methodology() {
  return (
    <>
      <section className="split block perf-details" aria-labelledby="measure-heading">
        <div>
          <h2 id="measure-heading">Test conditions</h2>
          <dl>
            <div><dt>Recorded</dt><dd>30 December 2026</dd></div>
            <div><dt>Hardware</dt><dd>Apple M5 Pro, 48 GiB</dd></div>
            <div><dt>System</dt><dd>macOS 26.5.1, arm64</dd></div>
            <div><dt>Compiler</dt><dd>Blood 0.0.28, <code>-O3</code></dd></div>
            <div><dt>Revision</dt><dd><code>803eec3</code></dd></div>
          </dl>
        </div>
        <div>
          <h2>What the results cover</h2>
          <p>
            Each row measures a different operation on a single machine. The state replay processes five events in one
            iteration. The SQLite test converts unsigned integers without accessing a database.
          </p>
          <p>
            The workflow test clears the in-memory store at the start of each iteration. Disk writes, network delays
            and browser rendering fall outside these timings.
          </p>
          <p>Blood is pre-alpha. Its cryptography and TLS bindings remain unaudited and are outside this benchmark suite.</p>
        </div>
      </section>
      <section className="block perf-run" aria-labelledby="run-heading">
        <h2 id="run-heading">Reproduce the benchmarks</h2>
        <p>
          With the locked packages already cached, run the command from the repository root. Use the same compiler
          version, 200 ms warm-up and 100 ms minimum measurement time.
        </p>
        <pre className="cmd" tabIndex={0}>
          <code>BLOOD_OFFLINE=1 blood --frozen bench --samples 50 --warmup-ms 200 --min-ms 100</code>
        </pre>
        <a className="line" href="/evidence/benches.blood.txt">Inspect the benchmark source</a>
      </section>
    </>
  );
}

function RecoveryResults() {
  return (
    <section id="storage" aria-labelledby="storage-heading">
      <div className="split">
        <h2 id="storage-heading">Recovery after a crash</h2>
        <p>
          All 15 runs finished with empty queues. The simulator detected no duplicate executions or broken
          rules. We also simulated <strong>20 power cuts</strong> on SQLite using SimFs, four per seed.
        </p>
      </div>
      <table aria-labelledby="storage-heading" aria-describedby="storage-scope">
        <thead>
          <tr>
            <th scope="col">Five seeds per store</th>
            <th scope="col">Memory</th>
            <th scope="col">SQLite <span>on disk</span></th>
            <th scope="col">SQLite <span>on SimFs</span></th>
          </tr>
        </thead>
        <tbody>
          <tr><th scope="row">Workflows</th><td>301</td><td>352</td><td>323</td></tr>
          <tr><th scope="row">Transitions</th><td>1,096</td><td>1,169</td><td>1,119</td></tr>
          <tr><th scope="row">Worker crashes injected</th><td>118</td><td>122</td><td>122</td></tr>
          <tr><th scope="row">Unknown outcomes reconciled</th><td>123</td><td>122</td><td>122</td></tr>
          <tr><th scope="row">Simulated disk cuts survived</th><td>0</td><td>0</td><td><strong>20</strong></td></tr>
          <tr><th scope="row">Runs with empty queues at the end</th><td>5 of 5</td><td>5 of 5</td><td>5 of 5</td></tr>
        </tbody>
      </table>
      <div className="split">
        <p className="small" id="storage-scope">
          Each store ran the combined profile for 120 ticks per seed, using seeds 0–4. The workload varied by store,
          so elapsed times in the log cannot establish a speed ranking.
        </p>
        <p className="small">
          SimFs interrupted SQLite during close and reopened the same database image. This single-machine test leaves
          physical power loss, PostgreSQL recovery and independent replication untested.
        </p>
      </div>
      <div className="facts">
        <a className="line" href="/evidence/storage.txt">Read the run log</a>
        <a className="line" href="/evidence/storage.sh.txt" download="storage.sh">Download the test script</a>
      </div>
    </section>
  );
}

export default function PerformancePage({ data }: PageProps<typeof load>) {
  return (
    <div className="performance">
      <title>Performance | Flatline</title>
      <meta
        name="description"
        content="Native Flatline benchmarks and recovery tests across memory, SQLite on disk and SQLite on SimFs, with raw results and reproduction steps."
      />
      <div className="size perf">
        <div className="intro">
          <div>
            <h1>Performance</h1>
            <div className="facts"><a className="wideLink" href="/reliability">Explore the ERP simulation <span className="forward" aria-hidden="true" /></a></div>
          </div>
          <p>
            On an Apple M5 Pro, Flatline took a median of <strong>2.222&nbsp;µs</strong> to initialise an in-memory
            workflow, apply one event, claim an activity and record completion.
          </p>
        </div>
        <NativeBenchmarks data={data} />
        <Methodology />
        <RecoveryResults />
      </div>
    </div>
  );
}
