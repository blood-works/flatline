import { Run } from "../../src/features/reliability/Run";

export const prerender = true;
export default function Reliability() {
  return (
    <>
      <link rel="alternate" type="text/markdown" href="/markdown/reliability" />
      <title>European order flow | Flatline</title>
      <meta
        name="description"
        content="Track orders across three warehouses as a live Flatline simulation processes stock reservations, payment replies, service outages and retries."
      />
      <Run />
    </>
  );
}
