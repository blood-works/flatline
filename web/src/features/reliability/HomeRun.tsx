import { useRef } from "react";
import { Icon } from "../site/Icon";
import { Throughput } from "./Throughput";
import { useFeed } from "./useFeed";

export function HomeRun() {
  const section = useRef<HTMLDivElement>(null);
  const { live, frames, status, alert } = useFeed(section);
  return (
    <div ref={section} className="homeRun">
      <div className="row">
        <h3>
          {alert ??
            (live
              ? "Live order flow"
              : frames.length
                ? "Last observed order flow"
                : "European order flow")}
        </h3>
        <a href="/reliability" className="wideLink">
          Explore the ERP simulation <Icon name="arrow-right" />
        </a>
      </div>
      {frames.length > 1 ? (
        <Throughput frames={frames} compact live={live} />
      ) : (
        <p>
          {status === "offline"
            ? "The simulation feed is offline."
            : "The simulation follows stock reservations, payments and dispatch across three European warehouses."}
        </p>
      )}
    </div>
  );
}
