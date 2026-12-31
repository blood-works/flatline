import { useRef, useState } from "react";
import { useHydrated } from "vessel-react";
import { Copy } from "../replay/Inspector";
import { InvalidRule, limit, parse, verify, type Model, type Result } from "./model";
import { cases, lesson } from "./lesson";

type Props = {chart:Model; index:number; cursor:number; academy:{href:string; number:number}|null};
type Report = Result & {version:string};
const label = (name:string|null) => name ?? "No rule";

export function Lab({chart:m, index, cursor, academy}:Props) {
  const ready = useHydrated();
  const tools = useRef<HTMLDetailsElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [source, setSource] = useState(m.source);
  const [scenario, select] = useState(index);
  const path = m.scenarios[scenario];
  const [history, setHistory] = useState(path.events.slice(0,cursor));
  const [event,setEvent] = useState(path.events[cursor] ?? m.events[0]);
  const [report, setReport] = useState<Report|null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tall, setTall] = useState(false);
  const [agent, setAgent] = useState(false);
  const table = report?.table ?? m.edges;
  const {payment,trace,last,current,onPath,heading,detail,action,button,eventLabel,line,code,actual,before,note} =
    lesson(m, table, scenario, history, report ? source : m.source);
  const choices = payment ? cases.map(([name,label]) => ({label, i:m.scenarios.findIndex(s => s.name === name)}))
    : m.scenarios.map((s,i) => ({label:s.name,i}));
  const mode = report ? "Your compiled code" : source === m.source ? "Original example" : "Original example · edits haven’t run yet";
  const title = payment ? "Should we retry this payment?" : m.title;
  const checks = report?.scenarios.filter(s => s.firstMismatch === null && s.actual === s.end).length;
  const url = "/replay/" + m.id + "?scenario=" + encodeURIComponent(path.name) + (onPath ? "&step=" + history.length : "");
  const checkpoint = JSON.stringify({
    task:"Explain this decision, identify any mismatch and check every example after edits. Never retry an uncertain payment without evidence.",
    id:m.id, scope:m.scope, invariant:m.invariant, recovery:m.recovery, blood:m.blood, source,
    scenario:path.name, events:history, trace:report ? trace : null, result:report, error:error || null,
    display:{mode,heading,detail,state:current},
    verify:"Save source as policy.blood and run node web/scripts/lab.mjs " + m.id + " policy.blood",
    api:m.endpoint, originalTest:m.reference,
  },null,2);

  function edit(text:string) {
    setSource(text);
    setError("");
    setReport(null);
  }
  function locate(n:number) {
    const field = editor.current;
    if (!field) return;
    const lines = source.split("\n");
    const start = lines.slice(0,n-1).reduce((count,line) => count + line.length + 1,0);
    if (!window.matchMedia("(pointer: coarse)").matches) field.focus({preventScroll:true});
    field.setSelectionRange(start,start+(lines[n-1]?.length ?? 0));
    // Account for wrapped lines by measuring a mirror at the editor width.
    const mirror = document.createElement("div");
    const css = getComputedStyle(field);
    Object.assign(mirror.style,{position:"absolute",visibility:"hidden",whiteSpace:"pre-wrap",overflowWrap:"anywhere",
      font:css.font,lineHeight:css.lineHeight,width:field.clientWidth+"px",padding:css.padding});
    mirror.textContent = source.slice(0,start) + "x";
    document.body.append(mirror);
    field.scrollTop = mirror.offsetHeight - field.clientHeight/2;
    mirror.remove();
  }
  function find(from:string,event:string) {
    try {
      const rule = parse(m,source).find(r => r.from === from && r.event === event);
      locate(rule?.line ?? source.split("\n").findIndex(s => s.includes("_ => .None"))+1);
    } catch (e) { if (e instanceof InvalidRule) locate(e.line); }
  }
  function move(events:string[], i=scenario) {
    const selected = m.scenarios[i];
    select(i);
    setHistory(events);
    const guided = events.every((e,n) => selected.events[n] === e);
    setEvent(guided && selected.events[events.length] || m.events[0]);
    if (guided) {
      window.history.replaceState(window.history.state,"", "/lab/" + m.id +
        "?scenario=" + encodeURIComponent(selected.name) + "&step=" + events.length);
    } else {
      // A custom trace has no catalogue checkpoint. Never link to an older result.
      window.history.replaceState(window.history.state,"","/lab/" + m.id + "?scenario=" + encodeURIComponent(selected.name));
    }
  }
  function start(i:number) {
    move(m.scenarios[i].events.slice(0,1),i);
    if (window.matchMedia("(max-width:840px)").matches) {
      requestAnimationFrame(() => document.getElementById("chart")?.scrollIntoView({block:"nearest"}));
    }
  }
  function reveal(brief:boolean) {
    setAgent(brief);
    tools.current!.open = true;
    requestAnimationFrame(() => {
      tools.current?.scrollIntoView({block:"start"});
      if (!brief) {
        if (!report && source !== m.source && last) find(last.from,last.event);
        else locate(line);
      }
    });
  }

  async function run() {
    if (busy || !ready) return;
    setReport(null);
    setError("");
    setBusy(true);
    try {
      parse(m,source);
      const signal = AbortSignal.timeout(70000);
      let body;
      for (;;) {
        const response = await fetch(m.endpoint,{method:"POST",headers:{"content-type":"application/json"},
          body:JSON.stringify({source}),signal});
        if (!response.headers.get("content-type")?.includes("application/json")) throw Error("Compiler unavailable. Try again shortly.");
        body = await response.json();
        if (!response.ok) throw Error(body.error ?? "Compiler unavailable.");
        if (response.status !== 202) break;
        await new Promise(resolve => setTimeout(resolve,500));
      }
      if (!body.version?.startsWith("blood " + m.blood + " ")) throw Error("Wrong compiler version.");
      const result = await verify(m,Uint8Array.from(atob(body.wasm), c => c.charCodeAt(0)));
      setReport({...result,version:body.version});
      const first = result.differences[0];
      if (first) find(first.from,first.event);
    } catch (err) {
      if (err instanceof InvalidRule) locate(err.line);
      setError(err instanceof Error ? err.message : "Could not verify this draft.");
    } finally { setBusy(false); }
  }
  function choice({i,label}:{i:number; label:string}) {
    return <button key={i} disabled={!ready} aria-pressed={scenario===i && (!payment || !!history.length)} onClick={() => start(i)}>
      <span className="lab-dot" aria-hidden="true" />{label}
    </button>;
  }
  const main = choices.slice(0,3);
  const rest = choices.slice(3);
  const selectedExtra = rest.some(c => c.i===scenario);
  return <article className="size lab">
    <title>{title + " | Flatline"}</title>
    <nav>{academy ? <a href={academy.href}>State Academy · Lesson {academy.number}</a> : <a href="/docs">Developer guides</a>} / <a href={"/statecharts/catalogue/"+m.id}>Statechart catalogue</a></nav>
    <h1>{title}</h1>
    <p className="lab-intro">{payment
      ? "A customer clicks Pay once. When can the shop safely try again? This simulation moves no money."
      : "Follow a decision one event at a time, then change the rule and run its tests."}</p>
    <noscript>Enable JavaScript to try another outcome or use the local runner in the agent guide.</noscript>
    <div className="lab-grid">
      <section className="lab-choices" id="examples">
        <h2>{payment ? "What happened?" : "Choose an example"}</h2>
        {main.map(choice)}
        {!!rest.length && <details key={selectedExtra ? "extra" : "main"} open={selectedExtra}>
          <summary>{rest.length} more {rest.length === 1 ? "example" : "examples"}</summary>
          {rest.map(choice)}
        </details>}
      </section>
      <section className="lab-answer" id="chart">
        <div aria-live="polite" aria-atomic="true">
          {(report || source !== m.source || !payment) && (
            <div className="lab-mode">{mode}{!payment && " · "+path.name}</div>
          )}
          <h2>{heading}</h2>
          <p>{detail}</p>
          {last && <ol className="lab-route" aria-label="Latest decision">
            <li>{before}</li>
            <li>{eventLabel(last.event)}</li>
            <li>{actual}</li>
          </ol>}
        </div>
        {(action || history.length > 1) && <div className="lab-controls">
          {history.length>1 && <button className="lab-link" onClick={() => move(history.slice(0,-1))}>Back one step</button>}
          {action && <button className="lab-main" disabled={!ready} onClick={() => move([...history,action])}>{button}</button>}
        </div>}
        {!action && <p className="lab-end"><a href="#examples">{payment ? "Compare another outcome" : "Choose another example"}</a></p>}
      </section>
    </div>

    <section className="lab-rule">
      <h2>{last ? "Decision rule" : "First rule"}</h2>
      <p>{note}</p>
    </section>

    <details className="lab-tools" ref={tools}>
      <summary onClick={e => {
        if (!ready || tools.current?.open) return;
        e.preventDefault();
        reveal(false);
      }}>
        <code>{code}</code>
        <span>Edit &amp; test</span>
        <span>Close editor</span>
      </summary>
      <div className="lab-bar">
        <button aria-pressed={!agent} onClick={() => setAgent(false)}>Blood {m.blood}</button>
        <button aria-pressed={agent} onClick={() => setAgent(true)}>Agent brief</button>
        <Copy label={agent ? "Copy brief" : "Copy code"} text={agent ? checkpoint : source} />
      </div>
      {agent ? <pre tabIndex={0} aria-label="Draft and verification report">{checkpoint}</pre> :
        <>
          <p>{payment && last?.event==="Uncertain" && source===m.source
            ? <>Try an unsafe rule in this simulation. Replace <code>Investigating</code> with <code>Waiting</code> on the highlighted line. Choose <strong>Run &amp; verify</strong> to see whether the tests catch it.</>
            : "Change a rule, then run the tests. The diagram above will use your compiled rules."}</p>
          <textarea ref={editor} value={source} className={tall ? "lab-tall" : ""} aria-label="Blood decision function"
            rows={Math.min(18,source.split("\n").length)}
            readOnly={busy || !ready} spellCheck={false} autoCapitalize="off" autoCorrect="off" maxLength={limit}
            onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void run(); } }}
            onChange={e => edit(e.currentTarget.value)} />
          <div className="lab-controls">
            <button className="lab-main" disabled={busy || !ready} onClick={run}>{busy ? "Compiling…" : "Run & verify"}</button>
            <button className="lab-link" disabled={busy} onClick={() => setTall(!tall)}>{tall ? "Compact" : "Expand code"}</button>
            <button className="lab-link" disabled={busy || source===m.source} onClick={() => edit(m.source)}>Restore original</button>
          </div>
        </>}
      <div aria-live="polite" className="lab-result">
        {error ? <strong role="alert">{error}</strong> : report ?
          <><strong data-ok={report.matches}>{report.matches ? "All examples match the original rules." : "Your changes produce a different result."}</strong>
            <p>{checks} of {m.scenarios.length} examples match. Checked {report.pairs} combinations of states and events.</p>
            {report.differences.map(r => <button key={r.from+"/"+r.event} onClick={() => {setAgent(false); requestAnimationFrame(() => find(r.from,r.event));}}>
              {r.from} / {r.event} · expected {label(r.expected)}, got {label(r.to)}
            </button>)}
            <a className="line" href="#chart">See the result in the diagram</a>
            <details><summary>Individual test results</summary>{report.scenarios.map((s,i) =>
              <button key={s.name} onClick={() => {
                move(m.scenarios[i].events.slice(0,s.firstMismatch ?? undefined),i);
                document.getElementById("chart")?.scrollIntoView();
              }}>
                {choices.find(c => c.i===i)?.label} · {s.firstMismatch ? "Changed at step " + s.firstMismatch : "Matched"}
              </button>)}</details></> :
          <p>{busy ? "Compiling with Blood " + m.blood + ". The first run may take a few seconds." : "This checks all " + m.scenarios.length + " examples, including events the original rules ignore."}</p>}
      </div>
      <details>
        <summary>Editing rules and available names</summary>
        <p>Use one rule per line. Return .Some(.State) to change state or .None to ignore the event. Keep the header and final fallback. Blank lines and // comments are allowed.</p>
        <p>Phase · {m.phases.join(", ")}</p><p>Event · {m.signals.join(", ")}</p>
      </details>
      <p>The server compiles the rules. Your browser runs the checks. Keep secrets out of drafts. {m.scope} Blood {m.blood} is pre-alpha.</p>
    </details>
    <details className="lab-manual">
      <summary>Test a different event</summary>
      <p>Start from {current}. Pick any event to see whether the current rules allow it. Choosing an example above starts a new sequence.</p>
      <div className="lab-controls">
        <select aria-label="Event to test" value={event} onChange={e => setEvent(e.target.value)}>
          {m.events.map(name => <option value={name} key={name}>{eventLabel(name)}{payment && " · "+name}</option>)}
        </select>
        <button className="lab-main" disabled={!ready || history.length>=100} onClick={() => move([...history,event])}>Apply event</button>
        <button className="lab-link" disabled={!history.length} onClick={() => move([])}>Start over</button>
      </div>
      {history.length >= 100 && <p>Reached 100 events. Go back or start over.</p>}
      {!!trace.length && <ol>{trace.map((row,i) => <li key={i}><button onClick={() => move(history.slice(0,i+1))}>
        {row.from} / {row.event} → {label(row.to)}{row.to !== row.expected && " · changed"}
      </button></li>)}</ol>}
    </details>
    <footer>
      <a href={url}>Follow the source code</a>
      <button disabled={!ready} onClick={() => reveal(true)}>Open agent brief</button>
      <a href={m.endpoint}>Download model JSON</a>
    </footer>
  </article>;
}
