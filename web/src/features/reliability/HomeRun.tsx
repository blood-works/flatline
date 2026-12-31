import { createContext, memo, useContext, useRef, type ReactNode } from "react";
import { AnimatedReading, FittedCount } from "../../components/AnimatedNumber";
import { duration, utc } from "./metrics";
import { DeploymentProvider, Observed } from "./state/deployment";
import { RailwayBadge } from "./RailwayBadge";
import { useNearbyModule } from "../../global/useDeferredModule";
import { useFeed, type Feed } from "./useFeed";

const HomeFeed = createContext<Feed | null>(null);

// Keep the headline and the plot on the same sample and polling schedule.
export function HomeSimulation({ children }: { children: ReactNode }) {
  const section = useRef<HTMLDivElement>(null);
  const feed = useFeed(section);
  return (
    <div ref={section}>
      <DeploymentProvider enabled={feed.observing}>
        <HomeHeadline feed={feed} />
        <HomeFeed.Provider value={feed}>{children}</HomeFeed.Provider>
      </DeploymentProvider>
    </div>
  );
}

const marks = [
  ["moterv", "MOTERV", true],
  ["blood", "Blood", true],
  ["railway", "Railway", false],
  ["tec2000", "TEC 2000", true],
  ["vessel", "VesselJS", true],
  ["github", "GitHub", false],
  ["postgresql", "PostgreSQL", false],
  ["sqlite", "SQLite", false],
] as const;

const ProjectMarks = memo(function ProjectMarks() {
  return (
    <div className="demoBrands" role="group" aria-label="Project organisations and technologies" tabIndex={0}>
      <div className="demoTrack">
        {[false, true].map((copy) => (
          <ul key={String(copy)} aria-hidden={copy || undefined}>
            {marks.map(([key, name, wordmark]) => (
              <li key={key} data-mark={key}>
                <span role={wordmark ? "img" : undefined} aria-label={wordmark ? name : undefined} />
                {!wordmark && name}
              </li>
            ))}
          </ul>
        ))}
      </div>
    </div>
  );
});

function HomeHeadline({ feed }: { feed: Feed }) {
  const { data, stale } = useContext(Observed);
  const frame = feed.frame;
  const lastSample = !feed.live && frame ? frame.sampled_ms : undefined;
  // The ERP's boot clock is independent of the ledger, which survives restarts.
  const uptime = !stale && data ? duration(data.relay.uptime * 1000) : undefined;
  const readings = [
    ["Orders received", frame?.received],
    ["Orders completed", frame?.completed],
    ["Orders recovered", frame?.recovered],
    ["Open orders", frame?.open],
    ["Services reporting", stale ? undefined : data?.nodes?.length],
    ["Orders in /s", feed.live ? feed.rate((s) => s.received) : undefined],
    ["ERP steps /s", feed.live ? feed.rate((s) => s.transitions) : undefined],
    ["Order retries", frame?.retries],
    ["Receipts reconciled", frame?.reconciled],
  ] as const;
  return (
    <section className="demoSummary" aria-label="ERP simulation">
      <div className="demoBar">
        {feed.status === "offline" && !frame ? (
          <div className="size demoUnavailable" role="status">
            <span>
              Live order totals are unavailable.{" "}
              {uptime ? <>ERP uptime <AnimatedReading value={uptime} /></> : "We’ll keep checking."}
            </span>
            <a className="line" href="/reliability">View the order network</a>
          </div>
        ) : (
          <dl className="size">
            {lastSample !== undefined ? (
              <div className="lastSample">
                <dt>Last sample (UTC)</dt>
                <dd>
                  <time dateTime={new Date(lastSample).toISOString()}>{utc(lastSample)}</time>
                </dd>
              </div>
            ) : (
              <div title="Time since the demo ERP process last started">
                <dt>ERP uptime</dt>
                <dd><AnimatedReading value={uptime} /></dd>
              </div>
            )}
            {readings.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd><FittedCount value={value} label={label} /></dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      <ProjectMarks />
    </section>
  );
}

const loadChart = () => import("./Throughput");

export function HomeRun() {
  const plot = useRef<HTMLDivElement>(null);
  const { module: chart, failed } = useNearbyModule(plot, loadChart);
  const feed = useContext(HomeFeed);
  if (!feed) throw Error("HomeRun needs HomeSimulation");
  return (
    <div className="homeRun" ref={plot}>
      <div className="row">
        <h3>European order flow</h3>
        <RailwayBadge feed={feed} toSimulation />
      </div>
      <div className={feed.status === "offline" && feed.frames.length < 2 ? undefined : "homePlot"}>
        {chart && feed.frames.length > 1 ? (
          <chart.Throughput frames={feed.frames} compact live={feed.live} />
        ) : (
          <p>
            {failed ? "Open the live simulation to see throughput and recovery." : feed.status === "offline"
              ? "Throughput will appear here when the simulation feed reconnects."
              : "The simulation follows stock reservations, payments and dispatch across three European warehouses."}
          </p>
        )}
      </div>
    </div>
  );
}
