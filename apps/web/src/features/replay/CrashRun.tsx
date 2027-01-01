import { compilerReference } from "../../catalogue/compiler";
import { useEffect, useState } from "react";
import { loadWasmBridge } from "../../engine/wasmBridge";
import { crashCheckpoint, crashRun, type Run } from "./crash";
import { Inspector } from "./Inspector";
import type { Replay } from "./trace";

export function Crash({ data, close }: { data: Replay, close: () => void }) {
  const [run, setRun] = useState<Run | null>(null);
  const [tick, setTick] = useState(0);
  const [failed, setFailed] = useState(false);
  const [trial, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function inject() {
      const bridge = await loadWasmBridge({ signal });
      try {
        if (signal.aborted) return;
        const result = crashRun(bridge, data.family!);
        setTick(result.proof.faultTick);
        setRun(result);
      } finally { bridge.dispose(); }
    }
    inject().catch(() => { if (!signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [data.family, trial]);

  if (!run) return <div className="rp-loading" role="status">
    {failed ? <><p>The Blood sandbox could not load or verify this run. There is no verified result to display.</p>
      <button onClick={() => { setFailed(false); retry(n => n + 1); }}>Try again</button></> :
      <p>Loading the local Blood sandbox and checking the crash trace…</p>}
    <button onClick={close}>Back to the catalogue scenario</button>
  </div>;

  const checkpoint = crashCheckpoint(run, tick);
  const { frame } = checkpoint;
  const { proof } = run;
  const done = tick === proof.doneTick;
  const message = frame.unknown ? "UnknownOutcome" : done ? "Workflow finished" :
    frame.resolution === "confirmed_succeeded" ? "Success confirmed" :
    frame.resolution === "confirmed_not_executed" ? "Non-execution confirmed" : "Before the crash";
  const detail = frame.unknown
    ? "The worker stopped without a reply. Flatline blocks another claim until the simulator checks the original key."
    : frame.resolution === "confirmed_succeeded"
      ? "The matching receipt confirms the effect. The workflow continues without a second attempt."
      : frame.resolution === "confirmed_not_executed"
        ? "The simulated authority rules out an earlier effect. Explicit reconciliation allows a new claim on the original key."
        : "Follow the activity through the first claim. The worker will stop at tick " + proof.faultTick + ".";
  const symbol = frame.resolution ? "run_interactive_reconcile_and_replay" : "crash_pod_slot";
  const source = {
    symbol, file: "packages/sim-core/session/chaos.blood", test: "packages/sim-core/tests/sim_core_tests.blood", command: data.sandbox!.command,
    scope: "The simulator has a complete record of every synthetic effect. A missing result from a real provider cannot prove non-execution.",
  };
  const reference = { ...source, compiler: compilerReference(source) };
  const example = { ...data, file: reference.file, code: data.sandbox!.sources[symbol], brief: { ...data.brief, reference } };
  const assignment = { checkpoint, ...example.brief,
    task: "Reproduce this isolated worker crash locally. Check the original key, authority for reconciliation and number of attempts and effects.",
  };
  return <div className="rp-grid">
    <div className="rp-trace">
      <div className="rp-bar"><strong>Blood WASM · Seed {run.seed}</strong>
        <button onClick={close}>Back to scenario</button></div>
      <div className="rp-status" aria-live="polite">
        <span>Tick {tick} of {proof.doneTick} · {frame.phase}</span>
        <h2>{message}</h2>
        <p>{detail}</p>
      </div>
      <div className="rp-controls">
        <button disabled={!tick} onClick={() => setTick(tick - 1)}>Back</button>
        <button className="rp-primary" onClick={() => setTick(done ? 0 : tick + 1)}>{done ? "Restart" : "Next tick"}</button>
        <button onClick={() => setTick(proof.faultTick)}>Crash</button>
        <button onClick={() => setTick(proof.checkTick)}>Probe</button>
        <button onClick={() => setTick(proof.doneTick)}>Result</button>
      </div>
      <input type="range" min={0} max={proof.doneTick} value={tick} aria-label="Simulation tick" onChange={e => setTick(e.target.valueAsNumber)} />
      <p><strong>{run.activity}</strong> · {run.target}</p>
      <dl className="rp-counts">{[["Attempts", frame.attempts], ["Effects", frame.effects], ["Unresolved", frame.unknown], ["Double executions", frame.doubleExecutions]].map(([title, count]) =>
        <div key={title}><dt>{title}</dt><dd>{count}</dd></div>)}</dl>
      {frame.key && <p>Original key · <code>{frame.key}</code></p>}
      <details><summary>Events at tick {tick} ({frame.events.length})</summary>
        <pre tabIndex={0}><code>{JSON.stringify(frame.events, null, 2)}</code></pre>
      </details>
      <p>This is a separate in-memory run with synthetic receipts. Attempts and effects refer to the interrupted activity. Unresolved outcomes and double executions cover the whole run.</p>
    </div>
    <Inspector data={example} assignment={assignment}
      match={frame.resolution ? "reconcile_intent(" : frame.unknown ? "mark_unknown_outcome(" : "let taken ="} />
  </div>;
}
