import { PortalApp } from "../../../src/components/PortalApp";
import { experiment } from "../../../src/content/experiments";
import { Experiment } from "../../../src/features/academy/Experiment";
import { CrashExperiment } from "../../../src/features/academy/CrashExperiment";
import "./lesson.css";
import type { LoadContext, PageProps } from "vessel-react";
import { course, project, projectBundle } from "../../../src/content/academy";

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
    lesson, demo:experiment(lesson), choices, count: course.length,
    prev: course[i - 1]?.href ?? "/academy", next: course[i + 1]?.href ?? "/docs",
    projectBundle, project: lesson.slug === "capstone" ? project : null,
  };
}

export default function Lesson({ data }: PageProps<typeof load>) {
  const { lesson: l, project, count, choices } = data;
  const { link } = l;
  return (
    <article className="academy-reading academy-lesson">
      <PortalApp />
      <title>{l.title + " | State Academy"}</title>
      <meta name="description" content={l.story} />
      <meta name="markdown" content={"/markdown" + l.href} />
      <nav className="course-nav" aria-label="Course">
        <a href="/academy">State Academy</a>
        <span>{l.subject}</span>
        <span>Lesson {l.number} of {count}</span>
      </nav>
      <h1>{l.title}</h1>
      <p className="course-lead">{l.story}</p>
      <Experiment demo={data.demo} prompt={l.tryIt}>
        {l.slug==="worker-crash" && <CrashExperiment />}
      </Experiment>
      <form className="prediction">
        <h2>Check your understanding</h2>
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
        </div>
      </form>
      {(project || l.reflection || l.reading) && <section className="practice">
        {project && <h2>What if the order ships in two boxes?</h2>}
        {project && <p><a className="line" href={data.projectBundle}>Order system for agents</a> · <a className="line" href="/docs#assignment">How the agent approaches it</a></p>}
        {project && <ol>{project.map(item => <li key={item}>{item}</li>)}</ol>}
        {l.reflection && <details className="reflection">
          <summary>{l.reflection[0]}</summary>
          <p>{l.reflection[1]}</p>
        </details>}
        {l.reading && <p>Further reading · <a className="line" href={l.reading[1]}>{l.reading[0]}</a></p>}
      </section>}
      <details className="evidence">
        <summary>How an agent checks this example with Blood 0.0.28</summary>
        <p>The agent uses a <a className="line" href="/docs/quickstart#prerequisites">local checkout</a> to test <a className="line" href={link.html}>{l.id}</a>. The browser editor compares transitions. The local test has its own scope.</p>
        <pre className="cmd" tabIndex={0}><code>{l.command}</code></pre>
        <p>{l.scope}</p>
        <div className="links"><a className="line" href={link.replay}>Detailed trace</a><a className="line" href={l.edit}>Standalone editor</a><a className="line" href={l.guide}>Developer guide</a><a className="line" href={link.brief}>Agent brief</a><a className="line" href={l.checkpoint}>Decision in JSON</a><a className="line" href={"/markdown" + l.href}>Lesson in Markdown</a></div>
      </details>
      <nav className="course-nav" aria-label="Lessons">
        <a href={data.prev}>{l.number === 1 ? "Course overview" : "← Previous lesson"}</a>
        <a href={data.next}>{project ? "Build with an agent" : "Next lesson"} →</a>
      </nav>
    </article>
  );
}
