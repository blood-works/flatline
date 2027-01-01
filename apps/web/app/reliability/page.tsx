import { PortalApp } from "../../src/components/PortalApp";
import { Run } from "../../src/features/reliability/Run";

export const prerender = true;
export default function Reliability() {
  return (
    <>
      <PortalApp />
      <link rel="alternate" type="text/markdown" href="/markdown/reliability" />
      <title>Live simulations | Flatline</title>
      <meta
        name="description"
        content="Watch Flatline’s continuous soak test. Follow simulated orders through service outages and recovery, inspect the Railway topology and check stock and order totals."
      />
      <Run />
    </>
  );
}
