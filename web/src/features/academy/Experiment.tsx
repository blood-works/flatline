import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useHydrated } from "vessel-react";
import type { Experiment as Demo } from "../../content/experiments";
import { highlight } from "../../content/highlight";
import { limit, type Result } from "../lab/model";
import { runBlood } from "../lab/run";
import { Copy } from "../replay/Inspector";
import { decisionLine, firstDifference, playback } from "./playback";
import { Statechart } from "./Statechart";

function Blood({ line }: {line:string}) {
  return <>{highlight(line,"blood").map(({tone,value},i) => tone ? <span key={i} className={tone}>{value}</span> : value)}</>;
}

export function Experiment({ demo, prompt, children }: {demo:Demo; prompt:string; children?:ReactNode}) {
  const ready = useHydrated();
  const m = demo.chart;
  const [position, setPosition] = useState({index:0, cursor:demo.paths[0].stopAt});
  const [playing,setPlaying] = useState(false);
  const [draft,setDraft] = useState(m.source);
  const [editing,setEditing] = useState(false);
  const [report,setReport] = useState<Result | null>(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const editor = useRef<HTMLTextAreaElement>(null);
  const pane = useRef<HTMLPreElement>(null);
  const locked = !ready || busy || editing;
  const { index } = position;
  const { path, cursor, event, end, trail, changed, to } =
    playback(demo,index,position.cursor,report?.table ?? m.edges);
  const done = cursor === end;
  const source = report ? draft : m.source;
  const active = decisionLine(m,source,event);
  const lines = source.trimEnd().split("\n");
  const first = report?.differences[0];

  function move(i:number, n:number) {
    setPlaying(false);
    setPosition({index:i,cursor:n});
  }
  useEffect(() => {
    if (!playing) return;
    if (done) { setPlaying(false); return; }
    const timer = window.setTimeout(() => setPosition({index,cursor:cursor+1}), cursor ? 2600 : 800);
    return () => window.clearTimeout(timer);
  }, [playing,index,cursor,done]);

  // Scroll only this listing. Keep nearby steps still and centre distant jumps.
  useLayoutEffect(() => {
    const listing = pane.current;
    if (!listing) return;
    const row = listing.querySelector<HTMLElement>("[data-current=true]");
    if (!row) { listing.scrollTop = 0; return; }
    const follow = () => {
      const top = row.offsetTop;
      const bottom = top + row.offsetHeight;
      if (top < listing.scrollTop + 12 || bottom > listing.scrollTop + listing.clientHeight - 12) {
        listing.scrollTop = top - Math.max(0,(listing.clientHeight - row.offsetHeight)/2);
      }
    };
    follow();
    const observer = new ResizeObserver(follow);
    observer.observe(listing);
    observer.observe(row);
    return () => observer.disconnect();
  }, [active, source, editing, index, cursor]);

  function focusRule(text:string, line:number) {
    const rows = text.split("\n");
    const start = rows.slice(0,line-1).reduce((n,row)=>n+row.length+1,0);
    requestAnimationFrame(() => {
      const field = editor.current;
      if (!field) return;
      field.focus({preventScroll:true});
      field.setSelectionRange(start,start+rows[line-1].length);
      // A wrapped rule can span several visual lines in the mobile editor.
      // Measure its position with the same font, padding and wrapping.
      if (field.scrollHeight > field.clientHeight) {
        const measure = field.cloneNode() as HTMLTextAreaElement;
        measure.style.cssText = `position:fixed;visibility:hidden;width:${field.clientWidth}px;height:0`;
        measure.value = text.slice(0,start);
        field.after(measure);
        field.scrollTop = measure.scrollHeight - field.clientHeight/2;
        measure.remove();
      }
    });
  }
  function edit(text:string,line:number) {
    setPlaying(false);
    setEditing(true);
    setError("");
    if (draft!==text) setReport(null);
    setDraft(text);
    focusRule(text,line);
  }
  function breakRule() {
    const path = demo.paths[0];
    const line = decisionLine(m,m.source,path.steps[path.stopAt-1]);
    const rows = m.source.split("\n");
    rows[line-1] = rows[line-1].replace(/\.Some\(\.\w+\)/,
      m.id === "resilience.backoff" ? ".Some(.Waiting)" : ".None");
    move(0,path.stopAt);
    edit(rows.join("\n"),line);
  }
  async function run() {
    setPlaying(false);
    setError("");
    setBusy(true);
    try {
      const result = await runBlood(m,draft);
      setReport(result);
      setEditing(false);
      const difference = firstDifference(demo,result.table);
      if (difference) setPosition(difference);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The compiler could not check this change.");
    } finally { setBusy(false); }
  }
  return <>
    <section className="ac-demo" aria-label="Interactive statechart" id="decision-code">
      <div className="ac-cases" role="group" aria-label="Choose a situation">
        {demo.paths.map((p,i) => <button key={p.scenario} disabled={locked} aria-pressed={i===index}
          onClick={()=>move(i,p.stopAt)}>{p.label}</button>)}
      </div>
      <div className="ac-stage">
        <div className="ac-visual">
          <div className="ac-notation">{event ? <>{event.from} <span>→</span> {to ?? "No matching rule"}</> : m.initial}</div>
          <Statechart demo={demo} trail={trail} motionKey={index+"-"+cursor+"-"+source.length} changed={changed && !!to} />
        </div>
        <div className="ac-source">
          <div className="ac-tools">
            <strong>Blood {m.blood}</strong>
            {!editing && active > 0 && <span className="ac-location">Line {active}</span>}
            <Copy text={draft} label="Copy" />
            {!editing && <button disabled={!ready||busy} onClick={()=>edit(draft,active || 1)}>Edit</button>}
          </div>
          {editing ? <textarea aria-label="Blood decision function" ref={editor} value={draft}
            wrap="soft"
            spellCheck={false} autoCapitalize="off" autoCorrect="off" maxLength={limit} readOnly={busy}
            onChange={e=>{setDraft(e.target.value);setReport(null);setError("");}} /> :
            <pre ref={pane} tabIndex={0} aria-label="Blood decision function"><code>{lines.map((line,i)=><span key={i} className="ac-line" data-line={i+1}
              data-current={active===i+1} aria-current={active===i+1 || undefined}><Blood line={line}/>{i<lines.length-1 ? "\n" : ""}</span>)}</code></pre>}
        </div>
        <div className="ac-playback">
          <div className="ac-steps" role="group" aria-label="Go to a step">
            {path.steps.slice(0,end).map((s,i)=><button key={i} disabled={locked} title={s.headline}
              aria-label={"Step "+(i+1)+". "+s.headline} aria-current={cursor===i+1 ? "step" : undefined}
              data-played={cursor>i} onClick={()=>move(index,i+1)} />)}
          </div>
          <div className="ac-actions">
            <button disabled={locked||!cursor} onClick={()=>move(index,cursor-1)}>Back</button>
            <button className="action" disabled={locked} onClick={()=>{
              if (playing) setPlaying(false);
              else if (done) { setPosition({index,cursor:0}); setPlaying(true); }
              else move(index,cursor+1);
            }}>{playing ? "Pause" : done ? "Replay" : "Next step"}</button>
            {done || playing ?
              <button disabled={locked} onClick={()=>move(index,0)}>Reset</button> :
              <button disabled={locked} onClick={()=>setPlaying(true)}>Play</button>}
          </div>
        </div>
        <div className="ac-narrator">
          <div role="status" aria-atomic="true">
            <span className="ac-count">{editing ? "Playback paused" : report ? "Compiled Blood" : "Simulation"} · Step {cursor} of {end}{!editing && active ? " · Line " + active : ""}</span>
            <h2>{changed ? "Your rule changes the result" : event?.headline ?? "Ready to start"}</h2>
            <p>{changed ? `Expected ${event.to}. ${to ? "Your rule goes to "+to+"." : "No rule accepts this event."} The example stops here.` :
              event?.detail ?? "Start in " + m.initial + ". Take one step or play the sequence."}</p>
          </div>
        </div>
        <div className="ac-buttons">
          <button className="ac-run" disabled={!ready||busy} onClick={run}>{busy?"Checking…":"Run & verify"}</button>
          {!editing && draft===m.source && <button disabled={!ready||busy} onClick={breakRule}>Break one rule</button>}
          {(editing||draft!==m.source) && <button disabled={busy} onClick={()=>{
            setDraft(m.source);setReport(null);setEditing(false);setError("");move(0,demo.paths[0].stopAt);
          }}>Restore original</button>}
        </div>
      </div>
      <noscript><p>Enable JavaScript to step through the chart and test your changes.</p>
        <ol>{path.steps.map((s,i)=><li key={i}>{s.headline}. {s.detail}</li>)}</ol></noscript>
      <div className="ac-guide">
        <p>Each highlighted line matches an event with the current state. <code>.Some</code> gives the next state. <code>.None</code> means the event has no matching rule.</p>
        <div className="ac-result" role="status">
          {error ? <strong>{error}</strong> : busy ? "Compiling the decision function with Blood 0.0.28…" :
            report ? <>
              <strong>{report.matches ? "All transitions match." : "The behaviour changed."}</strong>
              {first && <p>{first.from} + {first.event} · Expected {first.expected ?? "no rule"}, got {first.to ?? "no rule"}.</p>}
              <p>{report.pairs} state and event pairs checked. {report.scenarios.filter(p=>!p.firstMismatch && p.actual===p.end).length} of {report.scenarios.length} scenarios match.</p>
            </> : editing ? "Playback is paused. Run your draft to update the chart or restore the original to resume." :
            "Run & verify compiles this function on the server and checks its transitions in your browser using WebAssembly. No external work runs."}
        </div>
      </div>
    </section>
    <section className="ac-reading">
      <h2>Try another outcome</h2>
      <p>{prompt}</p>
    </section>
    {children}
    <section className="ac-native">
      <h2>Inside Flatline</h2>
      <p>{demo.native.note}</p>
      <figure>
        <figcaption>Source excerpt · {demo.native.file}</figcaption>
        <pre tabIndex={0}><code><Blood line={demo.native.code}/></code></pre>
      </figure>
    </section>
  </>;
}
