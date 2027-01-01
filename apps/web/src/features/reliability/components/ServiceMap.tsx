import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import { stackState, type SymbolName } from "../../../components/canvas/plates.ts";
import { AnimatedNumber, AnimatedReading, FittedCount } from "../../../components/AnimatedNumber";
import type { DeploymentInfo, LiveService, ServiceNode } from "../deployment";
import { duration, utc } from "../metrics";
import "../styles/servicePreview.css";

const warehouse =
  "Reserves stock for incoming orders, forwards reservations to Payments and records shipments.";
const services = [
  [
    "web-store",
    "Web store",
    "shop",
    80,
    60,
    60,
    45,
    "Supplies online shop orders to the ERP in batches.",
  ],
  [
    "marketplace",
    "Marketplace",
    "market",
    80,
    210,
    180,
    45,
    "Supplies batches of orders from the simulated marketplace.",
  ],
  ["trade", "Trade", "parts", 80, 360, 300, 45, "Supplies purchase orders from trade accounts."],
  [
    "flatline-erp",
    "Flatline ERP",
    "layers",
    275,
    210,
    180,
    180,
    "Runs the order state machines in Blood. It collects orders, requests stock and records dispatch confirmations.",
  ],
  ["manchester", "Manchester", "warehouse", 470, 60, 60, 315, warehouse],
  ["rotterdam", "Rotterdam", "warehouse", 470, 210, 180, 315, warehouse],
  ["leipzig", "Leipzig", "warehouse", 470, 360, 300, 315, warehouse],
  [
    "payments",
    "Payments",
    "card",
    685,
    210,
    95,
    465,
    "Requests payment authorisation from the bank and forwards released orders to Dispatch.",
  ],
  [
    "bank-api",
    "Bank API",
    "bank",
    685,
    60,
    265,
    465,
    "Records simulated payment authorisations and returns a receipt.",
  ],
  [
    "dispatch",
    "Dispatch",
    "truck",
    895,
    210,
    95,
    600,
    "Books deliveries with the carrier and sends dispatch confirmations back to the ERP.",
  ],
  [
    "carrier-api",
    "Carrier API",
    "parcel",
    895,
    60,
    265,
    600,
    "Simulates a delivery partner processing shipping label requests.",
  ],
] as const;
type Name = (typeof services)[number][0];

// Each link has a desktop and a portrait path. Direction follows order data,
// including channel submissions and the dispatch receipt.
const routes: [Name, Name, string, string][] = [
  [
    "web-store",
    "flatline-erp",
    "M80 60 H141 Q168 60 168 87 V164 Q168 201 207 201 H275",
    "M60 45 V132 Q60 140 68 140 H154 Q170 140 170 156 V180",
  ],
  ["marketplace", "flatline-erp", "M80 210 H275", "M180 45 V180"],
  [
    "trade",
    "flatline-erp",
    "M80 360 H141 Q168 360 168 333 V256 Q168 219 207 219 H275",
    "M300 45 V132 Q300 140 292 140 H206 Q190 140 190 156 V180",
  ],
  [
    "flatline-erp",
    "manchester",
    "M275 201 H332 Q375 201 375 159 V89 Q375 60 404 60 H470",
    "M170 180 V260 Q170 270 160 270 H70 Q60 270 60 280 V315",
  ],
  ["flatline-erp", "rotterdam", "M275 210 H470", "M180 180 V315"],
  [
    "flatline-erp",
    "leipzig",
    "M275 219 H332 Q375 219 375 261 V331 Q375 360 404 360 H470",
    "M190 180 V260 Q190 270 200 270 H290 Q300 270 300 280 V315",
  ],
  [
    "manchester",
    "payments",
    "M470 60 H552 Q585 60 585 93 V168 Q585 201 618 201 H685",
    "M60 315 V395 Q60 405 70 405 H75 Q85 405 85 415 V465",
  ],
  ["rotterdam", "payments", "M470 210 H685", "M180 315 V393 Q180 405 168 405 H108 Q95 405 95 418 V465"],
  [
    "leipzig",
    "payments",
    "M470 360 H552 Q585 360 585 327 V252 Q585 219 618 219 H685",
    "M300 315 V399 Q300 414 285 414 H118 Q105 414 105 427 V465",
  ],
  [
    "flatline-erp",
    "payments",
    "M275 210 V162 Q275 140 297 140 H663 Q685 140 685 162 V210",
    "M180 180 H336 Q350 180 350 194 V416 Q350 430 336 430 H127 Q114 430 114 443 V465",
  ],
  ["payments", "bank-api", "M685 210 V60", "M95 465 H265"],
  ["payments", "dispatch", "M685 210 H895", "M95 465 V600"],
  ["dispatch", "carrier-api", "M895 210 V60", "M95 600 H265"],
  [
    "dispatch",
    "flatline-erp",
    "M895 210 V397 Q895 438 854 438 H316 Q275 438 275 397 V210",
    "M95 600 H30 Q10 600 10 580 V200 Q10 180 30 180 H180",
  ],
];

function mapReadings(nodes: ServiceNode[], previous?: DeploymentInfo) {
  const byName = new Map(nodes.map((node) => [node.name, node]));
  const traffic = new Set(
    nodes
      .filter((node) => {
        const prior = previous?.nodes?.find((s) => s.name === node.name && s.id === node.id);
        if (!prior) return false;
        if (node.transitions !== undefined || prior.transitions !== undefined)
          return (
            node.transitions !== undefined &&
            prior.transitions !== undefined &&
            node.transitions > prior.transitions
          );
        return node.requests > prior.requests;
      })
      .map((s) => s.name),
  );
  return { byName, traffic };
}

function position(x: number, y: number, u: number, v: number) {
  return {
    "--x": x / 10 + "%",
    "--y": y / 4.6 + "%",
    "--u": u / 3.6 + "%",
    "--v": v / 6.8 + "%",
  } as CSSProperties;
}

function Connections({
  readings: { byName, traffic },
  name,
  phone = false,
}: {
  readings: ReturnType<typeof mapReadings>;
  name: Name;
  phone?: boolean;
}) {
  return (
    <svg
      aria-hidden="true"
      className={phone ? "railPhone" : "railWide"}
      viewBox={phone ? "0 0 360 680" : "0 0 1000 460"}
      preserveAspectRatio="none"
    >
      {routes.map(([from, to, wide, narrow]) => {
        const missing = !byName.has(from) || !byName.has(to);
        const d = phone ? narrow : wide;
        return (
          <g key={from + to} data-missing={missing} data-selected={from === name || to === name}>
            <path d={d} vectorEffect="non-scaling-stroke" />
            {!missing && traffic.has(from) && traffic.has(to) && (
              <path d={d} vectorEffect="non-scaling-stroke" className="railFlow" />
            )}
          </g>
        );
      })}
    </svg>
  );
}

export function ServicePreview({
  nodes,
  previous,
  moving,
}: {
  nodes: ServiceNode[];
  previous?: DeploymentInfo;
  moving: boolean;
}) {
  const readings = mapReadings(nodes, previous);
  return (
    <div className="servicePreview" aria-hidden="true" data-moving={moving}>
      <Connections readings={readings} name="flatline-erp" />
      {services.map(([key, label, icon, x, y, u, v]) => (
        <div key={key} data-missing={!readings.byName.has(key)} style={position(x, y, u, v)}>
          <ServicePlate icon={icon} selected={key === "flatline-erp"} />
          <span>{label}</span>
        </div>
      ))}
    </div>
  );
}

export const ServicePlate = memo(function ServicePlate({
  icon,
  selected,
}: {
  icon: SymbolName;
  selected: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const pen = canvas.current?.getContext("2d");
    if (!pen) return;
    pen.resetTransform();
    pen.clearRect(0, 0, 360, 300);
    pen.setTransform(3, 0, 0, 3, 180, 170);
    stackState(pen, 0, 0, icon, selected ? 0.8 : 0, selected, true);
  }, [icon, selected]);
  return <canvas aria-hidden="true" ref={canvas} width={360} height={300} />;
});

export function ServiceDetails({
  service,
  durable,
}: {
  service: LiveService | ServiceNode;
  durable?: boolean;
}) {
  const steps = durable ? "Order steps" : "Blood transitions";
  const attempts = durable ? "Delivery attempts" : "HTTP batches";
  return (
    <dl>
      {"requests" in service && (
        <>
          {service.transitions !== undefined && (
            <div className="railTransitions">
              <dt>{steps}</dt>
              <dd>
                <FittedCount label={steps} value={service.transitions} />
              </dd>
            </div>
          )}
          {service.ingress !== undefined && service.egress !== undefined && (
            <>
              <div className="railRecords">
                <dt>Records received</dt>
                <dd>
                  <FittedCount label="Records received" value={service.ingress} />
                </dd>
              </div>
              <div className="railRecords">
                <dt>Records sent</dt>
                <dd>
                  <FittedCount label="Records sent" value={service.egress} />
                </dd>
              </div>
            </>
          )}
          {service.event && (
            <div className="railEvent">
              <dt>Last event</dt>
              <dd>{service.event}</dd>
            </div>
          )}
          <div className="railBatches">
            <dt>{attempts}</dt>
            <dd>
              <FittedCount label={attempts} value={service.requests} />
            </dd>
          </div>
        </>
      )}
      <div>
        <dt>Region</dt>
        <dd>
          <code>{service.region}</code>
        </dd>
      </div>
      <div>
        <dt>Process uptime</dt>
        <dd>
          <AnimatedReading value={duration(service.uptime * 1000)} />
        </dd>
      </div>
      {service.memoryMiB !== null && (
        <div>
          <dt>Container memory</dt>
          <dd>
            <AnimatedNumber value={service.memoryMiB} /> MiB
          </dd>
        </div>
      )}
      <div className="railId">
        <dt>Deployment ID</dt>
        <dd>
          <code>{service.id}</code>
        </dd>
      </div>
    </dl>
  );
}

export function ServiceMap({
  nodes,
  portal,
  at,
  previous,
  durable,
  moving,
  stale,
}: {
  nodes: ServiceNode[];
  portal: LiveService;
  at: number;
  previous?: DeploymentInfo;
  durable: boolean;
  moving: boolean;
  stale: boolean;
}) {
  const [name, select] = useState<Name>("flatline-erp");
  const panel = useRef<HTMLDivElement>(null);
  const scheme = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(scheme.current!);
    return () => observer.disconnect();
  }, []);
  const selected = services.find(([key]) => key === name)!;
  const title = selected[1];
  const role: string = selected[7];
  const readings = mapReadings(nodes, previous);
  const { byName } = readings;
  const active = byName.get(name);
  const native = nodes.filter((node) => node.transitions !== undefined).length;
  const available = services.filter(([key]) => byName.has(key)).length;
  const links = routes.filter(([from, to]) => from === name || to === name);
  const neighbours = services.filter(
    ([key]) => key !== name && links.some(([from, to]) => from === key || to === key),
  );
  return (
    <>
      <div className="railSummary">
        <strong data-fault={stale || available !== services.length}>
          {stale ? (
            "Last readings"
          ) : (
            <>
              <AnimatedNumber value={available} /> of {services.length} services reporting
            </>
          )}
        </strong>
        <span>
          <AnimatedReading value={utc(at)} /> UTC
        </span>
        {native > 0 && (
          <span className="railRuntime">
            <AnimatedNumber value={native} /> reporting {durable ? "order steps" : "Blood transitions"}
          </span>
        )}
        <span>Select a service to inspect its deployment.</span>
      </div>
      <div className="railExplorer">
        <div
          className="railScheme"
          ref={scheme}
          role="group"
          aria-label="ERP services"
          aria-describedby="rail-map-caption"
          data-moving={moving && !stale && visible}
        >
          <Connections readings={readings} name={name} />
          <Connections readings={readings} name={name} phone />
          {services.map(([key, label, icon, x, y, u, v]) => {
            const node = byName.get(key);
            return (
              <button
                key={key}
                type="button"
                className="railNode"
                aria-controls="rail-inspector"
                aria-pressed={name === key}
                data-missing={!node}
                style={position(x, y, u, v)}
                onClick={() => {
                  select(key);
                  if (
                    panel.current &&
                    panel.current.getBoundingClientRect().top >= window.innerHeight - 80
                  )
                    panel.current.scrollIntoView({ block: "nearest" });
                }}
              >
                <ServicePlate icon={icon} selected={name === key} />
                <strong>{label}</strong>
                <small>
                  {!node ? (
                    "Unavailable"
                  ) : node.transitions !== undefined ? (
                    <>
                      <FittedCount key={node.id} value={node.transitions} label={label} passive />{" "}
                      {durable ? "steps" : node.transitions === 1 ? "transition" : "transitions"}
                    </>
                  ) : (
                    <>
                      <FittedCount key={node.id} value={node.requests} label={label} passive />{" "}
                      {node.requests === 1 ? "batch" : "batches"}
                    </>
                  )}
                </small>
              </button>
            );
          })}
        </div>
        <div
          id="rail-inspector"
          ref={panel}
          className="railInspect railServices"
          role="region"
          aria-labelledby="rail-selected"
        >
          <div>
            <h3 id="rail-selected" aria-live="polite">
              {title}
            </h3>
            <p>{role}</p>
            {active ? (
              <ServiceDetails key={active.id} service={active} durable={durable} />
            ) : (
              <p className="exception">
                This service did not report. Its current readings are unavailable.
              </p>
            )}
            <p className="railNeighbours">
              Connected to {neighbours.map(([, label]) => label).join(", ")}.
            </p>
          </div>
        </div>
      </div>
      <p className="railCaption" id="rail-map-caption">
        {durable
          ? "Each step counts the orders affected by a workflow decision. Delivery attempts count orders sent, including retries. Record totals include generated orders and local receipts. "
          : "HTTP batches can carry several orders. "}
        Moving lines connect services that both recorded activity since the previous reading.
      </p>
      <details className="railPortal railServices">
        <summary>
          VesselJS website <span>Separate web service</span>
        </summary>
        <ServiceDetails service={portal} />
      </details>
    </>
  );
}
