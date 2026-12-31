import { useContext, useEffect, useMemo, useRef, type CSSProperties } from "react";
import { MotionState, useAnimation } from "../../../global/useAnimation";
import { Icon } from "../../../components/Icon";
import { StoryCaption } from "../StoryCaption";
import { AnimatedNumber } from "../../../components/AnimatedNumber";
import { network, phoneMap, queueX } from "../network";
import { digits, orderCapacity } from "../metrics";
import { queueHistory, queueSeconds } from "../strip";
import { stages, type Frame, type Partner } from "../types";
import { useChartMotion, useSweep } from "../useSweep";
import { Figure } from "./Figure";
import type { Feed } from "../useFeed";

function QueueChart({ stage, history, moving }: {
  stage: Partner;
  history: ReturnType<typeof queueHistory>;
  moving: boolean;
}) {
  const track = useSweep(history.time, moving);
  return (
    <div
      className="queueWindow"
      data-queue={stage}
      style={{
        "--desktop-x": (queueX[stage] / 1440) * 100 + "%",
        "--phone-y": (phoneMap.queueTop[stage] / phoneMap.height) * 100 + "%",
      } as CSSProperties}
    >
      <div className="queueTrack" ref={track} style={{ width: (60 / queueSeconds) * 100 + "%" }}>
        <svg viewBox="0 0 60 45" preserveAspectRatio="none">
          {history.samples.map(({ frame, x }) => {
            const { queued, down } = frame[stage];
            return (
              <rect
                key={frame.sampled_ms}
                x={x}
                y={42 * (1 - Math.min(1, queued / history.peak))}
                width="0.5"
                height="45"
                fill={down ? "#d70c29" : queued ? "#757f8a" : "#c9cfd5"}
              />
            );
          })}
        </svg>
      </div>
    </div>
  );
}

function QueuePlots({ frames }: { frames: Frame[] }) {
  const viewport = useRef<HTMLDivElement>(null);
  const moving = useChartMotion(viewport);
  const history = useMemo(() => queueHistory(frames), [frames]);
  return (
    <div className="queuePlots" aria-hidden="true" ref={viewport} data-moving={moving}>
      {stages.map((stage) => (
        <QueueChart key={stage} stage={stage} history={history} moving={moving} />
      ))}
    </div>
  );
}

const phoneGeometry = {
  "--phone-aspect": phoneMap.width + " / " + phoneMap.height,
  "--phone-queue-x": (phoneMap.queueX / phoneMap.width) * 100 + "%",
  "--phone-queue-height": (phoneMap.queueHeight / phoneMap.height) * 100 + "%",
} as CSSProperties;

function Network({ feed }: { feed: Feed }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const draw = useMemo(network, []);
  const { paused } = useContext(MotionState);
  const snapshot = useRef(feed);
  useEffect(() => {
    snapshot.current = feed;
    // In motion, the next display frame consumes the sample. Painting here as well
    // would snap the values and repeat a full canvas draw at every poll.
    if (
      canvas.current &&
      !document.hidden &&
      (paused || !feed.live || matchMedia("(prefers-reduced-motion: reduce)").matches)
    ) {
      draw(canvas.current, feed, feed.live, 0, true);
    }
  }, [feed, draw, paused]);
  const animate = useMemo(
    () => (dt: number, reduced: boolean) => {
      if (canvas.current && (snapshot.current.live || !dt))
        draw(canvas.current, snapshot.current, snapshot.current.live, dt, reduced);
    },
    [draw],
  );
  useAnimation(canvas, animate);
  const { frame: f } = feed;
  return (
    <figure className="orderNetwork" style={phoneGeometry}>
      <canvas
        ref={canvas}
        role="img"
        aria-label="Orders from the web store, marketplace and trade accounts enter the central ERP. It reserves stock in Manchester, Rotterdam or Leipzig. Each order waits for payment approval and a carrier label before the ERP records dispatch."
      />
      {f && <QueuePlots key={f.started_ms} frames={feed.frames} />}
      <figcaption className="srOnly">
        {f && (
          <>
            Web store {digits(f.web)}, marketplace {digits(f.marketplace)}, trade {digits(f.trade)}.{" "}
            Central ERP has {digits(f.stock.queued)} queued. Payments and dispatch have{" "}
            {f.durable && "approximately "}{digits(f.payment.queued)} and {digits(f.shipping.queued)} queued.{" "}
          </>
        )}
        {feed.live && "Counts update every second. Moving marks show relative traffic."}
      </figcaption>
    </figure>
  );
}

export function Topology({ feed }: { feed: Feed }) {
  const { frame: f, rate, live, accounted, unbalanced, fault } = feed;
  const unavailable = !f && feed.status === "offline";
  const warning = f && (feed.alert || !accounted || unbalanced || f.overdue > 0 || f.audit_failures > 0);
  return (
    <section aria-labelledby="run-heading" className="size">
      <div className="runIntro">
        <h2 className="srOnly" id="run-heading">European order flow</h2>
        {unavailable ? (
          <p>The diagram shows the order routes. Traffic and totals will return when the feed reconnects.</p>
        ) : (
          <dl className="rateFigures">
            <Figure value={live ? rate((s) => s.received) : undefined} label="Orders in /s" />
            <Figure value={live ? rate((s) => s.transitions) : undefined} label={f?.durable ? "ERP steps /s" : "ERP transitions /s"} />
            <Figure value={live ? rate((s) => s.completed) : undefined} label="Completed /s" />
            <div className={f && f.open >= orderCapacity ? "exception" : undefined}>
              <dt>Open orders</dt>
              <dd className="runCapacity">
                <AnimatedNumber value={f?.open} instant={!live} />
                <small> / {digits(orderCapacity)}</small>
              </dd>
            </div>
          </dl>
        )}
      </div>
      <Network feed={feed} />
      {unavailable ? (
        <div className="runAlternatives" id="throughput">
          <a className="wideLink" href="/statecharts#shop">
            Follow an order <Icon name="arrow-right" />
          </a>
          <a className="line" href="/performance#storage">View recorded recovery tests</a>
        </div>
      ) : (
        <div className="runStory">
          <StoryCaption feed={feed} alert={!!(warning || fault)} />
          <dl>
            <Figure value={feed.waiting} label={f?.durable ? "Processing (est.)" : "In processing"} />
            <Figure value={feed.queued} label={f?.durable ? "Queued (est.)" : "Queued"} />
            <Figure value={f?.missing} alert={!!f?.missing} label={f?.durable ? "Shortfall" : "Missing"} />
          </dl>
        </div>
      )}
    </section>
  );
}
