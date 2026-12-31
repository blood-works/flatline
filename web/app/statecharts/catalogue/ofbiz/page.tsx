import type { LoadContext, PageProps } from "vessel-react";
import { ofbizPage } from "../../../../src/server/ofbizPage.server";
import "../catalogue.css";
import "./ofbiz.css";

// Only the unfiltered first page is static. Vessel runs the loader for every query string.
export const prerender = true;

export function load({request}: LoadContext) {
  const page = ofbizPage(request);
  const {query, results, total} = page;
  const format = new Intl.NumberFormat("en-GB").format;
  const range = format(query.offset + 1) + "–" + format(query.offset + results.length) + " of " + format(total);
  return {...page, range, tabs: page.tabs.map(tab => ({...tab, count: format(tab.count)}))};
}


export default function Ofbiz({data}: PageProps<typeof load>) {
  const path = "/statecharts/catalogue/ofbiz";
  const {query, total, results, tabs, prev, next} = data;
  return (
    <div className="size library ofbiz">
      <title>Apache OFBiz source index | Flatline</title>
      <meta name="description" content="Search Apache OFBiz status IDs, transitions and event-condition-action declarations with links to the original XML." />
      <nav className="lib-crumb" aria-label="Catalogue navigation">
        <a href="/statecharts/catalogue" className="lib-back">← Statechart catalogue</a>
        <span>OFBiz {data.version}</span>
      </nav>
      <header className="lib-head">
        <div>
          <h1>Apache OFBiz source index</h1>
          <p>Explore status changes and event-condition-action (ECA) rules from the published XML.</p>
        </div>
        <nav aria-label="OFBiz resources">
          <a className="line" href="/statecharts/catalogue/ofbiz.status-change">Status machine</a>
          <a className="line" href="/statecharts/catalogue/ofbiz.rule-match">Rule eligibility</a>
          <a className="line" href="/statecharts/catalogue/eca.requirement-report">Requirement audit</a>
          <a className="line" href="/catalogue/v1/ofbiz.json">Full index JSON</a>
        </nav>
      </header>
      <nav className="lib-levels" aria-label="OFBiz record types">
        {tabs.map(tab =>
          <a key={tab.key} href={tab.href} aria-current={query.kind === tab.key ? "page" : undefined}>
            {tab.title} <span>{tab.count}</span>
          </a>)}
      </nav>
      <form role="search" action={path} method="get">
        <input type="hidden" name="kind" value={query.kind} />
        <label className="lib-input">
          <span aria-hidden="true" className="lib-glass" />
          <input name="q" type="search" maxLength={256} defaultValue={query.q}
            aria-label="Search OFBiz records" placeholder="Search OFBiz records" />
        </label>
        <select name="scope" defaultValue={query.scope} aria-label="Filter by source">
          <option value="">All sources</option>
          {data.scopes.map(({key, label}) => <option key={key} value={key}>{label}</option>)}
        </select>
        <button className="action" type="submit">Search</button>
      </form>
      <div className="lib-info">
        {query.q || query.scope || query.kind !== "all" || query.offset
          ? <a className="line" href={path}>Clear search and filters</a>
          : <div className="lib-try">Try {data.suggestions.map(({term,href}) =>
            <a href={href} key={term}>{term}</a>)}</div>}
        <span>Declarations alone cannot establish deployment or execution.</span>
      </div>
      <div className="lib-count">
        <h2>{data.title}</h2>
        {total > 0 && <span>{data.range}</span>}
      </div>
      {total ? <>
        <ul className="lib-list">
          {results.map((row, i) =>
            <li key={query.offset + i}>
              <span className="ofbiz-kind">{row.label}</span>
              <div>
                <h3>{row.title}</h3>
                <p>{row.detail}</p>
                {row.steps && <details>
                  <summary>XML declaration · {row.steps.length} {row.steps.length === 1 ? "step" : "steps"}</summary>
                  {row.attributes && <code>{row.attributes}</code>}
                  {row.steps.map((step, j) => <code key={j}>{step}</code>)}
                </details>}
              </div>
              <div className="ofbiz-source">
                {row.sources.map(source => <div key={source.url}>
                  {source.plugin && <span>Optional plugin · </span>}
                  <a href={source.url} className="line">{source.name}</a>
                </div>)}
                {row.example && <strong>Example</strong>}
                {row.disabled && <strong>Disabled component</strong>}
              </div>
            </li>)}
        </ul>
        <nav className="lib-pages" aria-label="OFBiz pages">
          {prev && <a className="line" rel="prev" href={prev}>Previous</a>}
          {next && <a className="line" rel="next" href={next}>Next</a>}
        </nav>
      </> : <p className="lib-empty">No records match these filters. <a className="line" href={path}>Browse all records</a></p>}
      <p className="lib-info">Adapted from Apache OFBiz, Apache Software Foundation. Apache License 2.0.</p>
    </div>
  );
}
