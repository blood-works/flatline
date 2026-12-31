import { useState } from "react";
import { useHydrated } from "vessel-react";
import type { Run } from "../replay/crash";

export function CrashExperiment() {
  const ready = useHydrated();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState(false);
  const [result,setResult] = useState<Run|null>(null);
  const [stage,setStage] = useState(0);
  async function inject() {
    setBusy(true);
    setError(false);
    try {
      const [{loadWasmBridge},{crashRun}] = await Promise.all([import("../../engine/wasmBridge"),import("../replay/crash")]);
      const bridge = await loadWasmBridge();
      try { setResult(crashRun(bridge,"trade")); setStage(0); }
      finally { bridge.dispose(); }
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  const tick = result && [result.proof.faultTick,result.proof.checkTick,result.proof.doneTick][stage];
  const frame = result && tick!==null && result.frames[tick];
  return <section className="ac-crash">
    <h2>Crash the payment worker</h2>
    <p>Run a separate Blood simulation in this browser. The ledger applies the debit just before the worker disappears. Watch the attempt count when a replacement checks the receipt.</p>
    {result && frame ? <>
      <div className="ac-crash-data" role="status">
        <strong>Seed {result.seed} · Tick {tick}</strong>
        <p>{frame.unknown ? "The debit is unresolved. Another claim is blocked." : stage===2 ? "The transfer finished." : "The ledger confirms the original debit. The worker can continue."}</p>
        <dl>{[["Debit attempts",frame.attempts],["Debits applied",frame.effects],["Unresolved",frame.unknown]].map(([label,n])=>
          <div key={label}><dt>{label}</dt><dd>{n}</dd></div>)}</dl>
      </div>
      <button className="action" onClick={()=>stage===2 ? setResult(null) : setStage(stage+1)}>
        {["Check the ledger","Finish the transfer","Reset simulation"][stage]}
      </button>
    </> : <>
      <button className="action" disabled={!ready||busy} onClick={inject}>{busy?"Loading simulation…":"Crash a worker"}</button>
      {error && <p role="alert">The simulation could not load or verify the result. Try again.</p>}
    </>}
  </section>;
}
