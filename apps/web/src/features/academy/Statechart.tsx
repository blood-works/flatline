import type { Experiment } from "../../content/experiments";

const icons: Record<string, string> = {
  card:"M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM2 10h20M6 15h4",
  search:"M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6",
  clock:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l4 2",
  tick:"m4 12 5 5L20 6",
  cross:"M6 6l12 12M6 18 18 6",
  box:"M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5v4",
  truck:"M2 6h12v11H9m-5 0H2V6m12 3h4l4 5v3h-2m-4 0h-2m-5 0a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Zm11 0a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
  file:"M5 2h9l5 5v15H5ZM14 2v6h5M9 12h6M9 16h4",
  planet:"M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM5 12C-8 25 28 10 22 7q-1-1-4 0M9 9h1",
  pause:"M9 5v14M15 5v14",
  person:"M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21q0-7 8-7t8 7",
  calendar:"M3 5h18v16H3ZM7 3v4m10-4v4M3 10h18m-13 5 3 3 5-5",
  chart:"M3 3v18h18M7 17v-4m5 4V9m5 8V5",
  mail:"M2 5h20v14H2ZM2 5l10 8L22 5",
  send:"M2 10l20-8-8 20-4-8ZM10 14 22 2",
  bank:"M2 9l10-6 10 6ZM5 12v6m7-6v6m7-6v6M2 21h20",
  undo:"M3 10h11a5 5 0 1 1 0 10H9M8 5l-5 5 5 5",
  grid:"M3 3h7v7H3Zm11 0h7v7h-7ZM3 14h7v7H3Zm11 0h7v7h-7Z",
};

type Edge = { from: string; to: string };
type Point = {x:number; y:number};
const same = (a:Edge, b?:Edge) => a.from === b?.from && a.to === b.to;

// Leave room below each circle for the caption. A repeated state has its
// own loop. The two directions of a retry use separate curved lanes.
function wire(a:Point, b:Point, r:number, reverse:boolean, incomingAbove:boolean) {
  if (a === b) {
    if (!incomingAbove) {
      const h = r === 19 ? 31 : 43;
      return `M${a.x-10} ${a.y-r}c-30 ${-h} 50 ${-h} 20 0`;
    }
    const side = a.x > 250 ? -1 : 1;
    return `M${a.x+side*r} ${a.y-10}c${side*38} -8 ${side*16} ${-r-36} ${-side*(r-11)} ${-r+8}`;
  }
  const dx = b.x-a.x, dy = b.y-a.y;
  if (!dx) {
    const dir = Math.sign(dy);
    return `M${a.x} ${a.y+(dir>0?r+26:-r-2)}V${b.y+(dir>0?-r-5:r+28)}`;
  }
  const side = Math.sign(dx);
  const y1 = a.y + (reverse ? side * 9 : 0);
  const y2 = b.y + (reverse ? side * 9 : 0);
  const x1 = a.x+side*(r+2);
  const x2 = b.x-side*(r+5);
  const reach = (x2-x1)*0.54;
  return `M${x1} ${y1}C${x1+reach} ${y1},${x2-reach} ${y2},${x2} ${y2}`;
}

type Props = { demo:Experiment; trail:Edge[]; motionKey:string; changed:boolean };

function Drawing({ demo, trail, motionKey, changed, small }:Props & {small:boolean}) {
  const last = trail.at(-1);
  const current = last?.to ?? demo.chart.initial;
  const width = small ? 330 : 640;
  const r = small ? 19 : 27;
  const pad = small ? 53 : 86;
  const id = small ? "narrow" : "wide";
  const places: Experiment["places"] = changed && last
    ? { [last.from]: [last.from === current ? 1 : 0,1,last.from,"file"], [current]: [last.from === current ? 1 : 2,1,current,"chart"] }
    : demo.places;
  const top = small ? 46 : 65;
  const spacing = small ? 105 : 111;
  const rows = Math.max(...Object.values(places).map(([,row]) => row));
  const points = new Map(Object.entries(places).map(([key,[col,row]]) =>
    [key, {x: pad + col*(width/2-pad), y:top + (row+(2-rows)/2)*spacing}]));
  const edges = (changed && last ? [last] : demo.paths.flatMap(p=>p.steps))
    .filter((edge,i,all)=>all.findIndex(e=>same(edge,e))===i)
    .sort((a,b)=>Number(same(a,last))-Number(same(b,last)));
  return <svg viewBox={`0 0 ${width} ${top*2+spacing*2+12}`} className={"ac-map " + id} aria-hidden="true">
    <defs>
      {["idle","past","now"].map(t => <marker key={t} id={id+t} markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto">
        <path d="M1 1L9 5L1 9Z" className={"arrow "+t} />
      </marker>)}
    </defs>
    {edges.map(e => {
      const a = points.get(e.from)!;
      const incomingAbove = edges.some(v => v.to===e.from && points.get(v.from)!.x===a.x && points.get(v.from)!.y<a.y);
      const d = wire(a,points.get(e.to)!,r,edges.some(v=>v.from===e.to && v.to===e.from),incomingAbove);
      const tone = same(e,last) ? "now" : trail.some(v=>same(e,v)) ? "past" : "idle";
      return <g key={e.from+"-"+e.to}>
        <path d={d} className={"wire "+tone} markerEnd={`url(#${id+tone})`} />
        {tone==="now" && <path key={motionKey} d={d} className="signal" pathLength="100" />}
      </g>;
    })}
    {Object.entries(places).map(([state,[,,title,icon]]) => {
      const {x,y} = points.get(state)!;
      const active = current===state;
      const visited = trail.some(e=>e.from===state);
      return <g key={state} transform={`translate(${x} ${y})`} className={active ? "current" : visited ? "visited" : "waiting"}>
        {active && <circle key={motionKey} className="ring" r={r+6} />}
        <circle r={r} className="node" />
        <path className="symbol" transform="translate(-12 -12)" d={icons[icon]} />
        <text textAnchor="middle" y={r+19} textLength={title.length>13 && small ? 90 : undefined} lengthAdjust="spacingAndGlyphs">{title}</text>
      </g>;
    })}
  </svg>;
}

export function Statechart(props:Props) {
  return <div className="ac-chart" role="img" aria-label={"Statechart · " + [props.trail[0]?.from ?? props.demo.chart.initial, ...props.trail.map(s=>s.to)].join(" → ")}>
    <Drawing {...props} small={false} />
    <Drawing {...props} small />
  </div>;
}
