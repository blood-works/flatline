import type { LoadContext, PageProps } from "vessel-react";
import { cataloguePage } from "../../../src/server/catalogue.server";
import "./catalogue.css";

export const prerender = true;

const references: Record<string,string> = {
  Specification: "Specification examples",
  Pagination: "Pagination profiles",
  Waiter: "Polling machines",
  "API contract": "API contracts on a shared reducer",
  Design: "Illustrative designs",
  Simulation: "Simulated workflows",
  "Blood machine": "Blood machines",
};

export function load({request}: LoadContext) {
  const page = cataloguePage(request);
  const {query, results, total} = page;
  const format = new Intl.NumberFormat("en-GB").format;
  const range = format(query.offset + 1) + "–" + format(query.offset + results.length) + " of " + format(total);
  // A page of the same kind needs one label, not a column of identical cells.
  const first = results[0];
  const sameKind = results.length > 1 && results.every(row =>
    row.level === first.level && row.evidence === first.evidence);
  const group = sameKind && (first.evidence === "Composition"
    ? first.level + " compositions" : references[first.evidence]);
  const term = query.q.trim().toLowerCase();
  const treasury = !page.databases && query.level === "System" && term === "treasury";
  const ledger = !page.databases && /^tiger\s*beetle( patterns)?$/.test(term);
  const banking = !page.databases && !ledger && !treasury && (query.industry === "Banking" || term === "banking patterns");
  return {...page, range, group, treasury, ledger, banking};
}

export default function Catalogue({data}: PageProps<typeof load>) {
  const {query, filters, results, total, prev, next} = data;
  const active = query.q || query.industry || query.pattern || query.evidence || query.level || query.offset;
  const {group, databases, treasury, ledger, banking} = data;
  const heading = databases ? "Database operations" : banking ? "Banking patterns" : ledger ? "TigerBeetle banking patterns" : treasury ? "FX, banking and ERP" : "Statechart catalogue";
  const databaseSystems = databases && query.level === "System";
  return (
    <div className="size library">
      <title>{heading + " | Flatline"}</title>
      <meta name="description" content="Search Flatline workflow designs, failure scenarios and Blood implementations by industry or coordination pattern." />
      <header className="lib-head">
        <div>
          <h1>{heading}</h1>
          <p>{databases
            ? `Explore ${databases.systems} systems across ${databases.engines} engines. Trace each decision to its source and Blood test.`
            : banking ? "Follow a $100 wire through settlement, double-entry accounting and statement reconciliation."
            : ledger ? "Trace a card hold, a journal posting or an FX trade. Check how to correct a bank fee after settlement."
            : treasury ? "Trace a payment from quote to bank statement and ledger. Follow a return or correction through the Blood tests."
            : "Find a failure case, trace its recovery and run the matching Blood test."}</p>
        </div>
        <nav aria-label="Catalogue resources">
          {banking ? <a href="/docs/catalogue#interbank" className="line">Wire walkthrough</a> :
            ledger ? <a href="/docs/catalogue#ledger" className="line">Recovery walkthrough</a> :
            treasury ? <a href="/docs/catalogue#payment-runs" className="line">Batch walkthrough</a> :
            <a href="/docs/catalogue" className="line">Parcel walkthrough</a>}
          {banking || ledger ? <a href="/statecharts/catalogue/banking.interbank-close" className="line">Interbank close</a> :
            treasury ? <a href="/statecharts/catalogue?industry=Banking&level=System" className="line">Banking systems</a> :
            <a href="/statecharts/catalogue/sync" className="line">API integration</a>}
          {treasury || banking ? <a href="/statecharts/catalogue?q=TigerBeetle&level=System" className="line">TigerBeetle</a> :
            ledger ? <a href="/statecharts/catalogue?industry=Banking&level=System" className="line">Banking systems</a> :
            <a href="/statecharts/catalogue/ofbiz" className="line">OFBiz index</a>}
          {databases || ledger || banking ? <a href="/statecharts/catalogue" className="line">Full catalogue</a> :
            <a href={"/statecharts/catalogue?industry=Database%20operations&level=System"} className="line">Database operations</a>}
          {treasury ? <a href="/statecharts/catalogue" className="line">Full catalogue</a> :
            <a href={"/statecharts/catalogue?q=treasury&level=System"} className="line">FX, banking and accounting</a>}
          <a href="#agents" className="line">CLI and API</a>
        </nav>
      </header>
      <nav className="lib-levels" aria-label="Browse by level">
        {data.typeLinks.map(({title, href, count, current}) =>
          <a href={href} key={title} aria-current={current}>{title} <span>{count}</span></a>)}
      </nav>
      <form role="search" action="/statecharts/catalogue" method="get">
        {query.level && <input type="hidden" name="level" value={query.level} />}
        <label className="lib-input">
          <span aria-hidden="true" className="lib-glass" />
          <input aria-label="Search workflows" name="q" type="search" defaultValue={query.q}
            maxLength={256} placeholder={databases ? "Search engines, operations or errors" : "Search workflows or failures"} />
        </label>
        {filters.map(({field,label,value,options}) =>
          <select name={field} defaultValue={value} key={field} aria-label={"Filter by " + field}>
            <option value="">{label}</option>
            {options.map(value => <option value={value} key={value}>{value}</option>)}
          </select>)}
        <button className="action" type="submit">Search</button>
      </form>
      {data.machineLinks.length > 0 && <nav className="lib-info lib-try" aria-label="Machine evidence">
        {data.machineLinks.map(({href,title,count}) =>
          <a key={title} href={href}>{title} ({count})</a>)}
      </nav>}
      <div className="lib-info">
        {active ? <a className="line" href="/statecharts/catalogue">Clear search and filters</a> :
          <div className="lib-try">Try {data.suggestions.map(({term,href}) =>
            <a key={term} href={href}>{term}</a>)}</div>}
        <a href={data.json} className="lib-json">View JSON</a>
      </div>
      <div className="lib-count">
        <h2>{group || (active ? "Search results" : "References")}</h2>
        {results.length > 0 && <span>{data.range}</span>}
      </div>
      {results.length ? <div className={group ? "lib-uniform" : undefined}>
        <div className="lib-grid lib-labels" aria-hidden="true">
          <span>Reference</span><span>{databases ? "Engine" : "Industry"}</span><span>{databaseSystems ? "Edition" : databases ? "System" : "Pattern"}</span>{!group && <span>Level</span>}
        </div>
        <ul className="lib-list">
          {results.map(row =>
            <li key={row.id}>
              <a className="lib-grid" href={row.href}>
                <div><h3>{row.title}</h3><p>{row.summary}</p></div>
                <span>{row.database?.engine ?? row.industry}</span>
                <span>{row.database ? (databaseSystems ? row.database.edition : row.database.system) : row.pattern}</span>
                {!group && <span>{row.level}<small>{row.level === "Design" ? "Illustrative" : row.level === "Contract" ? "Shared reducer" : row.evidence}</small></span>}
              </a>
            </li>)}
        </ul>
      </div> : <p className="lib-empty">{total ? "This page is beyond the last match." : "No entries match these terms and filters."} Try fewer words or <a className="line" href="/statecharts/catalogue">browse all entries</a>.</p>}
      <nav className="lib-pages" aria-label="Result pages">
        {prev && <a className="line" href={prev} rel="prev">Previous page</a>}
        {next && <a className="line" href={next} rel="next">Next page <span className="forward" aria-hidden="true" /></a>}
      </nav>
      <section id="agents" className="lib-agents">
        <h2>CLI and API</h2>
        <p>Search the installed CLI offline. Use an entry ID to retrieve its decisions, recovery rules and test command.</p>
        <pre tabIndex={0}><code>{databases
          ? 'flatline --json catalogue search "" --industry "Database operations" --level System\nflatline catalogue show db.pg-write-service --format bundle\nflatline catalogue show db.pg-write-verdict\nflatline catalogue show db.pg-commit-reply'
          : banking ? 'flatline --json catalogue search "" --industry Banking --level System\nflatline catalogue show banking.interbank-close --format bundle\nflatline catalogue show fedwire.return-case --format architecture'
          : ledger ? 'flatline --json catalogue search "TigerBeetle" --level System\nflatline catalogue show tigerbeetle.transfer-recovery --format bundle\nflatline catalogue show tigerbeetle.journal-system --format architecture'
          : treasury ? 'flatline --json catalogue search "treasury" --level System\nflatline catalogue show finance.batch-reconciliation --format bundle\nflatline catalogue show xero.contact-sync --format architecture'
          : 'flatline --json catalogue search "" --level System\nflatline catalogue show sync-stack.drawing-release --format architecture\nflatline --json catalogue search "" --industry "API synchronisation"\nflatline catalogue show resilience.backoff'}</code></pre>
        {treasury && <p>The <a className="line" href="/catalogue/v1/finance.json">finance index</a> groups systems by provider and links each decision to its published rule and Blood test. Follow the <a className="line" href="/docs/catalogue#payment-runs">£183 batch</a> or inspect a <a className="line" href="/docs/catalogue#provider-sync">two-way sync conflict</a>.</p>}
        {banking && <p>Inspect the <a className="line" href="/catalogue/v1/banking.interbank-close.brief.json?scenario=Late%20statement%20reversal">late statement reversal</a> and the <a className="line" href="/catalogue/v1/banking.interbank-close.bundle.json">five linked workflows</a>. The SQLite test checks which close notices are still valid after restart.</p>}
        {ledger && <p>Follow the <a className="line" href="/catalogue/v1/tigerbeetle.transfer-recovery.brief.json?scenario=Lost%20reply%20after%20dispatch">lost reply</a> through the original claim and explicit reconciliation. The <a className="line" href="/catalogue/v1/tigerbeetle.transfer-recovery.bundle.json">system bundle</a> includes the SQLite restart test and the ledger rules it checks.</p>}
        {databases && <p>Each machine classifies evidence from one engine. Workflows and systems use these decisions to decide when to continue or stop. The <a className="line" href="/statecharts/catalogue/db.pg-write-verdict">lost commit example</a> shows how to reconcile an uncertain result after restart.</p>}
        <p>{data.scenarios} example scenarios across {data.industries} categories. <a className="line" href="?evidence=Specification">{data.specifications} specification examples</a> have dedicated Blood machines. <a className="line" href="?evidence=Waiter">{data.waiters} polling machines</a> use the Smithy waiter reducer. <a className="line" href="?evidence=Pagination">{data.pagination} pagination profiles</a> share a checkpoint reducer. <a className="line" href="?evidence=API+contract">{data.contracts} API contracts</a> use a separate shared reducer.</p>
        <p>Specification examples model selected rules from named publications. API contracts check the boundary of a single provider operation. Read the source section and scope before using either.</p>
        <p>Systems and workflows link to their components and show how they exchange evidence. Designs adapt a related example and need domain tests. Simulations use synthetic effects.</p>
        <nav><a className="line" href="/catalogue/v1/manifest.json">Catalogue manifest</a>
          <a className="line" href="/catalogue/v1/finance.json">Finance index (JSON)</a>
          {!banking && <a className="line" href="/statecharts/catalogue?industry=Banking&level=System">Banking systems</a>}
          {!ledger && <a className="line" href="/statecharts/catalogue?q=TigerBeetle&level=System">TigerBeetle banking patterns</a>}
          <a className="line" href="/catalogue/v1/databases.json">Database index (JSON)</a>
          <a className="line" href="/catalogue/v1/coverage.json">Coverage by industry</a>
          <a className="line" href="/catalogue/v1/publications.json">Publication index</a>
          <a className="line" href="/catalogue/v1/payments.account-transfer.md">Markdown example</a>
          <a className="line" href="/catalogue-notices.txt">Source notices</a>
          <a className="line" href="/docs/agents">Agent guide</a></nav>
      </section>
    </div>
  );
}
