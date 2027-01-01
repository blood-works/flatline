import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { AnimatedNumber, AnimatedReading } from "../../../components/AnimatedNumber";
import { RailwayBadge } from "./RailwayBadge";
import { Figure } from "./Figure";
import { utc, digits, orderCapacity } from "../metrics";
import { orderTrend, testPauses } from "../services/soakReadings";
import { useChartMotion, useSweep } from "../state/useSweep";
import { origin, minute, sweepBufferMs } from "../strip";
import type { Feed } from "../state/useFeed";
import "../styles/soak.css";

function OrderTrace({ feed }: { feed: Feed }) {
  const plot = useRef<HTMLElement>(null);
  const { frame, live } = feed;
  const trend = orderTrend(feed.frames);
  const time = frame?.sampled_ms ?? 0;
  const pauses = trend ? testPauses(feed.frames) : [];
  const moving = useChartMotion(plot);
  const track = useSweep(time, moving && !!trend);
  // Use the same measured clock and rolling minute grid as the throughput chart.
  const offset = (time - origin(time) - minute) / 100;
  return (
    <figure className="soakPlot" ref={plot}>
      <figcaption>
        <div>
          <span>Open orders</span>
          <strong><AnimatedNumber value={frame?.open} instant={!live} /></strong>
          <span className="limit"> / {digits(orderCapacity)}</span>
        </div>
        <span>Peak <b><AnimatedNumber value={trend?.peak} instant={!live} /></b></span>
        {!!pauses.length && <span className="srOnly">
          Service pauses in the last minute. {pauses.map(p => p.label + " at " + utc(p.time) + " UTC").join(", ")}.
        </span>}
      </figcaption>
      <div className="traceWindow" aria-hidden="true">
        <div className="traceTrack" ref={track}>
          <svg viewBox="0 0 600 76" preserveAspectRatio="none">
            <defs>
              <linearGradient id="orderTint" x1="0" y1="0" x2="0" y2="1">
                <stop stopColor="#ff4450" stopOpacity=".45" />
                <stop offset="1" stopColor="#ff3048" stopOpacity=".04" />
              </linearGradient>
              <pattern id="orderRibs" width="4" height="80" patternUnits="userSpaceOnUse">
                <path d="M1 0V80" stroke="#ff5362" strokeWidth="1.6" />
              </pattern>
            </defs>
            {trend && <g transform={`translate(${offset})`}>
              <path d={trend.area} fill="url(#orderTint)" />
              <path d={trend.area} fill="url(#orderRibs)" opacity=".64" />
              <path d={trend.path} vectorEffect="non-scaling-stroke" stroke="#ff5362"
                strokeWidth="2" strokeLinejoin="round" fill="none" />
            </g>}
          </svg>
          {pauses.map(({ time: start, label }) => (
            <span key={start} className="traceMarker"
              style={{
                left: (start - origin(time)) / minute * 100 + "%",
                "--from-end": (time - start - (moving ? sweepBufferMs : 0)) / minute * 100 + "cqi",
              } as CSSProperties}>
              <span>{label}</span>
            </span>
          ))}
        </div>
        {!trend && <span>{feed.status === "offline" ? "Order readings unavailable" : "Waiting for order samples"}</span>}
      </div>
      <div className="traceAxis">
        <span>Last 60 seconds</span>
        {frame && <time dateTime={new Date(time).toISOString()}>
          {!live && "Last sample "}<AnimatedReading value={utc(time)} instant={!live} /> UTC
        </time>}
      </div>
    </figure>
  );
}

export function SoakIntro({ feed }: { feed: Feed }) {
  const { live, rate, frame } = feed;
  return (
    <header className="soakIntro">
      <div className="size">
        <div className="soakLead">
          <h1>Live simulations</h1>
          <p>Every 20 seconds, we pause a service on Railway. Watch Flatline clear the backlog while new orders keep arriving.</p>
          <dl className="rateFigures">
            <Figure value={live ? rate(s => s.received) : undefined} label="Orders in /s" />
            <Figure value={live ? rate(s => s.transitions) : undefined} label="ERP steps /s" />
            <Figure value={live ? rate(s => s.completed) : undefined} label="Completed /s" />
          </dl>
        </div>
        <OrderTrace key={frame?.started_ms} feed={feed} />
      </div>
    </header>
  );
}

type View = { id: string; label: string; compact: string; content: ReactNode | ((active: boolean) => ReactNode) };

// Each view declares its own panel. Navigation and the source clock stay
// mounted so switching between a workflow and its topology never resets time.
export function SimulationViews({ feed, views }: { feed: Feed; views: View[] }) {
  const [selected, select] = useState(views[0].id);
  const { elapsed, live } = feed;
  const keys = views.map(view => view.id).join(" ");
  useEffect(() => {
    let scroll = 0;
    function followFragment() {
      cancelAnimationFrame(scroll);
      const hash = location.hash.slice(1);
      const ids = keys.split(" ");
      const panel = document.getElementById(hash)?.closest('[role="tabpanel"]');
      const next = ids.includes(hash) ? hash : panel?.id ?? ids[0];
      select(next);
      // Back and Forward can select a different panel while focus stays
      // on the old tab. Preserve the user's position in the tab strip.
      if (document.activeElement?.matches(".soakTabs [role=tab]")) {
        document.getElementById("view-" + next)?.focus({ preventScroll: true });
      } else if (hash && panel?.hasAttribute("hidden")) {
        scroll = requestAnimationFrame(() => document.getElementById(hash)?.scrollIntoView({ block: "nearest" }));
      }
    }
    followFragment();
    window.addEventListener("hashchange", followFragment);
    window.addEventListener("popstate", followFragment);
    return () => {
      cancelAnimationFrame(scroll);
      window.removeEventListener("hashchange", followFragment);
      window.removeEventListener("popstate", followFragment);
    };
  }, [keys]);

  function activate(id: string) {
    if (selected === id) return;
    history.pushState(history.state, "", "#" + id);
    select(id);
  }
  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const n = views.length;
    const i = event.key === "Home" ? 0 : event.key === "End" ? n - 1 :
      event.key === "ArrowLeft" ? (index + n - 1) % n :
      event.key === "ArrowRight" ? (index + 1) % n : -1;
    if (i < 0) return;
    event.preventDefault();
    activate(views[i].id);
    document.getElementById("view-" + views[i].id)?.focus();
  }
  return (
    <>
      <div className="soakNav size">
        <div className="soakTabs" role="tablist" aria-label="Simulation views">
          {views.map(({ id, label, compact }, i) => (
            <button
              key={id} type="button" role="tab" id={"view-" + id}
              aria-selected={selected === id} tabIndex={selected === id ? 0 : -1}
              aria-controls={id} onClick={() => activate(id)}
              onKeyDown={event => navigate(event, i)}
            >
              <span className="srOnly">{label}</span>
              <span className="fullLabel" aria-hidden="true">{label}</span>
              <span className="smallLabel" aria-hidden="true">{compact}</span>
            </button>
          ))}
        </div>
        <div className="runOrigin">
          <span className="soakClock" title="Time since the simulation began, including interruptions and deployments">
            Elapsed{" "}
            <b><AnimatedReading value={elapsed} instant={!live} /></b>
            <span className="srOnly"> Includes interruptions across releases</span>
          </span>
          <span role="status"><RailwayBadge feed={feed} /></span>
        </div>
      </div>
      {views.map(({ id, content }) =>
        <div key={id} id={id} role="tabpanel" aria-labelledby={"view-" + id} hidden={selected !== id} tabIndex={0}>
          {typeof content === "function" ? content(selected === id) : content}
        </div>
      )}
    </>
  );
}
