import { StationGate } from "../../../src/features/academy/StationGate";
import type { PageProps } from "vessel-react";
import { originLead, history, course } from "../../../src/content/academy";

export const prerender = true;
export function load() {
  return { originLead, history, first: course[0].href };
}

export default function Origins({ data }: PageProps<typeof load>) {
  return (
    <article className="academy-reading">
      <title>Who invented state machines? | State Academy</title>
      <meta name="markdown" content="/markdown/academy/history" />
      <nav className="course-nav"><a href="/academy">State Academy</a><a href="/markdown/academy/history">Markdown</a></nav>
      <h1>Who invented state machines?</h1>
      <p className="course-lead">{data.originLead}</p>
      {data.history.map(entry => (
        <section className="course-date" key={entry.date}>
          <span>{entry.date}</span>
          <div><h2>{entry.title}</h2><p>{entry.text}</p>
            {entry.date === "1956–59" && <StationGate />}
            <a className="line" href={entry.url}>{entry.source}</a>
            {entry.more && <a className="line" href={entry.more}>{entry.further}</a>}
          </div>
        </section>
      ))}
      <a className="action" href={data.first}>Start lesson 1 <span className="forward" /></a>
    </article>
  );
}
