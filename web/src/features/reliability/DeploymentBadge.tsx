import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ServiceDetails, ServiceMap, ServicePlate } from "./ServiceMap";
import { Icon } from "../site/Icon";
import { MotionState } from "../site/useAnimation";
import { AnimatedNumber } from "./AnimatedNumber";
import type { DeploymentInfo } from "./deployment";
import { utc } from "./metrics";
import "./deployment.css";

type Observation = { data?: DeploymentInfo; previous?: DeploymentInfo; stale: boolean };
const interval = 5000;
const Observed = createContext<Observation>({ stale: false });
export function DeploymentProvider({ children }: { children: ReactNode }) {
  const [info, update] = useState<Observation>({ stale: false });
  useEffect(() => {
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
  }, []);
  return <Observed.Provider value={info}>{children}</Observed.Provider>;
}

function project(data: DeploymentInfo) {
  return (
    "https://railway.com/project/" + data.portal.project + "?environmentId=" + data.portal.environment
  );
}

export function Deployment({ notice }: { notice?: string }) {
  const { data, stale } = useContext(Observed);
  if (!data && !stale) return <>{notice ?? "Live ERP simulation"}</>;
  const label = notice ?? (stale ? "Railway data stale" : "Live on Railway");
  return (
    <a
      className="railBadge"
      href="#deployment"
      data-live={!notice && !stale}
      aria-label={`${label}. Inspect the Railway deployment and service uptime`}
    >
      {label}
      <Icon name="arrow-right" />
    </a>
  );
}

export function DeploymentNumbers({ live, durable }: { live: boolean; durable: boolean }) {
  const { data, previous, stale } = useContext(Observed);
  const { paused } = useContext(MotionState);
  const section = useRef<HTMLElement>(null);
  const ready = !!data || stale;
  // A direct visit can resolve the URL fragment before the first reading arrives.
  useEffect(() => {
    if (ready && window.location.hash === "#deployment") section.current?.scrollIntoView();
  }, [ready]);
  if (!ready) return null;
  if (!data)
    return (
      <section id="deployment" ref={section} className="size railDeployment">
        <h2>Railway deployment</h2>
        <p>Deployment readings are unavailable. We’ll check again in five seconds.</p>
      </section>
    );
  const { portal, relay, checks } = data;
  return (
    <section
      ref={section}
      id="deployment"
      className="size railDeployment"
      aria-labelledby="rail-heading"
    >
      <div className="row">
        <h2 id="rail-heading">Railway deployment</h2>
        <div className="railSources">
          <a href="/api/deployment" className="line">
            Live JSON
          </a>
          <a href={project(data)} target="_blank" rel="noopener noreferrer" className="wideLink">
            Railway dashboard <small>(sign-in may be required)</small> <Icon name="arrow-up-right" />
          </a>
        </div>
      </div>
      {stale && (
        <p className="exception" role="status">
          The deployment feed is unavailable. Showing the last readings from {utc(data.at)} UTC.
        </p>
      )}
      {data.nodes ? (
        <ServiceMap
          nodes={data.nodes}
          at={data.at}
          previous={previous}
          portal={portal}
          durable={durable}
          moving={live && !paused}
          stale={stale}
        />
      ) : (
        <>
          <div
            className="railMap"
            data-moving={live && !paused && !stale}
            aria-label="Deployment architecture"
            role="group"
          >
            <div>
              <ServicePlate icon="shop" selected />
              <strong>VesselJS portal</strong>
            </div>
            <div className="railWire">
              <span>Private network</span>
              <i aria-hidden="true" />
            </div>
            <div>
              <ServicePlate icon="layers" selected />
              <strong>Flatline ERP</strong>
            </div>
          </div>
          <div className="railServices">
            {[portal, relay].map((s, i) => (
              <div key={s.id}>
                <h3>{i === 0 ? "Public web service" : "Private simulator"}</h3>
                <ServiceDetails service={s} />
              </div>
            ))}
          </div>
        </>
      )}
      <div className="railReadings">
        <div>
          <h3>Public feed checks</h3>
          {checks && (
            <p className="railResult">
              <AnimatedNumber value={checks.successes} /> of{" "}
              <AnimatedNumber value={checks.successes + checks.failures} /> passed
            </p>
          )}
        </div>
        <div>
          {checks ? (
            <p>
              At {utc(checks.at)} UTC the public feed {checks.ok ? "responded" : "failed its check"}{" "}
              after <AnimatedNumber value={checks.latencyMs} /> ms. The ERP checks the public endpoint
              every 30 seconds. {checks.skipped > 0 && <>{checks.skipped} checks were missed. </>}Checks
              began on {new Date(checks.since).toISOString().slice(0, 10)} at {utc(checks.since)} UTC.
              Restarting the ERP resets this record.
            </p>
          ) : (
            <p>No independent availability measurements are available for this feed.</p>
          )}
          <p className="small">
            Process uptime measures time since the service last started.
            {checks && " The ERP can only run checks while it is online."}
          </p>
        </div>
      </div>
    </section>
  );
}
