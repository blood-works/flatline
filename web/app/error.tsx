import type { ErrorPageProps } from "vessel-react";

export default function PageError({ data }: ErrorPageProps) {
  return (
    <section className="site-error" role="alert">
      <title>Page unavailable · Flatline</title>
      <code>HTTP {data.status}</code>
      <h1>This page is unavailable</h1>
      <p>Try again in a moment. You can also open the <a href="/docs">documentation</a>.</p>
      <a href="/">Return to the homepage</a>
    </section>
  );
}
