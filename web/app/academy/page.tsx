import type { PageProps } from "vessel-react";
import { definition, course, intro, units } from "../../src/content/academy";

export const prerender = true;

export function load() {
  return { definition, intro, count: course.length, units: units.map((unit, i) => ({
    ...unit, lessons: course.filter(l => l.unit === i).map(({ href, number, subject, title }) => ({ href, number: String(number).padStart(2,"0"), subject, title })),
  })) };
}

function StationGate() {
  return (
    <figure className="gate" aria-label="Station gate">
      <details>
        <summary>
          <span className="gate-drawing" aria-hidden="true">
            <img src="/guide/gate.svg" width="312" height="152" alt="" />
            <span className="arm" />
            <span className="lamp"><span className="locked">×</span><span className="unlocked">✓</span></span>
          </span>
          <span className="locked">Locked</span><span className="unlocked">Unlocked</span>
          <span className="gate-control"><span className="locked">Tap a ticket</span><span className="unlocked">Walk through</span></span>
        </summary>
      </details>
      <figcaption>A valid ticket opens the gate. Passing through locks it again.</figcaption>
    </figure>
  );
}

export default function Academy({ data }: PageProps<typeof load>) {
  return (
    <>
      <title>State Academy | Flatline</title>
      <meta name="description" content={data.intro} />
      <meta name="markdown" content="/markdown/academy" />
      <header className="course-opening">
        <div>
          <h1>State Academy</h1>
          <p>{data.intro}</p>
          <p>{data.definition}</p>
          <div className="links">
            <a href={data.units[0].lessons[0].href} className="action">Start lesson 1 <span className="forward" /></a>
            <a href="/academy/history" className="line">Statechart history</a>
          </div>
        </div>
        <StationGate />
      </header>
      <section aria-labelledby="course-title">
        <div className="course-heading">
          <h2 id="course-title">{data.count} lessons</h2>
          <a className="line" href="/markdown/academy">Course in Markdown</a>
        </div>
        {data.units.map(unit => (
          <section key={unit.title} className="course-unit">
            <div><h3>{unit.title}</h3><p>{unit.goal}</p></div>
            <div>{unit.lessons.map(l => (
              <a key={l.href} href={l.href}>
                <span>{l.number}</span>
                <strong>{l.title}</strong>
                <span>{l.subject}</span>
                <span className="forward" aria-hidden="true" />
              </a>
            ))}</div>
          </section>
        ))}
      </section>
      <p className="course-note">These exercises use synthetic data and make no claims about deployment or certification. See the <a className="line" href="/statecharts/catalogue">statechart catalogue</a> and <a className="line" href="/docs">developer handbook</a>.</p>
    </>
  );
}
