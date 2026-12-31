import { createContext, memo, useContext, useRef, type ReactNode } from "react";
import { AnimatedNumber, AnimatedReading } from "./AnimatedNumber";
import { duration } from "./metrics";
import { DeploymentProvider, Observed, RailwayBadge } from "./RailwayBadge";
import { Throughput } from "./Throughput";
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
    <div className="demoWindow demoBrands" role="group" aria-label="Project organisations and technologies" tabIndex={0}>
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
  const frame = feed.live ? feed.frame : undefined;
  // The ERP's boot clock is independent of the ledger, which survives restarts.
  const uptime = !stale && data ? duration(data.relay.uptime * 1000) : undefined;
  const readings = [
    ["Orders completed", frame?.completed],
    ["Orders recovered", frame?.recovered],
    ["ERP steps /s", feed.live ? feed.rate((s) => s.transitions) : undefined],
    ["Services reporting", stale ? undefined : data?.nodes?.length],
    ["Orders received", frame?.received],
    ["Order retries", frame?.retries],
    ["Open orders", frame?.open],
    ["Orders in /s", feed.live ? feed.rate((s) => s.received) : undefined],
    ["Receipts reconciled", frame?.reconciled],
  ] as const;
  return (
    <section className="size demoSummary" aria-label="Live ERP simulation">
      <div className="demoBar">
        <div className="demoLead">
          <RailwayBadge feed={feed} toSimulation />
          <div className="demoUptime" title="Time since the demo ERP process last started">
            ERP uptime <AnimatedReading value={uptime} />
          </div>
        </div>
        <div className="demoWindow" role="group" aria-label="Order simulation readings" tabIndex={0}>
          <div className="demoTrack">
            {[false, true].map((copy) => (
              <dl key={String(copy)} aria-hidden={copy || undefined}>
                {readings.map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd><AnimatedNumber value={value} /></dd>
                  </div>
                ))}
              </dl>
            ))}
          </div>
        </div>
      </div>
      <ProjectMarks />
    </section>
  );
}

export function HomeRun() {
  const feed = useContext(HomeFeed);
  if (!feed) throw Error("HomeRun needs HomeSimulation");
  return (
    <div className="homeRun">
      <div className="row">
        <h3>European order flow</h3>
        <RailwayBadge feed={feed} toSimulation />
      </div>
      <div className="homePlot">
        {feed.frames.length > 1 ? (
          <Throughput frames={feed.frames} compact live={feed.live} />
        ) : (
          <p>
            {feed.status === "offline"
              ? "The simulation feed is offline."
              : "The simulation follows stock reservations, payments and dispatch across three European warehouses."}
          </p>
        )}
      </div>
    </div>
  );
}
