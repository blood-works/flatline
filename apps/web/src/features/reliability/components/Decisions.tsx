import { memo, useState } from "react";
import { Icon } from "../../../components/Icon";
import type { OrderTrace } from "../types";
import { Figure } from "./Figure";
import type { Feed } from "../state/useFeed";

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

export function Decisions({ feed }: { feed: Feed }) {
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
