import type { PageProps } from "vessel-react";
import { syncGuide } from "../../../../src/catalogue/syncGuide";
import "../catalogue.css";
import "./sync.css";

export const prerender = true;

export function load() {
  return syncGuide();
}

export default function Sync({data}: PageProps<typeof load>) {
  return <article className="size library lib-sync">
    <title>API sync and integration | Flatline</title>
    <meta name="description" content={data.summary} />
    <div className="lib-crumb">
      <a className="lib-back" href="/statecharts/catalogue">← Statechart catalogue</a>
      <nav aria-label="Integration downloads">
        <a className="line" href="/catalogue/v1/sync.md">Markdown</a>
        <a className="line" href="/catalogue/v1/sync.json">JSON</a>
      </nav>
    </div>
    <header>
      <h1>{data.title}</h1>
      <p>{data.summary}</p>
      <nav aria-label="Search the catalogue">
        <a className="line" href="/statecharts/catalogue?industry=API+synchronisation">Integration examples</a>
        <a className="line" href="/statecharts/catalogue?evidence=Pagination">Pagination profiles</a>
      </nav>
    </header>
    {data.groups.map(group=><section key={group.title}>
      <div><h2>{group.title}</h2><p>{group.summary}</p></div>
      <ul>{group.rows.map(row=><li key={row.id}>
        <a href={row.href}>
          <h3>{row.title}</h3><p>{row.summary}</p>
          <small>{row.level + " · " + row.pattern}</small>
          <i className="forward" aria-hidden="true" />
        </a>
      </li>)}</ul>
    </section>)}
    <section>
      <div><h2>Check restart behaviour</h2><p>{data.example.scope}</p></div>
      <div><pre tabIndex={0}><code>{data.example.command}</code></pre>
        <a className="line" href={data.example.href}>Inspect the SQLite test</a>
        <h3>Offline references</h3><pre tabIndex={0}><code>{data.cli}</code></pre>
      </div>
    </section>
  </article>;
}
