import { Decisions } from "./components/Decisions";
import { History, IndependentAudit } from "./components/History";
import { Method } from "./components/Method";
import { Stock } from "./components/Stock";
import { Topology } from "./components/Topology";
import { DeploymentPanel } from "./components/DeploymentPanel";
import { SimulationViews, SoakIntro } from "./components/Soak";
import { DeploymentProvider } from "./state/deployment";
import { useFeed } from "./state/useFeed";
import "./styles/run.css";

export function Run() {
  const feed = useFeed();
  const { frame: f } = feed;
  const showReadings = !!f || feed.status !== "offline";
  return (
    <DeploymentProvider>
      <div className="reliability" data-feed={feed.status}>
        <SoakIntro feed={feed} />
        <SimulationViews feed={feed} views={[
          {
            id: "orders", label: "European order flow", compact: "Order flow",
            content: <>
              <Topology feed={feed} />
              {showReadings && <History feed={feed} />}
              <IndependentAudit durable={!!f?.durable} />
              {showReadings && <Stock feed={feed} key={f?.started_ms} />}
              {showReadings && <Decisions feed={feed} />}
            </>,
          },
          {
            id: "deployment", label: "Service topology", compact: "Topology",
            content: (active) => <DeploymentPanel active={active} live={feed.live} durable={!!f?.durable} />,
          },
          { id: "method", label: "Test method", compact: "Method", content: <Method feed={feed} /> },
        ]} />
      </div>
    </DeploymentProvider>
  );
}
