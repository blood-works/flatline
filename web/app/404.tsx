import type { ErrorPageProps } from "vessel-react";

export default function NotFound({ data }: ErrorPageProps) {
  return (
    <section className="site-error">
      <title>Page not found · Flatline</title>
      <code>HTTP {data.status}</code>
      <h1>Page not found</h1>
      <p>Check the address or find the guide in the <a href="/docs">documentation</a>.</p>
      <a href="/">Return to the homepage</a>
    </section>
  );
}
