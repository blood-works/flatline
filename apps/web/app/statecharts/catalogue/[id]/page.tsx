import type { LoadContext, PageProps } from "vessel-react";
import { catalogueItem } from "../../../../src/server/catalogue.server";
import "../catalogue.css";
import "./entry.css";

export function load({params,request}: LoadContext<"id">) {
  return catalogueItem(params.id, request);
}

export default function WorkflowPage({data}: PageProps<typeof load>) {
  const {item, resource, groups} = data;
  const {reference} = item;
  const source = "https://github.com/blood-works/flatline/blob/main/";
  const root = "/statecharts/catalogue";
  return (
    <article className="size library lib-item">
      <title>{item.title + " | Flatline statecharts"}</title>
      <meta name="description" content={item.summary} />
      <div className="lib-crumb">
        <a className="lib-back" href={data.back}>← Statechart catalogue</a>
        <nav aria-label="Download workflow">
          <a className="line" href={resource + ".md"}>Markdown</a>
          <a className="line" href={resource + ".json"}>JSON</a>
          <a className="line" href={resource + ".mmd"}>Mermaid</a>
        </nav>
      </div>
      <header>
        <h1>{item.title}</h1>
        <p>{item.summary}</p>
        <div className="lib-tags">
          <a href={root + "?level=" + item.level}>{item.level}</a>
          <a href={data.industryLink}>{item.industry}</a>
          <a href={data.patternLink}>{item.pattern}</a>
          <a href={item.source ? "#specification" : "#blood"}>{item.level === "Design" ? "Reference scope" : item.level === "Contract" ? "Provider specification" : item.evidence}</a>
        </div>
      </header>
      <div className="lib-columns">
        <div>
          {item.composition && <section id="components">
            <h2>{item.level === "System" ? "Workflows in this system" : "Machines in this workflow"}</h2>
            <nav aria-label="Download linked components">
              <a className="line" href={resource + ".architecture.mmd"}>Architecture diagram (Mermaid)</a>
              <a className="line" href={resource + ".bundle.json"} download>All components and tests (JSON)</a>
            </nav>
            <ol className="lib-parts">
              {item.components.map(part=><li key={part.id}>
                <a className="line" href={root + "/" + part.id}>{part.title}</a>
                {part.role !== part.title && <p>{part.role}</p>}
                <p>{part.contract}</p>
                {part.machines.length > 0 && <div className="lib-children">
                  <span>Machines</span>
                  {part.machines.map(child=><a className="line" key={child.id} href={root + "/" + child.id}>{child.title}</a>)}
                </div>}
              </li>)}
            </ol>
            <h3>Storage</h3><p>{item.composition.storage}</p>
            <h3>Failure isolation</h3><p>{item.composition.failure}</p>
          </section>}
          <section id="chart">
            <h2>Statechart</h2>
            <p>Start in <strong>{item.initial}</strong>. Select an event to read its guard and action. <a className="line" href={data.replay}>Try the interactive statechart</a>.</p>
            <figure className="lib-graph">
              {groups.map(({state,edges}) =>
                <div className="lib-branch" key={state}>
                  <div className="lib-state">{state}</div>
                  <div>
                    {edges.map(({event,to,href,terminal}) =>
                      <a className="lib-edge" href={href} key={event}>
                        <span>{event}</span><i aria-hidden="true">{to === state ? "↺" : "→"}</i>
                        <strong className={terminal ? "lib-end" : ""}>{to}</strong>
                      </a>)}
                  </div>
                </div>)}
              <figcaption>Terminal states · {data.terminals}</figcaption>
            </figure>
          </section>
          <section id="scenarios">
            <h2>Example scenarios</h2>
            {data.scenarios.map((scenario,i) =>
              <details key={scenario.name} open={scenario.open}>
                <summary id={"scenario-" + i}>{scenario.name}</summary>
                <ol className="lib-trace">
                  <li><b>{item.initial}</b></li>
                  {scenario.path.map(({state,event},j) =>
                    <li key={j}><span>{event}</span><b>{state}</b></li>)}
                </ol>
                <p>{scenario.expect}</p>
                <nav aria-label="Scenario tools">
                  <a className="line" href={scenario.lab}>Edit chart in Blood</a>
                  <a className="line" href={scenario.replay}>Step through</a>
                  <a className="line" href={scenario.brief}>Agent brief (JSON)</a>
                </nav>
              </details>)}
          </section>
          <section id="transitions">
            <h2>Transition rules</h2>
            <table>
              <thead><tr><th>State and event</th><th>Guard</th><th>Next state and action</th></tr></thead>
              <tbody>
                {data.transitions.map(({from,event,guard,to,action},i) =>
                  <tr key={i} id={"edge-" + i}>
                    <th scope="row"><strong>{from}</strong><br />{event}</th>
                    <td><span aria-hidden="true">Guard</span>{guard}</td>
                    <td><span aria-hidden="true">Next state and action</span><strong>{to}</strong><br />{action}</td>
                  </tr>)}
              </tbody>
            </table>
          </section>
          <section id="blood">
            <h2>Blood reference</h2>
            <p>{item.scope}</p>
            {data.hasOfbizIndex && <p><a className="line" href="/statecharts/catalogue/ofbiz">Search the OFBiz status and rule index</a> or <a className="line" href="/catalogue/v1/ofbiz.json">download the source data</a>.</p>}
            {data.binding && <details>
              <summary>{item.pagination ? "PageRule input" : item.waiter ? "WaitRule input" : "OperationRule input"}</summary>
              <pre tabIndex={0}><code>{data.binding}</code></pre>
            </details>}
            <p><a className="line" href={source + reference.file}>{reference.symbol}</a> in <code>{reference.file}</code></p>
            <p>{reference.scope}</p>
            {item.support && <details>
              <summary>Shared Blood receipt journal</summary>
              <pre tabIndex={0}><code>{item.support.code}</code></pre>
            </details>}
            {item.excerpt && <details>
              <summary>{item.evidence === "Simulation" ? "Event handler" : data.binding ? "Shared Blood implementation" : "Transition code and test"}</summary>
              <pre tabIndex={0}><code>{item.excerpt}</code></pre>
            </details>}
            <p>Run the <a className="line" href={source + reference.test}>reference test</a> from the Flatline checkout.</p>
            <pre tabIndex={0}><code>{reference.command}</code></pre>
            {item.durability && <details>
              <summary>SQLite restart test</summary>
              <p>{item.durability.scope}</p>
              <pre tabIndex={0}><code>{item.durability.command}</code></pre>
              <pre tabIndex={0}><code>{item.durability.excerpt}</code></pre>
            </details>}
            <h3>Implementation checks</h3>
            <ul>{item.guidance.map(line => <li key={line}>{line}</li>)}</ul>
            <p>Flatline {item.flatline} · Blood {item.blood} (pre-alpha)</p>
          </section>
        </div>
        <aside>
          <section>
            <h2>Developer guides</h2>
            <nav aria-label="Developer guides">{data.guides.map(link =>
              <a key={link.href} href={link.href}>{link.title}</a>)}</nav>
          </section>
          {item.usedBy.length > 0 && <section>
            <h2>Used by</h2>
            <nav aria-label="Parent references">{item.usedBy.map(w =>
              <a key={w.id} href={root + "/" + w.id}>{w.title + " · " + w.level}</a>)}</nav>
          </section>}
          {item.source && <section id="specification">
            <h2>Specification</h2>
            <p><a className="line" href={item.source.url}>{item.source.publisher + " · " + item.source.title}</a></p>
            <p><strong>{item.source.section}</strong></p>
            <p>{item.source.rule}</p>
            <h3>Scope</h3>
            <p>{item.source.boundary}</p>
          </section>}
          <section>
            <h2>Business rule</h2>
            <p>{item.invariant}</p>
            <h3>Ownership</h3>
            <p>{item.owner}</p>
            <h3>Identity and ordering</h3>
            <p>{item.identity}</p>
            <h3>Recovery</h3>
            <p>{item.recovery}</p>
          </section>
          <section>
            <h2>Use with an agent</h2>
            <p>Open a scenario and give its brief to your agent. Ask which action the test prevents and what evidence would allow it.</p>
            <pre tabIndex={0}><code>{"flatline --json catalogue show " + item.id}</code></pre>
            <nav aria-label="Workflow sections">
              <a href="#scenarios">Example scenarios</a>
              <a href="#transitions">Transition rules</a>
              <a href="#blood">Blood reference and tests</a>
            </nav>
          </section>
          <section>
            <h2>Related workflows</h2>
            <nav aria-label="Related workflows">{item.related.map(w =>
              <a key={w.id} href={root + "/" + w.id}>{w.title}</a>)}</nav>
          </section>
        </aside>
      </div>
    </article>
  );
}
