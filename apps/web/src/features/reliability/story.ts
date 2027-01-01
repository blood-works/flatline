import { drill, orderCapacity } from "./metrics.ts";
import type { Feed } from "./state/useFeed";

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
    return { lead: "", value: f.overdue, tail: "orders have been open for more than 30 seconds." };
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
  if (recentlyUp) {
    const lead = {
      stock: "Stock checks have resumed.",
      payment: "The bank is responding again.",
      shipping: "The carrier is responding again.",
    }[recentlyUp];
    const recovered = rate((s) => s.recovered);
    if (!recovered) return lead;
    return {
      lead,
      breakBeforeCount: true,
      value: recovered,
      tail: recovered === 1 ? "order recovered in the last second." : "orders recovered in the last second.",
    };
  }
  const diverted = rate((s) => s.manchester.rerouted + s.rotterdam.rerouted + s.leipzig.rerouted);
  if (diverted)
    return {
      lead: "Local stock ran short. The ERP moved",
      value: diverted,
      tail: `${diverted === 1 ? "order" : "orders"} to another warehouse in the last second.`,
    };
  if (f.durable && f.recovered)
    return {
      lead: "Flatline has recovered",
      value: f.recovered,
      tail: f.recovered === 1 ? "order since this run began." : "orders since this run began.",
    };
  if (f.durable)
    return "Orders stay open until the warehouse confirms dispatch. Flatline checks the confirmation against the original order.";
  return "The ERP closes an order once the carrier has accepted the booking and the warehouse confirms shipment.";
}

// Only a change of story should restart the reveal. Counts and agreement
// ("order" / "orders") change in place as each new sample arrives.
export function storyCaption(feed: Feed) {
  const message = explanation(feed);
  if (typeof message === "string") return { key: message, lead: message };
  return { key: message.lead || "overdue", ...message };
}
