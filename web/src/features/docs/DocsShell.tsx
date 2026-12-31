import type { Inline, loadDoc } from "../../content/docs";

type Guide = ReturnType<typeof loadDoc>["page"];

function Prose({ parts }: { parts: Inline[] }) {
  return (
    <>{parts.map((part, i) => part.code
      ? <code key={i}>{part.text}</code>
      : part.href ? <a key={i} href={part.href}>{part.text}</a> : part.text)}</>
  );
}

function GuidePaths({ diagram }: { diagram: NonNullable<Guide["diagram"]> }) {
  return (
    <figure className="guide-paths">
      <figcaption>{diagram.caption}</figcaption>
      {diagram.paths.map((path, i) => <p key={i}>{path}</p>)}
    </figure>
  );
}

function ReferenceSection({ section }: { section: Guide["sections"][number] }) {
  const { id, heading, paragraphs, bullets, table, snippets, diagram, callout } = section;
  return (
    <section id={id}>
      <h2>{heading}</h2>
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
      {snippets.map((snippet) => (
        <figure key={snippet.label}>
          <figcaption>
            <span>{snippet.label}</span>
            {snippet.source
              ? <a href={`https://github.com/blood-works/flatline/blob/main/${snippet.source}`}>{snippet.source}</a>
              : <span>{snippet.language}</span>}
          </figcaption>
          <pre className="cmd" tabIndex={0} aria-label={snippet.label}><code>{snippet.code}</code></pre>
        </figure>
      ))}
      {callout && (
        <p className={callout.tone === "warn" ? "small" : "reference-note"}>
          <strong><Prose parts={callout.title} /></strong> <Prose parts={callout.body} />
        </p>
      )}
    </section>
  );
}

export function DocsShell({ page, navItems, prev, next }: ReturnType<typeof loadDoc>) {
  return (
    <div className="size recovery reference-guide">
      <title>{`${page.title} | Flatline`}</title>
      <meta name="description" content={page.summary} />
      <nav aria-label="Documentation" className="guide-index">
        <strong className="guide-legend">Documentation</strong>
        {navItems.map(({ href, active, shortTitle }) => (
          <a key={href} href={href} aria-current={active ? "page" : undefined}>
            {shortTitle}
          </a>
        ))}
        <a href="/llms.txt">Plain text index</a>
        <a href="/console">Live cluster and sandbox</a>
      </nav>
      <article>
        <h1>{page.title}</h1>
        <p className="guide-lead">{page.summary}</p>
        {page.diagram && <GuidePaths diagram={page.diagram} />}
        {page.sections.map((section) => <ReferenceSection key={section.id} section={section} />)}
        <nav aria-label="More developer guides" className="guide-pager">
          <a href={prev?.href ?? "/docs"} rel="prev">
            <span>Previous</span>
            {prev?.shortTitle ?? "Payment recovery"}
          </a>
          {next && (
            <a href={next.href} rel="next">
              <span>Next</span>
              {next.shortTitle}
            </a>
          )}
        </nav>
      </article>
    </div>
  );
}
