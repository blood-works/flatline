import type { ErrorPageProps } from "vessel-react";

export default function PageError({ data }: ErrorPageProps) {
  return (
    <section className="size site-error" role="alert">
      <title>Page unavailable · Flatline</title>
      <h1>This page is unavailable</h1>
      <p>Try loading this page again in a moment.</p>
      <div className="links">
        <a className="action" href="/docs">Developer guides <span className="forward" aria-hidden="true" /></a>
        <a className="line" href="/">Home</a>
      </div>
      <code>HTTP {data.status}</code>
    </section>
  );
}
