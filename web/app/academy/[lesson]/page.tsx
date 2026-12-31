import type { LoadContext, PageProps } from "vessel-react";
import { course, project, projectBundle, units } from "../../../src/content/academy";

export const prerender = true;

export function generateStaticParams() {
  return course.map(l => ({ lesson: l.slug }));
}

export function load({ params }: LoadContext<"lesson">) {
  const i = course.findIndex(l => l.slug === params.lesson);
  if (i < 0) throw new Response(null, { status: 404 });
  const lesson = course[i];
  const choices = [
    { label: lesson.right, correct: true },
    { label: lesson.wrong, correct: false },
  ];
  if (i % 3 !== 1) choices.reverse();
  return {
    lesson, choices, count: course.length, unit: units[lesson.unit].title,
    prev: course[i - 1]?.href ?? "/academy", next: course[i + 1]?.href ?? "/docs",
    projectBundle, project: lesson.slug === "capstone" ? project : null,
  };
}

export default function Lesson({ data }: PageProps<typeof load>) {
  const { lesson: l, project, count, choices } = data;
  const { link, step } = l;
  return (
    <article className="academy-reading">
      <title>{l.title + " | State Academy"}</title>
      <meta name="description" content={l.story} />
      <meta name="markdown" content={"/markdown" + l.href} />
      <nav className="course-nav" aria-label="Course">
        <a href="/academy">State Academy</a>
        <span>{data.unit}</span>
        <span>Lesson {l.number} of {count}</span>
      </nav>
      <h1>{l.title}</h1>
      <p className="course-lead">{l.story}</p>
      <form className="prediction">
        <fieldset>
          <legend>{l.question}</legend>
          <div>{choices.map(c => (
            <label key={c.label}>
              <input type="radio" name="answer" value={c.correct ? "right" : "wrong"} />
              {c.label}
            </label>
          ))}</div>
        </fieldset>
        <div aria-live="polite">
          <p className="wrong-answer"><strong>Try again. </strong>{l.mistake}</p>
          <p className="right-answer">{l.reason}</p>
          <figure className="decision">
            <figcaption>{l.subject}</figcaption>
            <div>
              <span>Before<strong>{step.from}</strong></span>
              <span>Event<strong>{step.event}</strong></span>
              <span>After<strong className="unknown">?</strong><strong className="solved">{step.to}</strong></span>
            </div>
          </figure>
          <p className="solved">{step.action}</p>
        </div>
      </form>
      <section className="practice">
        <h2>{project ? "Give your agent the project" : l.scenario}</h2>
        <p>{l.tryIt}</p>
        {project && <p><a className="line" href={data.projectBundle}>Download the order system bundle</a> · <a className="line" href="/docs#assignment">Get the agent task</a></p>}
        {project && <ol>{project.map(item => <li key={item}>{item}</li>)}</ol>}
        <div className="links">
          <a className="action" href={l.number === 1 ? l.edit : link.replay}>{l.number === 1 ? "Open the Blood editor" : "Open the walkthrough"} <span className="forward" /></a>
          <a className="line" href={l.number === 1 ? link.replay : l.edit}>{l.number === 1 ? "Step through the chart" : "Edit the Blood code"}</a>
        </div>
        {l.reflection && <details className="reflection">
          <summary>{l.reflection[0]}</summary>
          <p>{l.reflection[1]}</p>
        </details>}
        {l.reading && <p>Further reading · <a className="line" href={l.reading[1]}>{l.reading[0]}</a></p>}
      </section>
      <details className="evidence">
        <summary>Check the example with Blood 0.0.28</summary>
        <p>From the <a className="line" href="/docs/quickstart#prerequisites">prepared checkout</a>, run the test for <a className="line" href={link.html}>{l.id}</a>. The browser editor compares transitions. The local test has its own scope.</p>
        <pre className="cmd" tabIndex={0}><code>{l.command}</code></pre>
        <p>{l.scope}</p>
        <div className="links"><a className="line" href={l.guide}>Developer guide</a><a className="line" href={link.brief}>Agent brief</a><a className="line" href={l.checkpoint}>Decision in JSON</a><a className="line" href={"/markdown" + l.href}>Lesson in Markdown</a></div>
      </details>
      <nav className="course-nav" aria-label="Lessons">
        <a href={data.prev}>{l.number === 1 ? "Course overview" : "← Previous lesson"}</a>
        <a href={data.next}>{project ? "Build with an agent" : "Next lesson"} →</a>
      </nav>
    </article>
  );
}
