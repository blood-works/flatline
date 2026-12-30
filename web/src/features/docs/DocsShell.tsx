import type { DocPage, DocSlug } from "../../content/docs";
import { Badge } from "../../ui/Badge";
import { CodeBlock } from "../../ui/CodeBlock";
import "./DocsShell.css";

export interface DocNavItem {
  slug: DocSlug;
  shortTitle: string;
  active: boolean;
}

export interface DocsShellProps {
  page: DocPage;
  navItems: readonly DocNavItem[];
  prev: { slug: DocSlug; shortTitle: string } | null;
  next: { slug: DocSlug; shortTitle: string } | null;
}

export function DocsShell({ page, navItems, prev, next }: DocsShellProps) {
  return (
    <div className="fl-docs-shell">
      <aside className="fl-docs-sidebar" aria-label="Documentation navigation">
        <h2 className="fl-docs-nav-title">Documentation</h2>
        <ul className="fl-docs-nav-list">
          {navItems.map((entry) => (
            <li key={entry.slug}>
              <a
                href={`/docs/${entry.slug}`}
                aria-current={entry.active ? "page" : undefined}
                className={entry.active ? "fl-docs-nav-link fl-docs-nav-link-active" : "fl-docs-nav-link"}
              >
                {entry.shortTitle}
              </a>
            </li>
          ))}
        </ul>
        <div className="fl-docs-sidebar-meta">
          <span>Zero-JS static HTML delivery</span>
          <a href="/llms.txt">Plain-text /llms.txt index</a>
          <a href="/">Back to C2 Portal</a>
        </div>
      </aside>

      <article className="fl-docs-article">
        <header className="fl-docs-header">
          <div className="fl-docs-eyebrow-row">
            <span className="fl-docs-eyebrow">{page.eyebrow}</span>
            <Badge tone="cyan">{page.badge}</Badge>
          </div>
          <h1 className="fl-docs-title">{page.title}</h1>
          <p className="fl-docs-summary">{page.summary}</p>
        </header>

        {page.sections.map((section) => (
          <section key={section.id} id={section.id} className="fl-docs-section">
            <h2 className="fl-docs-heading">{section.heading}</h2>
            {section.paragraphs.map((text, idx) => (
              <p key={idx} className="fl-docs-paragraph">
                {text}
              </p>
            ))}

            {section.bullets && (
              <ul className="fl-docs-list">
                {section.bullets.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            )}

            {section.table && (
              <div className="fl-docs-table-wrap">
                <table className="fl-docs-table">
                  <caption className="fl-docs-caption">{section.table.caption}</caption>
                  <thead>
                    <tr>
                      {section.table.columns.map((col) => (
                        <th key={col} scope="col">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {section.table.rows.map((row, rowIdx) => (
                      <tr key={rowIdx}>
                        {row.map((cell, cellIdx) => (
                          <td key={cellIdx}>{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {section.code && (
              <CodeBlock
                label={section.code.label}
                language={section.code.language}
                code={section.code.code}
              />
            )}

            {section.callout && (
              <div className={`fl-docs-callout fl-docs-callout-${section.callout.tone}`}>
                <strong className="fl-docs-callout-title">{section.callout.title}</strong>
                <p className="fl-docs-callout-body">{section.callout.body}</p>
              </div>
            )}
          </section>
        ))}

        <nav className="fl-docs-pager" aria-label="Pagination">
          {prev ? (
            <a href={`/docs/${prev.slug}`} className="fl-docs-pager-link">
              <span className="fl-docs-pager-label">Previous</span>
              <span className="fl-docs-pager-title">{prev.shortTitle}</span>
            </a>
          ) : (
            <span />
          )}
          {next ? (
            <a href={`/docs/${next.slug}`} className="fl-docs-pager-link">
              <span className="fl-docs-pager-label">Next</span>
              <span className="fl-docs-pager-title">{next.shortTitle}</span>
            </a>
          ) : (
            <span />
          )}
        </nav>
      </article>
    </div>
  );
}
