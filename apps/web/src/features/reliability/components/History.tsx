import { memo, useRef } from "react";
import { AnimatedNumber } from "../../../components/AnimatedNumber";
import { useNearbyModule } from "../../../global/useDeferredModule";
import { utc } from "../metrics";
import { Figure } from "./Figure";
import type { Feed } from "../state/useFeed";
import "../styles/history.css";

const loadChart = () => import("./Throughput");
const loadAudit = () => import("./AuditHistory");

// Keep the fragment and a working evidence link available before the
// release table is loaded. Only the table subscribes to the auditor.
export const IndependentAudit = memo(function IndependentAudit({ durable }: { durable: boolean }) {
  const section = useRef<HTMLDivElement>(null);
  const { module: audit, failed } = useNearbyModule(section, loadAudit, "800px");
  return (
    <div ref={section} id="history">
      {audit ? <audit.AuditHistory durable={durable} /> : (
        <section className="size auditHistory" aria-busy={!failed}>
          <h2>Independent audit</h2>
          <p className="auditIntro">
            {failed ? "The release table couldn’t load. " : ""}
            <a className="line" href="/api/history">Read the auditor’s records as JSON</a>
          </p>
        </section>
      )}
    </div>
  );
});

export function History({ feed }: { feed: Feed }) {
  const { frames, frame: f, live, accounted } = feed;
  const section = useRef<HTMLElement>(null);
  const { module: chart, failed } = useNearbyModule(section, loadChart);
  return (
    <section ref={section} className="runHistory" id="throughput">
      <div className="size">
        <h2>Throughput and recovery</h2>
        {chart && f ? (
          <chart.Throughput frames={frames} live={live} />
        ) : (
          <p className="runFallback">
            {failed ? <a className="line" href="/api/reliability">Read the order samples as JSON</a>
              : "The chart compares orders received, completed and recovered over the last minute."}
          </p>
        )}
        <div className="row runRecord" id="order-totals">
          <h3>
            {!f
              ? "Order counts"
              : !accounted
                ? "Order counts disagree"
                : f.audit_failures || feed.unbalanced
                  ? "Check the audit history"
                  : live
                    ? (feed.alert ?? "Order totals balance")
                    : "Last known order counts"}
          </h3>
          {f && (
            <p>
              {f.durable ? "All releases since " : "Since "}
              {new Date(f.started_ms).toISOString().slice(0, 10)} · {utc(f.started_ms)} UTC
            </p>
          )}
        </div>
        <dl className="runCounts">
          <Figure label="Received" value={f?.received} />
          <Figure label="Completed" value={f?.completed} />
          <Figure label="In progress" value={f?.open} />
          <Figure label="Open over 30s" value={f?.overdue} alert={!!f?.overdue} />
          <Figure label="Unaccounted orders" value={f?.missing} alert={!!f?.missing} />
          <Figure label={f?.durable ? "Excess orders" : "Duplicates"} value={f?.duplicates} alert={!!f?.duplicates} />
        </dl>
        <p className="runNote">
          {f && (
            <b className={f.audit_failures ? "exception" : undefined}>
              <AnimatedNumber value={f.audit_failures} /> failed ERP {f.audit_failures === 1 ? "check" : "checks"}{f.durable && " since restart"}.{" "}
            </b>
          )}
          {f?.durable
            ? "Every order received should be either completed or open. The ERP flags any shortfall or excess and checks stock and sales channel totals. "
            : "The simulator checks order totals and warehouse stock. "}
          Red bars show orders completed after recovery. Stripes mark simulated outages or missing
          service readings.
        </p>
      </div>
    </section>
  );
}
