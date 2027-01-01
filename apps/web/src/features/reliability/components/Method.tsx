import { FittedCount } from "../../../components/AnimatedNumber";
import { service } from "../metrics";
import { stages } from "../types";
import type { Feed } from "../state/useFeed";

export function Method({ feed }: { feed: Feed }) {
  const f = feed.frame;
  const distributed = f?.durable;
  return (
    <section className="size split method">
      <div>
        <h2>How the simulation runs</h2>
        <p>
          {distributed
            ? "Eleven Blood services exchange order batches over private HTTP. The simulation keeps running when you close this page."
            : "The simulator processes synthetic orders independently of this page. The portal requests a reading every second."}
        </p>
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
        <p>
          During an outage, orders can arrive faster than they finish. After the service
          returns, watch the backlog drain. Completed and open orders should add up to the
          number received. Each warehouse should account for its stock across available,
          reserved and shipped units.
        </p>
        {distributed ? (
          <>
            <p>
              Each batch covers one product and one warehouse. At 50,000 open orders, the ERP stops
              accepting batches. The web store, marketplace and trade desk keep them until there’s room.
            </p>
            <p>
              Each Blood service saves its workflow, receipts and outgoing work together on its own
              SQLite volume. After a restart it reloads that record and checks pending deliveries.
            </p>
            <p>
              Every 20 seconds the simulator pauses a service for 3.5 seconds. It rotates between
              Manchester reservations, bank authorisations and carrier bookings.
            </p>
            <p>
              The ERP counts one step at intake, one at dispatch confirmation and one at shipment.
              Each moving mark represents a group of orders. Stage counts are estimates because
              service readings can lag during outages.
            </p>
          </>
        ) : (
          <p>
            The simulator follows purchases through stock reservation, payment and dispatch.
            Each moving mark represents a group of requests.
          </p>
        )}
        <p className="small">
          {distributed && "The simulation keeps its start time and order totals across releases. Each service’s uptime resets when that process restarts. "}
          Elapsed time includes interruptions. If the feed stops, the clock holds at the last
          sample. A gap in the graph means readings are missing.
        </p>
      </div>
    </section>
  );
}
