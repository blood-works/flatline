import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { AnimatedReading } from "../../components/AnimatedNumber";
import { RailwayBadge } from "./RailwayBadge";
import { utc, digits } from "./metrics";
import { orderTrend, runAge } from "./soakReadings";
import type { Feed } from "./useFeed";
import "./soak.css";

export function SoakIntro({ feed }: { feed: Feed }) {
  const { frame, live } = feed;
  const trend = orderTrend(feed.frames);
  const elapsed = frame && runAge(frame.sampled_ms - frame.started_ms);
  return (
    <header className="soakIntro size">
      <div>
        <h1>Live simulations</h1>
        <p>
          We run Flatline around the clock. This soak test interrupts services as simulated
          orders arrive, then checks for lost orders and stock discrepancies after recovery.
        </p>
      </div>
      <div className="soakRecord">
        <div className="soakClock">
          <span>{frame && !live ? "Elapsed at last sample" : "Time since run started"}</span>
          <strong className={elapsed?.includes("d") ? "withDays" : undefined}>
            <AnimatedReading value={elapsed} instant={!live} />
          </strong>
          <small>Includes interruptions</small>
        </div>
        <figure className="soakPlot">
          <svg viewBox="0 0 600 76" preserveAspectRatio="none" aria-hidden="true">
            {trend && <path d={trend.path} vectorEffect="non-scaling-stroke" />}
          </svg>
          <figcaption>
            {trend ? <>
              <span>Open orders · 60s</span>
              <span>Peak {digits(trend.peak)}</span>
            </> : feed.status === "offline" ? "Order readings unavailable" : "Waiting for order samples"}
          </figcaption>
        </figure>
      </div>
    </header>
  );
}

type View = { id: string; label: string; compact: string; content: ReactNode | ((active: boolean) => ReactNode) };

// Each view declares its own panel. Navigation and the source clock stay
// mounted so switching between a workflow and its topology never resets time.
export function SimulationViews({ feed, views }: { feed: Feed; views: View[] }) {
  const [selected, select] = useState(views[0].id);
  const { frame, live } = feed;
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
          <span role="status"><RailwayBadge feed={feed} /></span>
          {frame && (
            <time dateTime={new Date(frame.sampled_ms).toISOString()}>
              {!live && "Last sample "}
              <AnimatedReading value={utc(frame.sampled_ms)} instant={!live} /> UTC
            </time>
          )}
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
