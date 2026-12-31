import {
  createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Link } from "vessel-react";
import { Icon } from "../site/Icon";
import type { DeploymentInfo } from "./deployment";
import { drill, service, utc } from "./metrics";
import { MotionState } from "../site/useAnimation";
import { ServicePreview } from "./ServiceMap";
import type { Feed } from "./useFeed";
import "./railwayBadge.css";

type Observation = { data?: DeploymentInfo; previous?: DeploymentInfo; stale: boolean };
const interval = 5000;
export const Observed = createContext<Observation>({ stale: false });
export function DeploymentProvider({ children, enabled = true }: { children: ReactNode; enabled?: boolean }) {
  const [info, update] = useState<Observation>({ stale: false });
  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    let timer = 0;
    let pending = false;
    async function poll() {
      if (document.hidden || abort.signal.aborted || pending) return;
      pending = true;
      try {
        const r = await fetch("/api/deployment", {
          cache: "no-store",
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(3500)]),
        });
        if (!r.ok) throw Error("Unavailable");
        const data = await r.json();
        if (abort.signal.aborted) return;
        if (!data) {
          update({ stale: false });
          return; // The deployment endpoint is disabled in local and private environments.
        }
        update((last) => ({ data, previous: last.stale ? undefined : last.data, stale: false }));
      } catch {
        if (abort.signal.aborted) return;
        update((last) => ({ data: last.data, stale: true }));
      } finally {
        pending = false;
      }
      timer = window.setTimeout(poll, interval);
    }
    function resume() {
      window.clearTimeout(timer);
      if (!document.hidden) void poll();
    }
    document.addEventListener("visibilitychange", resume);
    void poll();
    return () => {
      abort.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [enabled]);
  return <Observed.Provider value={info}>{children}</Observed.Provider>;
}

function statusMessage(feed: Feed) {
  if (feed.status === "offline") return "Feed unavailable";
  if (!feed.live) return feed.frame ? "Reconnecting" : "Connecting";
  if (feed.alert) return feed.alert;
  if (feed.fault && !drill(feed.frames)) return `${service[feed.fault]} delayed`;
}

export function RailwayBadge({ feed, toSimulation = false }: { feed: Feed; toSimulation?: boolean }) {
  const { data, stale } = useContext(Observed);
  const notice = statusMessage(feed);
  if (!toSimulation && !data && !stale) return <>{notice ?? "Live ERP simulation"}</>;

  const live = !!data && !stale && !notice;
  const label = live
    ? "Live on Railway"
    : toSimulation && !data && !stale
      ? "View simulation"
      : notice ?? "Railway data stale";
  const action = toSimulation ? "View European order flow" : "Inspect the Railway deployment and service uptime";
  return <DeploymentLink label={label} live={live} action={action} toSimulation={toSimulation} />;
}

function DeploymentLink({ label, live, action, toSimulation }: {
  label: string;
  live: boolean;
  action: string;
  toSimulation: boolean;
}) {
  const { data, previous, stale } = useContext(Observed);
  const { paused } = useContext(MotionState);
  const trigger = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const [open, setOpen] = useState(false);
  const id = useId();
  const showMap = open && !!data?.nodes;

  function show(next: boolean, delay = 0) {
    window.clearTimeout(timer.current);
    if (delay) timer.current = window.setTimeout(() => setOpen(next), delay);
    else setOpen(next);
  }

  useEffect(() => () => window.clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    if (!showMap) return;
    // The graph clips its contents. Place the preview outside it and flip at the viewport edge.
    function position() {
      const anchor = trigger.current!.getBoundingClientRect();
      const box = panel.current!;
      if (anchor.bottom < 0 || anchor.top > window.innerHeight) return show(false);
      const width = document.documentElement.clientWidth;
      const height = window.innerHeight;
      const below = height - anchor.bottom;
      const space = Math.max(anchor.top, below);
      const gap = 12;
      const left = anchor.left < width / 2 ? anchor.left : anchor.right - box.offsetWidth;
      const side = anchor.left > box.offsetWidth + 24 ? anchor.left - box.offsetWidth - gap
        : width - anchor.right > box.offsetWidth + 24 ? anchor.right + gap : undefined;
      const beside = space < box.scrollHeight + 24 && side !== undefined;
      box.style.maxHeight = (beside ? height - 24 : space - 24) + "px";
      box.style.left = (beside ? side : Math.max(16, Math.min(left, width - box.offsetWidth - 16))) + "px";
      const top = beside ? anchor.top - box.offsetHeight / 2
        : below >= box.offsetHeight + 24 ? anchor.bottom + gap : anchor.top - box.offsetHeight - gap;
      box.style.top = Math.max(gap, Math.min(top, height - box.offsetHeight - gap)) + "px";
    }
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape") show(false);
    }
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, { passive: true });
    document.addEventListener("keydown", dismiss);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position);
      document.removeEventListener("keydown", dismiss);
    };
  }, [showMap]);

  return (
    <span
      className="railTrigger"
      ref={trigger}
      onPointerEnter={(e) => { if (e.pointerType === "mouse") show(true, 140); }}
      onPointerLeave={() => show(false, 150)}
      onFocus={(e) => { if (e.target.matches(":focus-visible")) show(true); }}
      onBlur={() => show(false)}
    >
      <Link
        className="railBadge"
        href={toSimulation ? "/reliability" : "#deployment"}
        data-live={live}
        aria-label={`${label}. ${action}`}
        aria-describedby={showMap ? id : undefined}
        onClick={() => show(false)}
      >
        {label}
        <Icon name="arrow-right" />
      </Link>
      {showMap && data?.nodes && createPortal(
        <div className="railPeek" role="tooltip" id={id} ref={panel}>
          <div className="railPeekTitle">
            <strong>Railway deployment</strong>
            <span>{stale ? "Last readings" : data.nodes.length + " services reporting"} · {utc(data.at)} UTC</span>
          </div>
          <ServicePreview nodes={data.nodes} previous={previous} moving={live && !paused} />
        </div>,
        document.body,
      )}
    </span>
  );
}
