import { useMemo, useRef } from "react";
import { Icon } from "../../components/Icon";
import { useAnimation } from "../../global/useAnimation";
import "./paymentReceipt.css";

// The local guide follows the operator-confirmed branch of demo-crash-1.
// The receipt illustrates that record. No payment or provider request is made.
const stages = [
  ["requested", "Charge requested", "charge_payment"],
  ["unknown", "Retry blocked", "UnknownOutcome"],
  ["confirmed", "Charge confirmed", "ActivityReconciled"],
] as const;

export function PaymentReceipt() {
  const ref = useRef<HTMLElement>(null);
  const advance = useMemo(() => {
    let elapsed = 0;
    return (dt: number, reduced: boolean) => {
      const receipt = ref.current;
      if (!receipt) return;
      elapsed = (elapsed + dt) % 10;
      const phase = reduced
        ? "confirmed"
        : elapsed < 2.4
          ? "requested"
          : elapsed < 5.8
            ? "unknown"
            : "confirmed";
      if (receipt.dataset.phase !== phase) receipt.dataset.phase = phase;
    };
  }, []);
  useAnimation(ref, advance, 100);

  return (
    <figure
      className="paymentReceipt"
      ref={ref}
      role="img"
      data-phase="confirmed"
      aria-label="Local demo order demo-crash-1. Flatline blocks a retry after the worker crashes. An operator confirms the original charge. One attempt, zero retries."
    >
      <div className="receiptSlot" />
      <div className="receiptFeed">
        <div className="receiptPaper">
          <div className="receiptHead">
            <span>
              <i className="mark" />
              Flatline
            </span>
            Payment demo
          </div>
          <div className="receiptStatus">
            {stages.map(([phase, title, event]) => (
              <div key={phase} className={phase}>
                <strong>{title}</strong>
                <code>{event}</code>
                {phase === "confirmed" && <Icon name="check" />}
              </div>
            ))}
          </div>
          <dl>
            <div>
              <dt>Order</dt>
              <dd>demo-crash-1</dd>
            </div>
            <div>
              <dt>Charge attempts</dt>
              <dd>1</dd>
            </div>
            <div>
              <dt>Retries</dt>
              <dd>0</dd>
            </div>
          </dl>
          <div className="receiptBars" />
        </div>
      </div>
    </figure>
  );
}
