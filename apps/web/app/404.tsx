import type { ErrorPageProps } from "vessel-react";

export default function NotFound({ data }: ErrorPageProps) {
  return (
    <section className="size site-error">
      <title>Page not found · Flatline</title>
      <h1>Page not found</h1>
      <p>Check the address or search the guides and statechart catalogue.</p>
      <div className="links">
        <a className="action" href="/search">Search Flatline <span className="forward" aria-hidden="true" /></a>
        <a className="line" href="/">Home</a>
      </div>
      <code>HTTP {data.status}</code>
    </section>
  );
}
