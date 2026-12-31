import { memo, useEffect, useRef, useState } from "react";
import { AnimatedNumber, AnimatedReading, FittedCount } from "./AnimatedNumber";
import { auditWarnings, type Audit, type Release, type Totals } from "./history";
import { digits, utc } from "./metrics";
import "./history.css";

const columns = [
  ["received", "Received"],
  ["completed", "Completed"],
  ["recovered", "Recovered"],
  ["transitions", "ERP steps"],
  ["verified", "Verified"],
  ["unverified", "Pre-audit"],
  ["mismatches", "Exceptions"],
] as const;

const date = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
  year: "numeric",
});

function at(ms: number) {
  return date.format(ms) + " · " + utc(ms) + "\u00a0UTC";
}

type Result = { data?: Audit | null; offline: boolean; page: number; now: number };

// The auditor continues to report when the ERP is unreachable. Its freshness,
// history cursor and polling lifecycle are independent of the live chart.
function useHistory(before: number | undefined) {
  const page = before ?? 0;
  const path = before ? "/api/history?before=" + before : "/api/history";
  const [read, set] = useState<Result>({ offline: false, page, now: 0 });
  useEffect(() => {
    const abort = new AbortController();
    let pending = false;
    let timer = 0;
    async function poll() {
      if (document.hidden || pending || abort.signal.aborted) return;
      pending = true;
      try {
        const response = await fetch(path, {
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(4000)]),
          cache: "no-store",
        });
        if (!response.ok) throw Error("History unavailable");
        const data: Audit | null = await response.json();
        if (abort.signal.aborted) return;
        set({ data, offline: false, page, now: Date.now() });
        if (!data) return;
      } catch {
        if (abort.signal.aborted) return;
        set((last) => ({ data: last.page === page ? last.data : undefined, offline: true, page, now: Date.now() }));
      } finally {
        pending = false;
      }
      timer = window.setTimeout(poll, 5000);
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
  }, [page, path]);
  return { ...read, path, changing: read.page !== page };
}

function ReleaseName({ release }: { release: Release }) {
  const r = release;
  if (r.commit === "baseline") return <>Earlier orders<small>Before full audit coverage</small></>;
  return (
    <>
      <a
        className="line"
        href={"https://github.com/blood-works/flatline/commit/" + r.commit}
        aria-label={"View ERP commit " + r.commit}
      >
        <code>{r.commit.slice(0, 8)}</code>
      </a>
      <small>Flatline {r.flatline} · Blood {r.blood}</small>
      <small>From {at(r.first_ms)}</small>
    </>
  );
}

function Values({ totals }: { totals: Totals }) {
  return columns.map(([key, label]) => (
    <td key={key} data-field={key} className={key === "mismatches" && totals[key] ? "exception" : undefined}>
      <span className="auditField" aria-hidden="true">{label}</span>
      <FittedCount label={label} value={totals[key]} />
    </td>
  ));
}

export const AuditHistory = memo(function AuditHistory({ durable }: { durable: boolean }) {
  const [pages, setPages] = useState<number[]>([]);
  const { data, offline, changing, now, path } = useHistory(pages.at(-1));
  const heading = useRef<HTMLHeadingElement>(null);
  if (data === null && !durable) return null;
  const warnings = data ? auditWarnings(data, offline, now) : [];
  function browse(next: number[]) {
    setPages(next);
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start" });
  }
  return (
    <section className="size auditHistory" id="history" aria-labelledby="audit-heading">
      <div className="row">
        <h2 id="audit-heading">Independent audit</h2>
        {data && <p>Last check · {date.format(data.sampled_ms)} · <AnimatedReading value={utc(data.sampled_ms)} instant={offline} /> UTC</p>}
      </div>
      {!data ? (
        <p className="auditIntro" role="status">
          {offline && pages.length ? (
            <>
              Unable to load older releases.{" "}
              <button className="line" onClick={() => setPages([])}>Return to the latest</button>
            </>
          ) : offline || data === null
            ? "Independent evidence is unavailable. The live chart only shows the ERP’s own checks."
            : "Loading the auditor’s records…"}
        </p>
      ) : (
        <>
          <p className="auditIntro">
            A separate service compares each batch of orders with the warehouse records, bank
            authorisation, carrier booking and ERP confirmation.
          </p>
          <p role="status" className="exception">{warnings.join(" ")}</p>
          <dl className="auditFigures">
            <div>
              <dt>Orders verified</dt>
              <dd><FittedCount label="Orders verified" value={data.lifetime.verified} /></dd>
            </div>
            <div>
              <dt>Awaiting evidence</dt>
              <dd><FittedCount label="Awaiting evidence" value={data.pending} /></dd>
            </div>
            <div className={data.lifetime.mismatches ? "exception" : undefined}>
              <dt>Audit exceptions</dt>
              <dd><FittedCount label="Audit exceptions" value={data.lifetime.mismatches} /></dd>
            </div>
            <div>
              <dt>Services reporting</dt>
              <dd><AnimatedNumber value={data.reporting} /> <span className="auditDenominator">/ 11</span></dd>
            </div>
          </dl>
          <p className="auditNote">
            Checks began {at(data.audit_started_ms)}.{" "}
            {data.lifetime.unverified
              ? `${digits(data.lifetime.unverified)} orders completed before all the evidence was available. They count towards lifetime totals and remain unverified.`
              : "Only orders with matching evidence count as verified."}
          </p>
          <div className="row auditReleaseTitle">
            <h3 tabIndex={-1} ref={heading}>Lifetime and release history</h3>
            {!offline && !changing && <a href={path} className="line">View JSON</a>}
          </div>
          <p className="auditNote">
            Each release records the steps it ran. An order can arrive in one release and
            finish in another. The completion and its audit result belong to the finishing release.
          </p>
          <div className="auditTable" aria-busy={changing}>
            <table aria-label="Lifetime and ERP release counts">
              <thead>
                <tr>
                  <th scope="col">ERP release</th>
                  {columns.map(([key, label]) => <th key={key} scope="col">{label}</th>)}
                </tr>
              </thead>
              <tbody>
                <tr className="auditLifetime">
                  <th scope="row">All releases<small>Since {at(data.started_ms)}</small></th>
                  <Values totals={data.lifetime} />
                </tr>
                {data.releases.map((release) => (
                  <tr key={release.commit}>
                    <th scope="row"><ReleaseName release={release} /></th>
                    <Values totals={release} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!data.releases.length && <p>No releases recorded on this page.</p>}
          {(pages.length > 0 || data.more) && (
            <nav aria-label="Release history" className="row auditPages">
              <button
                className="line"
                disabled={changing || pages.length === 0}
                onClick={() => browse(pages.slice(0, -1))}
              >
                Newer releases
              </button>
              <span role="status">{changing ? "Loading…" : "Page " + (pages.length + 1)}</span>
              <button
                className="line"
                disabled={changing || offline || !data.more}
                onClick={() => browse([...pages, data.releases.at(-1)!.first_ms])}
              >
                Older releases
              </button>
            </nav>
          )}
        </>
      )}
    </section>
  );
});
