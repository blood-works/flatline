import { useHydrated } from "vessel-react";
import { useState, type MouseEvent } from "react";
import { choices, explanation, handoff, instruction, type Replay } from "./trace";
import { Crash } from "./CrashRun";
import { Inspector } from "./Inspector";

export function Walkthrough({ data }: { data: Replay }) {
  const { scenarios, brief } = data;
  const ready = useHydrated();
  const [{ index, cursor }, setPosition] = useState({ index: data.index, cursor: data.step });
  const [sandbox, setSandbox] = useState(false);
  const path = scenarios[index];
  const { steps } = path;
  const step = steps[cursor - 1];
  const current = step?.to ?? data.initial;
  const done = cursor === steps.length;
  const next = done ? "" : instruction(brief.id, step, steps[cursor]);
  const assignment = handoff(data, path, cursor);
  const available = choices(scenarios, path, cursor);
  const url = (i: number, n: number) => scenarios[i].href + "&step=" + n;

  // Anchors keep the walkthrough usable without hydration, including deep
  // links into a specific checkpoint. Do not fill Back with every step.
  function move(i: number, n: number) {
    const href = url(i, n);
    window.history.replaceState(window.history.state, "", href);
    setPosition({ index: i, cursor: n });
  }
  function link(i: number, n: number) {
    return {
      href: url(i, n),
      onClick: (e: MouseEvent<HTMLAnchorElement>) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        move(i, n);
      },
    };
  }
  return <article className="rp size">
    <title>{brief.title + " | Flatline walkthrough"}</title>
    <meta name="description" content={data.summary} />
    <div className="rp-heading">
        <nav>{data.academy ? <a href={data.academy.href}>State Academy · Lesson {data.academy.number}</a> : <a href="/docs">Developer guides</a>} / <a href={path.chart}>Statechart catalogue</a></nav>
        <h1>{brief.title}</h1><p>{data.summary}</p>
    </div>
    {sandbox ? <Crash data={data} close={() => setSandbox(false)} /> :
      <div className="rp-grid">
        <div className="rp-trace">
          <div className="rp-bar">
            {ready ? <label>Scenario
              <select value={index} onChange={e => move(Number(e.target.value), 0)}>
                {scenarios.map((s, i) => <option value={i} key={s.name}>{s.name}</option>)}
              </select>
            </label> : <a href={path.chart}>Scenario · {path.name}</a>}
            {ready && data.family && <button className="rp-crash" onClick={() => setSandbox(true)}>Crash a worker · WASM</button>}
          </div>
          <div aria-live="polite" className="rp-status">
            <div className="rp-progress">
              <span>Step {cursor} of {steps.length}</span>
              {done && <span>{data.terminals.includes(current) ? "Terminal state" : "Trace ends here"}</span>}
            </div>
            <ol className="rp-track" aria-label="Replay position">
              {[data.initial, ...steps.map(s => s.to)].map((state, n) => <li key={n}>
                <a {...link(index,n)} aria-label={n + " · " + (steps[n-1]?.event ?? "Start") + " · " + state}
                  title={state} aria-current={n === cursor ? "step" : undefined} data-past={n < cursor}>{n}</a>
              </li>)}
            </ol>
            <div className="rp-chart">
              {step && <><span>{step.from}</span><div>{step.event}<i aria-hidden="true" /></div></>}
              <strong key={cursor + current}>{current}</strong>
            </div>
            <p>{step ? explanation(brief.id, step) : brief.invariant}</p>
          </div>
          <div className="rp-controls">
            {cursor > 0 && <a {...link(index, cursor - 1)}>Back</a>}
            {done ? <a className="rp-primary" {...link(index,0)}>Play again</a> :
              <a className="rp-primary" {...link(index,cursor + 1)}>
                {next === steps[cursor].event ? "Next · " : ""}{next}
              </a>}
            {cursor > 1 && !done && <a {...link(index, 0)}>Reset</a>}
          </div>
          <a className="rp-jump line" href="#source">Follow this step in the code</a>
          {available.length > 1 && <div className="rp-branches">
            <strong>Try another event</strong>
            {available.slice(1).map(({ index: i, next, name }) =>
              <a key={next.event} {...link(i, cursor + 1)}>
                <span>{instruction(brief.id, step, next)}</span>
                <small>{name}</small>
              </a>)}
          </div>}
          <dl className="rp-rule">
            {step && <><dt>Guard</dt><dd>{step.guard}</dd>
              {explanation(brief.id, step) !== step.action && <><dt>Action</dt><dd>{step.action}</dd></>}</>}
            {done && <><dt>Expected</dt><dd>{path.expect}</dd></>}
            <dt>Recovery</dt><dd>{brief.recovery}</dd>
          </dl>
          {cursor > 0 && <details>
            <summary>Event history ({cursor})</summary>
            <ol>{steps.slice(0, cursor).map((s, i) => <li key={i}><a {...link(index, i+1)}>{s.event} → {s.to}</a> · {s.action}</li>)}</ol>
          </details>}
          <p className="rp-foot">
            <a className="line" href={url(index, cursor)} target="_top">Link to this step</a>
            <a className="line" href={assignment.checkpoint.brief} target="_blank" rel="noopener">Step JSON</a>
            <a className="line" href={path.brief} target="_blank" rel="noopener">Scenario JSON</a>
          </p>
        </div>
        <Inspector data={data} navigation={{cursor, total:steps.length, go:n => move(index,n), lab:"/lab/" + brief.id + "?scenario=" + encodeURIComponent(path.name) + "&step=" + cursor}} focus={step ?? steps[0]} assignment={assignment} brief={assignment.checkpoint.brief} />
      </div>}
    <footer>
      <p>{brief.evidence} · {brief.scope} The highlighted code corresponds to the scenario. Run the cited test to verify the implementation.</p>
      <p>Flatline {brief.flatline} · Blood {brief.blood} is pre-alpha. All inputs are synthetic.</p>
      <nav>{brief.guides.map(guide => <a key={guide.href} href={guide.href}>{guide.title}</a>)}</nav>
    </footer>
  </article>;
}
