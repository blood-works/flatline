import type { Inline, loadDoc } from "../../content/docs";

type Guide = ReturnType<typeof loadDoc>["page"];

function Prose({ parts }: { parts: Inline[] }) {
  return (
    <>{parts.map((part, i) => part.code
      ? <code key={i}>{part.text}</code>
      : part.href ? <a key={i} href={part.href}>{part.text}</a> : part.text)}</>
  );
}

export function GuidePaths({ diagram }: { diagram: NonNullable<Guide["diagram"]> }) {
  return (<> {diagram.payment ? (
    <figure className="payment-plate">
      <figcaption>{diagram.caption}</figcaption>
      <div className="payment-path" aria-hidden="true">
        <img src="/guide/charge.svg" alt="" width="72" height="60" />
        <div className="payment-wire" />
        <img src="/guide/unknown.svg" alt="" width="72" height="60" />
        <div className="payment-wire after-check" />
        <img src="/guide/verified.svg" alt="" width="72" height="60" />
      </div>
      <div className="payment-labels">{diagram.paths[0].map((text) => <span key={text}>{text}</span>)}</div>
    </figure>
  ) : (
    <figure className="guide-paths">
      <figcaption>{diagram.caption}</figcaption>
      {diagram.paths.map((path, i) => (
        <ol key={i}>{path.map((step, j) => <li key={j}>{step}</li>)}</ol>
      ))}
    </figure>
  )}</>);
}

function Snippet({ snippet }: { snippet: Guide["sections"][number]["snippets"][number] }) {
  return (
    <figure>
      <figcaption>
        <span>{snippet.label}</span>
        {snippet.source
          ? <span>{snippet.declaration ? "Source" : "Blood excerpt"} · <a href={`https://github.com/blood-works/flatline/blob/main/${snippet.source}`}>{snippet.source}</a></span>
          : snippet.language !== "text" && <span>{snippet.language}</span>}
      </figcaption>
      <pre className="cmd" tabIndex={0} aria-label={snippet.label}><code>{snippet.tokens.map(({ value, tone }, i) => tone ? <span key={i} className={tone}>{value}</span> : value)}</code></pre>
    </figure>
  );
}

export function ReferenceSection({ section }: { section: Guide["sections"][number] }) {
  const { id, headingParts, paragraphs, bullets, table, snippets, diagram, callout } = section;
  return (
    <section id={id}>
      <h2><a className="section-link" href={"#" + id}>{headingParts.map((part, i) => (
        <span key={i}>{i > 0 && <wbr />}{part}</span>
      ))}</a></h2>
      {paragraphs.map((parts, i) => <p key={i}><Prose parts={parts} /></p>)}
      {diagram && <GuidePaths diagram={diagram} />}
      {bullets && (
        <ul>
          {bullets.map((parts, i) => <li key={i}><Prose parts={parts} /></li>)}
        </ul>
      )}
      {table && (
        <div className="reference-table" tabIndex={0} role="region" aria-label={table.caption}>
          <table>
            <caption>{table.caption}</caption>
            <thead>
              <tr>
                {table.columns.map((column) => <th key={column} scope="col">{column}</th>)}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, i) => i === 0 ? (
                    <th key={i} scope="row">{cell}</th>
                  ) : (
                    <td key={i}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {snippets.map((snippet) => snippet.language === "sh" || snippet.language === "text" ? (
        <details className="agent-notes" key={snippet.label}>
          <summary>{snippet.language === "sh" ? "Agent commands" : "Agent brief"} · {snippet.label}</summary>
          <Snippet snippet={snippet} />
        </details>
      ) : <Snippet key={snippet.label} snippet={snippet} />)}
      {callout && (
        <p className={callout.tone === "warn" ? "small" : "reference-note"}>
          <strong><Prose parts={callout.title} /></strong> <Prose parts={callout.body} />
        </p>
      )}
      {section.cases.map(item => (
        <aside className="guide-case" key={item.id}>
          <a className="case-title" href={item.html}>{item.question}</a>
          <p>{item.scenario} · {item.evidence}</p>
          <details className="guide-run">
            <summary>How the decision changes</summary>
            <form>
              <fieldset>
                <legend>{item.title} · Choose an event</legend>
                {item.steps.map((step, i) => (
                  <div key={step.key}>
                    <input id={step.key} type="radio" name="transition" defaultChecked={i === 0} />
                    <label htmlFor={step.key}>{i + 1} · {step.event}</label>
                    <div className="guide-outcome">
                      <strong>{step.from} → {step.to}</strong>
                      <p>{step.guard}</p>
                      <p>{step.action}</p>
                      <a href={step.href}>Open the replay at this step</a>
                    </div>
                  </div>
                ))}
              </fieldset>
            </form>
          </details>
          <div className="case-links">
            <a href={item.replay}>Replay</a>
            <a href={item.lab}>Edit in Blood</a>
            <a href={item.brief}>Agent brief</a>
            <a href={item.mermaid}>Mermaid</a>
            <a href={item.markdown}>Markdown</a>
          </div>
        </aside>
      ))}
    </section>
  );
}

export function DocsShell({ page, navItems, prev, next }: ReturnType<typeof loadDoc>) {
  return (
    <div className="size recovery reference-guide">
      <title>{`${page.title} | Flatline`}</title>
      <meta name="description" content={page.summary} />
      <meta name="markdown" content={page.markdown} />
      <aside className="guide-side">
        <form action="/search" role="search">
          <input type="search" name="q" placeholder="Search guides" aria-label="Search guides, APIs and statecharts" maxLength={64} required />
          <button type="submit" aria-label="Search"><span className="forward" aria-hidden="true" /></button>
        </form>
        <details className="guide-menu">
          <summary aria-controls="guide-links">Developer guides</summary>
        </details>
        <nav aria-label="Documentation" className="guide-index" id="guide-links">
          {navItems.map(({ href, active, shortTitle }) => (
            <a key={href} href={href} aria-current={active ? (page.reference ? "location" : "page") : undefined}>{shortTitle}</a>
          ))}
          <a href="/academy">State Academy</a>
          <a href="/lab/resilience.backoff?scenario=Unknown%20outcome">Blood editor</a>
          <a href="/statecharts/catalogue">Statechart catalogue</a>
          <a href="/llms.txt">Agent index</a>
          <a href="/llms-full.txt">Full handbook</a>
          <a href="/reliability">Live simulations</a>
        </nav>
      </aside>
      <article className={page.reference ? "api-page" : undefined}>
        <h1>{page.packageParts ? page.packageParts.map((part, i) => (
          <span key={i}>{i > 0 && <wbr />}{part}</span>
        )) : page.title}</h1>
        <p className="guide-lead">{page.summary}</p>
        <div className="guide-tools">
          <span className="guide-meta">{page.version}</span>
          <details className="guide-contents">
            <summary>On this page</summary>
            <ul>{page.sections.map(({ id, heading }) => <li key={id}><a href={"#" + id}>{heading}</a></li>)}</ul>
          </details>
          {page.reference && <a href="/docs/api-reference#packages">All packages</a>}
          <a rel="alternate" type="text/markdown" href={page.markdown}>Markdown for agents</a>
        </div>
        {page.diagram && <GuidePaths diagram={page.diagram} />}
        {page.sections.map((section) => <ReferenceSection key={section.id} section={section} />)}
        {page.start && <nav aria-label="Payment recovery">
          {/* Static links keep old bookmarks working on Vessel's HTML-only docs routes. */}
          <a className="legacy-payment" id="experiment" href="/docs/payment-recovery#experiment">Explore the payment failure</a>
          <a className="legacy-payment" id="demo" href="/docs/payment-recovery#demo">How the payment recovers</a>
          <a className="legacy-payment" id="unknown" href="/docs/payment-recovery#unknown">Inspect an unknown outcome</a>
          <a className="legacy-payment" id="decision" href="/docs/payment-recovery#decision">Check the retry decision</a>
          <a className="legacy-payment" id="audit" href="/docs/payment-recovery#audit">Inspect the payment audit</a>
        </nav>}
        {!page.reference && <nav aria-label="More developer guides" className="guide-pager">
          {prev && <a href={prev.href} rel="prev">
            <span>Previous</span>
            {prev.shortTitle}
          </a>}
          {next && (
            <a href={next.href} rel="next">
              <span>Next</span>
              {next.shortTitle}
            </a>
          )}
        </nav>}
      </article>
    </div>
  );
}
