import { memo, useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { MotionState, useAnimation } from "../site/useAnimation";
import { Icon } from "../site/Icon";
import { AuditHistory } from "./AuditHistory";
import { Throughput } from "./Throughput";
import { useFeed, type Feed } from "./useFeed";
import { digits, drill, duration, location, orderCapacity, service, utc } from "./metrics";
import { sites, stages, type OrderTrace, type Depot, type Frame, type Partner } from "./types";
import { network, phoneMap, queueX } from "./network";
import { queueHistory, queueSeconds } from "./strip";
import { useChartMotion, useSweep } from "./useSweep";
import { AnimatedNumber, AnimatedReading, FittedCount } from "./AnimatedNumber";
import { DeploymentNumbers } from "./DeploymentBadge";
import { DeploymentProvider, RailwayBadge } from "./RailwayBadge";
import "./run.css";

function Figure({ label, value, alert = false }: { label: string; value?: number; alert?: boolean }) {
  return (
    <div className={alert ? "exception" : undefined}>
      <dt>{label}</dt>
      <dd>
        <FittedCount value={value} label={label} />
      </dd>
    </div>
  );
}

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
        Counts update every second. Moving marks show relative traffic.
      </figcaption>
    </figure>
  );
}

function explanation(feed: Feed) {
  const { frame: f, live, status, accounted, fault, unbalanced, recentlyUp, rate } = feed;
  if (!live)
    return f
      ? "Waiting for a fresh reading. Figures show the last sample received."
      : status === "connecting"
        ? "Connecting to the order simulator…"
        : "The live feed is unavailable. The network shows the routes without traffic.";
  if (!f) return "";
  if (!accounted) return "The order counts disagree. Compare received orders with completed and open orders below.";
  if (unbalanced)
    return "Warehouse stock does not balance. Check deliveries against available, reserved and shipped units.";
  if (feed.alert === "Order flow stalled")
    return f.open >= orderCapacity
      ? "Intake paused at the open order limit. The ERP has recorded no completions for at least 10 seconds."
      : "Orders are still open. The ERP has recorded no completions for at least 10 seconds.";
  if (feed.alert === "Intake paused")
    return "The ERP has reached its open order limit. It can accept new orders as existing work finishes.";
  if (f.overdue)
    return (
      <>
        <AnimatedNumber value={f.overdue} /> orders have been open for more than 30 seconds.
      </>
    );
  if (f.audit_failures) return "A previous stock or order check failed. The current sample balances.";
  const scheduled = drill(feed.frames);
  if (scheduled)
    return {
      stock: "We pause Manchester reservations for 3.5 seconds. Rotterdam and Leipzig keep taking orders.",
      payment: "We pause the bank for 3.5 seconds. Payments keeps each request until it can confirm the result.",
      shipping: "We pause the carrier for 3.5 seconds. Dispatch keeps bookings queued until the carrier replies.",
    }[scheduled];
  if (fault && f.durable)
    return {
      stock: "A warehouse is unavailable. The ERP keeps its reservations queued for delivery.",
      shipping: "Dispatch is waiting for carrier receipts. Orders stay open until shipment is confirmed.",
      payment: "Payment processing is interrupted. Dispatch needs a bank receipt before it can proceed.",
    }[fault];
  if (fault)
    return {
      stock:
        "One stock service is offline. Affected orders queue for another check while reserved orders move on.",
      shipping: "One carrier is refusing label requests. Other carriers keep dispatching orders.",
      payment: "One payment service is refusing requests. Other payments and dispatches continue.",
    }[fault];
  if (recentlyUp)
    return (
      <>
        {service[recentlyUp]} service restored. <AnimatedNumber value={rate((s) => s.recovered)} />{" "}
        recovered orders per second.
      </>
    );
  const diverted = rate((s) => s.manchester.rerouted + s.rotterdam.rerouted + s.leipzig.rerouted);
  if (diverted)
    return (
      <>
        Local stock ran short. The ERP moved <AnimatedNumber value={diverted} />
        {diverted === 1 ? " order" : " orders"} to another warehouse in the last second.
      </>
    );
  if (f.durable)
    return "Every 20 seconds we interrupt a warehouse, the bank or the carrier. Watch open orders rise and fall as service resumes.";
  return "The ERP closes an order once the carrier has accepted the booking and the warehouse confirms shipment.";
}

function Topology({ feed }: { feed: Feed }) {
  const { frame: f, rate, live, accounted, unbalanced, fault } = feed;
  const warning = f && (feed.alert || !accounted || unbalanced || f.overdue > 0 || f.audit_failures > 0);
  return (
    <section aria-labelledby="run-heading" className="size">
      <div className="runIntro">
        <div className="runTitle">
          <h1 id="run-heading">European order flow</h1>
          <div className="runOrigin">
            <span role="status">
              <RailwayBadge feed={feed} />
            </span>
            {f && (
              <time dateTime={new Date(f.sampled_ms).toISOString()}>
                {!live && "Last sample "}
                <AnimatedReading value={utc(f.sampled_ms)} instant={!live} /> UTC
              </time>
            )}
          </div>
        </div>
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
      </div>
      <Network feed={feed} />
      <div className="runStory" data-alert={!!(warning || fault)}>
        <p>{explanation(feed)}</p>
        <dl>
          <Figure value={feed.waiting} label={f?.durable ? "Processing (est.)" : "In processing"} />
          <Figure value={feed.queued} label={f?.durable ? "Queued (est.)" : "Queued"} />
          <Figure value={f?.missing} alert={!!f?.missing} label={f?.durable ? "Shortfall" : "Missing"} />
        </dl>
      </div>
    </section>
  );
}

function History({ feed }: { feed: Feed }) {
  const { frames, frame: f, live, accounted } = feed;
  return (
    <section className="runHistory" id="throughput">
      <div className="size">
        <div className="row">
          <h2>Throughput and recovery</h2>
          {f && (
            <p>
              {live ? "Elapsed time" : "At last sample"}{" "}
              <b>
                <AnimatedReading value={duration(f.sampled_ms - f.started_ms)} instant={!live} />
              </b>
            </p>
          )}
        </div>
        {f ? (
          <Throughput frames={frames} live={live} />
        ) : (
          <p className="runFallback">The chart needs two consecutive samples from the simulator.</p>
        )}
        <div className="row runRecord">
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
              Since {new Date(f.started_ms).toISOString().slice(0, 10)} · {utc(f.started_ms)} UTC
            </p>
          )}
        </div>
        <dl className="runCounts">
          <Figure label="Received" value={f?.received} />
          <Figure label="Completed" value={f?.completed} />
          <Figure label="In progress" value={f?.open} />
          <Figure label="Open over 30s" value={f?.overdue} alert={!!f?.overdue} />
          <Figure label={f?.durable ? "Shortfall" : "Missing"} value={f?.missing} alert={!!f?.missing} />
          <Figure label={f?.durable ? "Surplus" : "Duplicates"} value={f?.duplicates} alert={!!f?.duplicates} />
        </dl>
        <p className="runNote">
          {f && (
            <b className={f.audit_failures ? "exception" : undefined}>
              <AnimatedNumber value={f.audit_failures} /> failed checks.{" "}
            </b>
          )}
          {f?.durable
            ? "The ERP compares accepted orders with completed and open ranges. Shortfall and surplus show the difference in totals. Failed checks count from the last ERP restart. "
            : "The simulator checks order totals and warehouse stock. "}
          Red bars show orders completed after recovery. Stripes mark simulated outages or missing
          service readings.
        </p>
      </div>
    </section>
  );
}

const parts: Record<string, string> = {
  "FLT-100": "Filter",
  "BRG-620": "Bearing",
  "BLT-250": "Belt",
  "GSK-081": "Gasket",
  "KIT-120": "Service kit",
  "PMP-430": "Pump",
};

function Stock({ feed }: { feed: Feed }) {
  const { frame: f } = feed;
  const [sku, select] = useState("");
  const inventory = sku ? f?.products?.find((p) => p.sku === sku) : f;
  const imbalance =
    inventory &&
    sites.some((key) => {
      const w = inventory[key];
      return w.inbound !== w.shipped + w.reserved + w.available;
    });
  return (
    <section className="size stockAudit">
      <div className="split">
        <div>
          <h2>Global stock</h2>
          {f?.products && (
            <label className="catalogue">
              <select
                aria-label="Show stock by product"
                value={sku}
                onChange={(event) => select(event.target.value)}
              >
                <option value="">All products</option>
                {f.products.map((row) => (
                  <option value={row.sku} key={row.sku}>
                    {parts[row.sku]} · {row.sku}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <p>
          {f?.durable
            ? "Each warehouse replenishes a product in lots of 10,000 units when the next batch exceeds available stock. Dispatch moves the reserved units into shipped stock."
            : "Each warehouse tracks available stock, reservations and shipments for six products."}
        </p>
      </div>
      <table
        aria-label="Inventory by warehouse and combined stock"
      >
        <thead>
          <tr>
            <th scope="col">Warehouse</th>
            <th scope="col">Allocated orders</th>
            {!f?.durable && <th scope="col">Rerouted in</th>}
            <th scope="col">Units received</th>
            <th scope="col">Available</th>
            <th scope="col">Reserved</th>
            <th scope="col">Shipped</th>
          </tr>
        </thead>
        <tbody>
          {[...sites, "all" as const].map((site) => {
            const warehouse = site === "all" ? "All warehouses" : location[site];
            const cell = (key: keyof Depot, field: string) => (
              <td data-title={field}>
                <FittedCount
                  label={warehouse + ", " + field}
                  key={sku}
                  value={
                    !inventory
                      ? undefined
                      : site === "all"
                        ? sites.reduce((sum, name) => sum + inventory[name][key], 0)
                        : inventory[site][key]
                  }
                />
              </td>
            );

            return (
              <tr key={site}>
                <th scope="row">{warehouse}</th>
                {cell("orders", "Allocated")}
                {!f?.durable && cell("rerouted", "Rerouted in")}
                {cell("inbound", "Units received")}
                {cell("available", "Available")}
                {cell("reserved", "Reserved")}
                {cell("shipped", "Shipped")}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="small">
        {inventory && (
          <strong className={imbalance ? "exception" : ""}>
            {imbalance ? "Stock mismatch. " : "Stock balances. "}
          </strong>
        )}
        Units received include opening stock and replenishments. They must equal available, reserved and
        shipped units at each warehouse.
      </p>
    </section>
  );
}

const Trace = memo(
  function Trace({ trace }: { trace?: OrderTrace }) {
    const [held, setHeld] = useState<OrderTrace | null>(null);
    const selected = held ?? trace;
    if (!selected?.id) return <p>Waiting for a completed order.</p>;
    const t = selected;
    return (
      <div className="runTrace">
        <div className="row">
          <h3>Order #{t.id}</h3>
          <button aria-pressed={!!held} onClick={() => setHeld(held ? null : t)} type="button">
            {held ? "Show latest order" : "Keep this order"}
          </button>
        </div>
        <p>
          {t.channel} · {t.warehouse} · {t.quantity} × {t.sku} · £{(t.cents / 100).toFixed(2)}
        </p>
        <ol tabIndex={0} aria-label="Order events">
          {t.events.map((event, index) => {
            const [time, ...message] = event.split(" · ");
            return (
              <li
                key={t.id + "-" + index}
                className={/lost|unavailable|waiting/i.test(event) ? "exception" : undefined}
              >
                <span>{time}</span>
                {message.join(" · ")}
              </li>
            );
          })}
        </ol>
      </div>
    );
  },
  (previous, next) => previous.trace?.id === next.trace?.id && previous.trace?.channel === next.trace?.channel,
);

function Decisions({ feed }: { feed: Feed }) {
  const { frame: f } = feed;
  return (
    <section className="decisions">
      <div className="size split">
        <div>
          <h2>Retry or reconcile?</h2>
          <p>
            {f?.durable
              ? "If a reply goes missing, the sender checks the receiver’s saved receipt. A match lets work continue. If the receiver has no record of the batch, the sender can deliver it again."
              : "A missing payment reply leaves the outcome uncertain. The sender needs to check the original request before deciding whether to try again."}
          </p>
          <dl className="decisionCounts">
            <Figure label={f?.durable ? "Outages since restart" : "Partner outages"} value={f?.outages} />
            <Figure label={f?.durable ? "Order retries" : "Retry attempts"} value={f?.retries} />
            <Figure label="Receipts reconciled" value={f?.reconciled} />
            <Figure label="Orders recovered" value={f?.recovered} />
          </dl>
          <a href="/statecharts#shop" className="wideLink">
            Follow the order statechart <Icon name="arrow-right" />
          </a>
        </div>
        <Trace trace={f?.trace} key={f?.started_ms} />
      </div>
    </section>
  );
}

export function Run() {
  const feed = useFeed();
  const { frame: f } = feed;
  return (
    <DeploymentProvider>
      <div className="reliability" data-feed={feed.status}>
        <Topology feed={feed} />
        <History feed={feed} />
        <AuditHistory durable={!!f?.durable} />
        <Stock feed={feed} key={f?.started_ms} />
        <Decisions feed={feed} />
        <DeploymentNumbers live={feed.live} durable={!!f?.durable} />
        <Method feed={feed} />
      </div>
    </DeploymentProvider>
  );
}

function Method({ feed }: { feed: Feed }) {
  const f = feed.frame;
  const distributed = f?.durable;
  return (
    <section className="size split method">
      <div>
        <h2>How this runs</h2>
        <ol className="pipeline" aria-label="Service architecture">
          <li>
            Flatline in Blood<span>{distributed ? "Durable workflows" : "Order state machines"}</span>
          </li>
          <li>
            {distributed ? "11 services" : "ERP simulation"}
            <span>{distributed ? "Private HTTP batches" : "One sample per second"}</span>
          </li>
          <li>
            VesselJS website<span>Read-only metrics</span>
          </li>
        </ol>
        <div className="facts">
          <a href="/performance" className="line">
            View benchmarks
          </a>
          {feed.live && (
            <a href="/api/reliability" className="line" download="order-samples.json">
              Download samples
            </a>
          )}
        </div>
        <dl className="partnerTotals" aria-label="Service request and receipt totals">
          {stages.map((key) => (
            <div key={key}>
              <dt>
                {feed.partners[key].measured
                  ? key === "payment"
                    ? "Bank API"
                    : "Carrier API"
                  : service[key]}
              </dt>
              <dd>
                <span>
                  <FittedCount value={feed.partners[key].requests} label={service[key] + " requests"} />{" "}
                  {distributed && key === "stock" ? "accepted" : feed.partners[key].measured ? "received" : "sent"}
                </span>
                <span>
                  <FittedCount value={feed.partners[key].replies} label={service[key] + " replies"} /> {distributed ? "receipts" : "replies"}
                </span>
                <span>
                  <FittedCount value={f?.[key].waiting} label={service[key] + " waiting"} /> {distributed ? "waiting (est.)" : "in ERP"}
                </span>
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <div>
        {distributed ? (
          <>
            <p>
              Three sales channels send simulated orders to the ERP. Each batch covers a range of
              order numbers for one product and warehouse. The ERP admits up to 50,000 open orders.
              New batches wait at the source until there’s room.
            </p>
            <p>
              All 11 services run Blood. Each saves its Flatline workflow, receipts and outgoing work
              together on its own SQLite volume. After a restart it reloads that record and checks
              pending deliveries. Every 20 seconds the simulator pauses one service for 3.5 seconds.
              The test rotates between Manchester reservations, bank authorisations and carrier
              bookings. A feed interruption means the website has lost fresh readings.
            </p>
            <p>
              Each order contributes one ERP step at intake, one on dispatch confirmation and
              one on final shipment. Moving marks group orders travelling together. The split between stages is an estimate from service readings, which can lag
              during outages.
            </p>
            <p>
              The VesselJS website publishes read-only samples without a login. Elapsed time
              includes interruptions since the ERP ledger began. It does not measure availability.
            </p>
          </>
        ) : (
          <p>
            The simulator follows purchases through stock reservation, payment and dispatch.
            Moving marks represent groups of requests. The website reads the latest samples
            without controlling the run.
          </p>
        )}
      </div>
    </section>
  );
}
