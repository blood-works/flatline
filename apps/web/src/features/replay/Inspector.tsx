import { matchingSource } from "./source";
import { useHydrated } from "vessel-react";
import { highlight } from "../../content/highlight";
import { useEffect, useMemo, useRef, useState } from "react";
import { sourceLine, type Replay, type Step } from "./trace";

export function Copy({ text, label }: { text: string, label: string }) {
  const ready = useHydrated();
  const [result, setResult] = useState("");
  useEffect(() => {
    if (!result) return;
    const id = setTimeout(() => setResult(""), 2000);
    return () => clearTimeout(id);
  }, [text, result]);
  if (!ready) return null;
  return <button type="button" className="copy" aria-live="polite" onClick={async () => {
    try {
      await navigator.clipboard.writeText(text);
      setResult("Copied");
    } catch { setResult("Select text to copy"); }
  }}>{result || label}</button>;
}

type Props = {
  data: Replay; focus?: Step; assignment: object; brief?: string; match?: string;
  navigation?: { cursor:number; total:number; go:(n:number)=>void; lab:string };
};

export function Inspector({ data, focus, assignment, brief, match, navigation:nav }: Props) {
  const ready = useHydrated();
  const [agent, setAgent] = useState(false);
  const [expanded, expand] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const source = useRef<HTMLPreElement>(null);
  const { code, file } = data;
  const filenameStart = file.lastIndexOf("/") + 1;
  const { blood, reference, evidence } = data.brief;
  const [full, setFull] = useState("");
  const [status, setStatus] = useState("");
  const [whole, setWhole] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    setFull("");
    setWhole(false);
    setStatus("");
    return () => request.current?.abort();
  }, [data.brief.id, code, !!match]);
  const showing = whole && full.includes(code);
  const text = showing ? full : code;
  const offset = showing ? full.slice(0,full.indexOf(code)).split("\n").length - 1 : 0;
  const lines = useMemo(() => text.split("\n"), [text]);
  const tokens = useMemo(() => lines.map(line => highlight(line + "\n", "blood").map(({value,tone},j) =>
    tone ? <span key={j} className={tone}>{value}</span> : value)), [lines]);
  const relative = match ? code.split("\n").findIndex(line => line.includes(match)) : sourceLine(code, reference.symbol, focus);
  const selected = relative < 0 ? -1 : offset + relative;
  async function toggleFile() {
    if (showing) return setWhole(false);
    if (full.includes(code)) return setWhole(true);
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    setStatus("Loading…");
    try {
      const body = await matchingSource(data.brief.id, code, !!match, current.signal);
      if (current.signal.aborted) return;
      setFull(body);
      setWhole(true);
      setStatus("");
    } catch {
      if (current.signal.aborted) return;
      setStatus("Matching file unavailable. The excerpt is still shown.");
    }
  }
  const indent = lines[selected]?.search(/\S/);
  const boundary = lines.findIndex((l,i) => i > selected && l.trim() && l.search(/\S/) <= indent);
  const end = selected >= 0 && lines[selected].trimStart().startsWith(".") && lines[selected].endsWith("{") && boundary > selected
    ? boundary : selected;
  const json = JSON.stringify(assignment, null, 2);
  function follow() {
    const pane = source.current;
    const mark = pane?.querySelector("mark");
    if (!pane || !mark) return;
    const last = pane.querySelector<HTMLElement>("[data-end]") ?? mark;
    const block = last.offsetTop + last.offsetHeight - mark.offsetTop;
    // Keep nearby lines still, and fit the entire decision whenever possible.
    if (mark.offsetTop < pane.scrollTop + 20 || last.offsetTop + last.offsetHeight > pane.scrollTop + pane.clientHeight - 20) {
      pane.scrollTop = mark.offsetTop - Math.max(42, (pane.clientHeight - block)/2);
    }
  }
  useEffect(() => {
    if (expanded && !dialog.current?.open) dialog.current?.showModal();
    follow();
    if (!source.current || !window.ResizeObserver) return;
    const observer = new ResizeObserver(follow);
    observer.observe(source.current);
    return () => observer.disconnect();
  }, [expanded, selected, agent, text, focus, nav?.cursor]);
  const reader = <>
    <div className="rp-locator">
      <strong>{focus?.event ?? match ?? reference.symbol}</strong>
      {selected >= 0 && <button onClick={follow} title="Show the current branch">{showing ? "File" : "Excerpt"} line {selected+1}{end>selected && "–" + (end+1)}</button>}
      {ready && <button disabled={status==="Loading…"} onClick={toggleFile}>{status==="Loading…" ? status : showing ? "Excerpt" : "Full file"}</button>}
      {ready && <button onClick={() => expanded ? dialog.current?.close() : expand(true)}>{expanded ? "Close" : "Expand code"}</button>}
    </div>
    {status && status!=="Loading…" && <p role="alert">{status}</p>}
    <pre ref={source} className="rp-source" tabIndex={0} aria-label={"Blood source for " + reference.symbol}><code>{tokens.map((row, i) => {
      return <span className="rp-row" key={i} data-line={i+1} data-active={i>=selected && i<=end || undefined} data-end={i===end || undefined}>
        <span>{i === selected ? <mark>{row}</mark> : row}</span>
      </span>;
    })}</code></pre>
    {nav && ready && <div className="rp-stepper">
      <button disabled={!nav.cursor} onClick={() => nav.go(nav.cursor-1)}>Previous</button>
      <span aria-live="polite">Step {nav.cursor} of {nav.total} · {nav.cursor && focus ? focus.to : data.initial}</span>
      <button disabled={nav.cursor === nav.total} onClick={() => nav.go(nav.cursor+1)}>Next step</button>
    </div>}
  </>;
  return <aside className="rp-inspect" id="source">
    <div className="rp-tabs">
      {ready ? <><button aria-pressed={!agent} onClick={() => setAgent(false)}>Blood {blood}</button>
      <button aria-pressed={agent} onClick={() => setAgent(true)}>Agent brief</button></> : <><strong>Blood {blood}</strong><a className="line" href={brief}>Agent brief</a></>}
      <Copy key={agent ? "brief" : "code"} text={agent ? json : text} label={agent ? "Copy brief" : "Copy code"} />
    </div>
    {agent ? <>
      <p>Copy this checkpoint with its test and safety limits. {brief && <a className="line" target="_blank" rel="noopener" href={brief}>Step JSON</a>}</p>
      <pre tabIndex={0} aria-label="Agent brief for this step"><code>{json}</code></pre>
    </> : <>
      <div className="rp-file">
        <a className="line" target="_blank" rel="noopener" href={"https://github.com/blood-works/flatline/blob/main/" + file}>
          {file.slice(0, filenameStart)}<wbr />{file.slice(filenameStart)}
        </a>
        {nav && <a className="line" href={nav.lab}>Edit chart in Blood</a>}
      </div>
      {evidence === "Design" && <p>Related reference only</p>}
      {expanded ? <dialog className="rp-expanded" ref={dialog} aria-label="Expanded Blood source" onClose={() => expand(false)}>
        {reader}
      </dialog> : reader}
    </>}
    <div className="rp-command">
      <div><a className="line" href="/docs/quickstart#prerequisites" target="_top">Run from the checkout</a>
      <Copy text={reference.command} label="Copy test" /></div>
      <code>{reference.command}</code>
      <p>{reference.scope}</p>
    </div>
  </aside>;
}
