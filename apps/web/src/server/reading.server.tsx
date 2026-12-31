import { renderToStaticMarkup } from "react-dom/server";
import { guides, loadDoc } from "../content/docs";
import { GuidePaths, ReferenceSection } from "../features/docs/DocsShell";

// Vessel page responses are private. Publish just the handbook content as a
// self-contained document, without a router, session, external CSS or live data.
export function readingCopy(slug: string) {
  if (!guides.some((item) => item.slug === slug)) return new Response(null, { status: 404 });
  const { page } = loadDoc(slug);
  const url = slug ? "/docs/" + slug : "/docs";
  const html = renderToStaticMarkup(
    <html lang="en-GB">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <meta name="robots" content="noindex" />
        <title>{`${page.title} | Flatline`}</title>
        <style>{`
          body{max-width:48rem;margin:auto;padding:2rem 6vw 10vh;color:#171a1f;font:1rem/1.6 system-ui,sans-serif;overflow-wrap:anywhere}
          header,figcaption,.case-links{display:flex;flex-wrap:wrap;justify-content:space-between;gap:1rem}
          header,section{border-bottom:1px solid #d4d7da;padding-bottom:1.25rem}
          a{color:#ab0822;text-underline-offset:.2em}
          h1,h2{line-height:1.12;letter-spacing:-.04em;margin-top:2rem}
          h1{font-size:clamp(2rem,5vw,3rem)} h2 a{color:inherit;text-decoration:none}
          figure,aside{margin:1.5rem 0;padding:1rem;background:#f4f5f6}
          pre,.reference-table{overflow:auto} table{border-collapse:collapse;text-align:left}
          th,td{border-bottom:1px solid #d4d7da;padding:.6rem}
          .payment-path,input:not(:checked)+label+.guide-outcome{display:none}
          .payment-labels,.guide-paths ol{display:flex;flex-wrap:wrap;gap:1.5rem}
          .payment-labels span+span:before{content:"→ ";color:#ab0822}
        `}</style>
      </head>
      <body>
        <header><strong>Flatline</strong> Offline copy · {page.version} <a href={url}>Check for updates</a></header>
        <main>
          <h1>{page.title}</h1>
          <p>{page.summary}</p>
          {page.diagram && <GuidePaths diagram={{ ...page.diagram, payment: false }} />}
          {page.sections.map((section) => <ReferenceSection key={section.id} section={section} />)}
        </main>
      </body>
    </html>,
  );
  return new Response("<!doctype html>" + html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=0",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    },
  });
}
