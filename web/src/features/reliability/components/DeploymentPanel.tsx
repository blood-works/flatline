import { useDeferredModule } from "../../../global/useDeferredModule";

const loadPanel = () => import("../DeploymentBadge");

export function DeploymentPanel({ active, live, durable }: { active: boolean; live: boolean; durable: boolean }) {
  const { module, failed } = useDeferredModule(active, loadPanel);
  if (module) return <module.DeploymentNumbers live={active && live} durable={durable} />;
  return (
    <section className="size railDeployment">
      <h2>Railway deployment</h2>
      {active && (failed
        ? <a className="line" href="/api/deployment">View the deployment readings as JSON</a>
        : <p role="status">Loading service topology…</p>)}
    </section>
  );
}
