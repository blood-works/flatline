import type { DocSection, loadDoc } from "../../content/docs";

function ReferenceSection({ section }: { section: DocSection }) {
  const { id, heading, paragraphs, bullets, table, code, callout } = section;
  return (
    <section id={id}>
      <h2>{heading}</h2>
      {paragraphs.map((text) => <p key={text}>{text}</p>)}
      {bullets && (
        <ul>
          {bullets.map((item) => <li key={item}>{item}</li>)}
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
      {code && (
        <figure>
          <figcaption>
            <span>{code.label}</span>
            <span>{code.language}</span>
          </figcaption>
          <pre className="cmd" tabIndex={0} aria-label={code.label}><code>{code.code}</code></pre>
        </figure>
      )}
      {callout && (
        <p className={callout.tone === "warn" ? "small" : "reference-note"}>
          <strong>{callout.title}</strong> {callout.body}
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
        <a href="/docs">Payment recovery</a>
        {navItems.map(({ slug, active, shortTitle }) => (
          <a key={slug} href={`/docs/${slug}`} aria-current={active ? "page" : undefined}>
            {shortTitle}
          </a>
        ))}
        <a href="/llms.txt">Plain text index</a>
        <a href="/console">Live cluster and sandbox</a>
      </nav>
      <article>
        <h1>{page.title}</h1>
        <p className="guide-lead">{page.summary}</p>
        {page.sections.map((section) => <ReferenceSection key={section.id} section={section} />)}
        <nav aria-label="More developer guides" className="guide-pager">
          <a href={prev ? `/docs/${prev.slug}` : "/docs"} rel="prev">
            <span>Previous</span>
            {prev?.shortTitle ?? "Payment recovery"}
          </a>
          {next && (
            <a href={`/docs/${next.slug}`} rel="next">
              <span>Next</span>
              {next.shortTitle}
            </a>
          )}
        </nav>
      </article>
    </div>
  );
}
