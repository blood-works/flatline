import type { LoadContext, PageProps } from "vessel-react";
import { course, history } from "../../src/content/academy";
import { guides } from "../../src/content/docs";
import { search } from "../../src/catalogue/search";
import { lessons, linksFor } from "../../src/catalogue/brief";
import "./search.css";

export const prerender = true;

export function load({ request }: LoadContext) {
  const params = new URL(request.url).searchParams;
  const query = Array.from(params.get("q")?.trim() ?? "").slice(0, 64).join("");
  const words = query.toLowerCase().split(/\s+/);
  const charts = query && /[\p{L}\d_]{2}/u.test(query) ? search({ q: query, limit: 4 }) : { total: 0, results: [] };
  // Keep a guide's exact named scenario discoverable as the catalogue grows.
  // This only affects the four handbook suggestions, never CLI search ranking.
  const lesson = lessons.find(([, ,name]) => name.toLowerCase() === query.toLowerCase());
  if (lesson && !charts.results.some(r => r.id === lesson[1])) {
    const exact = search({q:lesson[1], limit:1}).results[0];
    if (exact?.id === lesson[1]) charts.results = [exact,...charts.results.slice(0,3)];
  }
  const matches = query ? guides.flatMap((guide) => guide.sections.flatMap((s) => {
    const title = (guide.title + " " + s.heading).toLowerCase();
    const cases = linksFor(guide.slug, s.id).map(c => [c.id, c.scenario, c.question, c.title].join(" ")).join(" ");
    const body = [title, cases, guide.summary, ...s.paragraphs, ...s.bullets ?? [], s.table?.rows.flat().join(" "),
      s.code?.code, ...s.examples?.map((e) => e.code) ?? [], s.callout?.body, s.diagram?.paths.flat().join(" ")].join(" ").toLowerCase();
    if (!words.every((w) => body.includes(w))) return [];
    const score = s.heading.toLowerCase().endsWith(query.toLowerCase()) ? 2 : words.every((w) => title.includes(w)) ? 1 : 0;
    return [{ title: guide.title, heading: s.heading, score,
      href: (guide.slug ? "/docs/" + guide.slug : "/docs") + "#" + s.id }];
  })).sort((a,b) => b.score - a.score) : [];
  if (query) {
    const academy = [
      { title: "Course overview", href: "/academy", body: "finite state machines statecharts" },
      { title: "Who invented state machines?", href: "/academy/history", body: "history " + history.map(h => h.text).join(" ") },
      ...course.map(l => ({ title: l.title, href: l.href, body: [l.subject, l.story, l.id, l.scenario, l.reason].join(" ") })),
    ];
    for (const row of academy) {
      const body = ("State Academy " + row.title + " " + row.body).toLowerCase();
      if (words.every(w => body.includes(w))) matches.push({ href: row.href, title: "State Academy", heading: row.title, score: 0 });
    }
  }
  const encoded = encodeURIComponent(query);
  const page = Math.max(0, Math.min(Math.ceil(matches.length / 20) - 1, Math.floor(Number(params.get("page")) || 0)));
  const link = "/search?q=" + encoded + "&page=";
  // Keep relevance order and label consecutive sections from a guide just once.
  const groups: { title: string; sections: { heading: string; href: string }[] }[] = [];
  for (const { title, heading, href } of matches.slice(page * 20, (page + 1) * 20)) {
    const last = groups.at(-1);
    if (last?.title === title) last.sections.push({ heading, href });
    else groups.push({ title, sections: [{ heading, href }] });
  }
  return {
    chartCount: charts.total.toLocaleString("en-GB"),
    range: `${page * 20 + 1}–${Math.min((page + 1) * 20, matches.length)} of ${matches.length.toLocaleString("en-GB")}`,
    query, groups, total: matches.length + charts.total,
    prev: page > 0 ? link + (page - 1) : null,
    next: (page + 1) * 20 < matches.length ? link + (page + 1) : null,
    charts: page ? [] : charts.results, catalogue: "/statecharts/catalogue?q=" + encoded, count: charts.total,
  };
}

export default function Search({ data }: PageProps<typeof load>) {
  return (
    <div className="size docs guide-search">
      <title>Search developer guides | Flatline</title>
      <meta name="description" content="Find Flatline developer guides, API references, statecharts and worked recovery examples." />
      <meta name="robots" content="noindex" />
      <div className="search-title">
        <h1>Search Flatline</h1>
        <a className="line" href="/docs">Developer guides</a>
      </div>
      <form action="/search" role="search">
        <input name="q" type="search" placeholder="Keyword or API name" aria-label="Search guides, APIs and statecharts" maxLength={64} defaultValue={data.query} required />
        <button className="action" type="submit">Search</button>
      </form>
      {data.query && !data.total && <p>0 results for “{data.query}”</p>}
      {!data.total && <p className="search-hints">
        {data.query ? "Try a shorter term or search for " : "Try "}
        <a href="/search?q=missing+scan">missing scan</a>, <a href="/search?q=UnknownOutcome">UnknownOutcome</a> or <a href="/search?q=retail.parcel-dispatch">retail.parcel-dispatch</a>.
      </p>}
      <div className="search-groups">
        {data.charts.length > 0 && <section>
          <h2>Statecharts <span>{data.chartCount}</span></h2>
          {data.charts.map(m => (
            <a className="guide-result" key={m.id} href={"/statecharts/catalogue/" + m.id}>
              {m.title}<span>{m.id}</span>
            </a>
          ))}
          {data.count > data.charts.length && <a className="line" href={data.catalogue}>All matching statecharts</a>}
        </section>}
        {data.groups.length > 0 && <section>
          <h2>Documentation <span>{data.range}</span></h2>
          {data.groups.map(group => (
            <div className="search-chapter" key={group.sections[0].href}>
              <h3>{group.title}</h3>
              {group.sections.map(m => <a href={m.href} key={m.href}>{m.heading}</a>)}
            </div>
          ))}
          {(data.prev || data.next) && <nav aria-label="Guide search pages">
            {data.prev && <a className="line" href={data.prev}>Previous results</a>}
            {data.next && <a className="line" href={data.next}>Next results</a>}
          </nav>}
        </section>}
      </div>
    </div>
  );
}
