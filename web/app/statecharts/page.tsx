import { FlowSections } from "../../src/features/flows/FlowSections";
export const prerender = true;
export default function StatechartsPage() {
  return (
    <div className="statecharts">
      <link rel="alternate" type="text/markdown" href="/markdown/statecharts" />
      <title>Statecharts | Flatline</title>
      <meta
        name="description"
        content="See how workflows recover from outages, wait for stock, preserve human decisions and avoid duplicate payments and shipments."
      />
      <FlowSections />
    </div>
  );
}
