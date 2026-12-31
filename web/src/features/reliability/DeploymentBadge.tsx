import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { stackState } from "../flows/plates";
import { Icon } from "../site/Icon";
import { MotionState } from "../site/useAnimation";
import { AnimatedNumber, AnimatedReading } from "./AnimatedNumber";
import type { DeploymentInfo } from "./deployment";
import { duration, utc } from "./metrics";
import "./deployment.css";

const Observed = createContext<DeploymentInfo | null>(null);
export function DeploymentProvider({ children }: { children: ReactNode }) {
  const [info, update] = useState<DeploymentInfo | null>(null);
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
        update(data);
        if (!data) return; // Local and private environments have no public Railway canvas.
      } catch {
        if (abort.signal.aborted) return;
        update(null);
      } finally {
        pending = false;
      }
      timer = window.setTimeout(poll, 15000);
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

export function Deployment({ live }: { live: boolean }) {
  const data = useContext(Observed);
  if (!data) return null;
  return (
    <div className="railLinks">
      <a
        className="railBadge"
        href={project(data)}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Deployed on Railway. Open the public Railway canvas"
      >
        Deployed on Railway <Icon name="arrow-up-right" />
      </a>
      <a href="#deployment">
        {live ? "Deployment and uptime" : "Deployment details"}
        <span aria-hidden="true"> ↓</span>
      </a>
    </div>
  );
}

function ServicePlate({ portal }: { portal: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const pen = canvas.current?.getContext("2d");
    if (!pen) return;
    pen.clearRect(0, 0, 360, 300);
    pen.setTransform(3, 0, 0, 3, 180, 174);
    stackState(pen, 0, 0, portal ? "shop" : "layers", 0.5, true, true);
  }, [portal]);
  return <canvas aria-hidden="true" ref={canvas} width={360} height={300} />;
}

export function DeploymentNumbers({ sample }: { sample?: number }) {
  const data = useContext(Observed);
  const { paused } = useContext(MotionState);
  if (!data) return null;
  const { portal, relay, checks } = data;
  // Advance only with measured order samples, never with the visitor's clock.
  const elapsed = Math.min(15000, Math.max(0, (sample ?? data.at) - data.at));
  return (
    <section id="deployment" className="size railDeployment">
      <div className="row">
        <h2>Railway deployment</h2>
        <a href={project(data)} target="_blank" rel="noopener noreferrer" className="wideLink">
          Open the public canvas <Icon name="arrow-up-right" />
        </a>
      </div>
      <div
        className="railMap"
        data-moving={!!sample && !paused}
        aria-label="Deployment architecture"
        role="group"
      >
        <div>
          <ServicePlate portal />
          <strong>VesselJS portal</strong>
        </div>
        <div className="railWire">
          <span>Private network</span>
          <i aria-hidden="true" />
        </div>
        <div>
          <ServicePlate portal={false} />
          <strong>Flatline ERP</strong>
        </div>
      </div>
      <div className="railServices">
        {[portal, relay].map((s, i) => (
          <div key={s.id}>
            <h3>{i === 0 ? "Public web service" : "Private simulator"}</h3>
            <dl>
              <div>
                <dt>Deployment ID</dt>
                <dd>
                  <code>{s.id}</code>
                </dd>
              </div>
              <div>
                <dt>Region</dt>
                <dd>
                  <code>{s.region}</code>
                </dd>
              </div>
              <div>
                <dt>Process uptime</dt>
                <dd>
                  <AnimatedReading value={duration(s.uptime * 1000 + elapsed)} />
                </dd>
              </div>
              {s.memoryMiB !== null && (
                <div>
                  <dt>Container memory</dt>
                  <dd>
                    <AnimatedNumber value={s.memoryMiB} /> MiB
                  </dd>
                </div>
              )}
            </dl>
          </div>
        ))}
      </div>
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
              At {utc(checks.at)} UTC the public feed {checks.ok ? "responded" : "failed its check"} after{" "}
              <AnimatedNumber value={checks.latencyMs} /> ms. The ERP checks the public endpoint every 30
              seconds. {checks.skipped > 0 && <>{checks.skipped} checks were missed. </>}Checks began on{" "}
              {new Date(checks.since).toISOString().slice(0, 10)} at {utc(checks.since)} UTC. Restarting
              the ERP resets this record.
            </p>
          ) : (
            <p>Waiting for the next check of the public feed.</p>
          )}
          <p className="small">
            Uptime covers the current processes. These checks can only run while the ERP is online.{" "}
            <a href="/api/deployment" className="line">
              View live readings
            </a>
          </p>
        </div>
      </div>
    </section>
  );
}
