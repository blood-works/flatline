import {
  useContext, useEffect, useId, useLayoutEffect, useRef, useState,
} from "react";
import { createPortal } from "react-dom";
import { Link } from "vessel-react";
import { Icon } from "../../../components/Icon";
import { Observed } from "../state/deployment";
import { drill, service, utc } from "../metrics";
import { MotionState } from "../../../global/useAnimation";
import { useDeferredModule } from "../../../global/useDeferredModule";
import type { Feed } from "../state/useFeed";
import "../styles/railwayBadge.css";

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

const loadPreview = () => import("./ServiceMap");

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
  const { module } = useDeferredModule(open && !!data?.nodes, loadPreview);
  const showMap = open && !!data?.nodes && !!module;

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
      {showMap && module && data?.nodes && createPortal(
        <div className="railPeek" role="tooltip" id={id} ref={panel}>
          <div className="railPeekTitle">
            <strong>Railway deployment</strong>
            <span>{stale ? "Last readings" : data.nodes.length + " services reporting"} · {utc(data.at)} UTC</span>
          </div>
          <module.ServicePreview nodes={data.nodes} previous={previous} moving={live && !paused} />
        </div>,
        document.body,
      )}
    </span>
  );
}
