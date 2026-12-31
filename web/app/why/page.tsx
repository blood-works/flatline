import "./why.css";

export const prerender = true;

export default function WhyPage() {
  return (
    <div className="why">
      <title>Why we chose Blood and built Flatline</title>
      <meta
        name="description"
        content="Why we chose Blood for agentic engineering and built Flatline to bring durable workflows and state machines to mission-critical applications."
      />
      <section className="whyHero">
        <div className="size">
          <h1>Why we chose Blood and built Flatline.</h1>
          <p>
            Blood lets us build faster with AI coding agents. For mission-critical software, we also
            needed durable workflows. If a server crashes after taking payment, the order still has to
            ship without a second charge.
          </p>
          <div className="links">
            <a className="action" href="#blood">
              Why Blood? <span className="forward" aria-hidden="true" />
            </a>
            <a className="quiet" href="#workflows">
              Why Flatline? <span className="forward" aria-hidden="true" />
            </a>
          </div>
          <img src="/why.svg" width="900" height="560" alt="" />
        </div>
      </section>

      <section id="blood" className="size whySection">
        <div className="whyPair">
          <div>
            <h2>Why Blood works for agentic engineering</h2>
            <p>
              Our agents can ask Blood directly how the language works. The installed toolchain provides
              its own guides and a map of our code. An agent can look up a function’s inputs, the services
              it needs and every direct caller.
            </p>
            <p>
              In Flatline 0.1.0, one query finds seven places that call <code>reconcile_intent</code>.
              Four are tests. Before changing the retry policy, an agent can show us the test that catches
              a second worker trying to repeat a request after a crash.
            </p>
            <a className="wideLink" href="/docs/agents#inspect">
              Try it with your agent <span className="forward" aria-hidden="true" />
            </a>
          </div>
          <div className="whyRules">
            <div>
              <h3>A shorter wait between edits</h3>
              <p>
                Blood reuses earlier compiler results and skips tests a change cannot affect. That matters
                when an agent makes dozens of small edits and runs tests after each one.
              </p>
            </div>
            <div>
              <h3>Native code with Rust-style ownership</h3>
              <p>
                We wanted the native performance we look for in C and C++, with ownership and borrowing
                rules familiar to Rust developers. Blood infers lifetimes and runs without a garbage
                collector.
              </p>
              <p className="small">
                Blood is pre-alpha. Review the{" "}
                <a className="line" href="https://github.com/anomalyco/blood-benchmarks">
                  benchmarks
                </a>{" "}
                and the{" "}
                <a
                  className="line"
                  href="https://github.com/anomalyco/blood/blob/dev/.github/SECURITY.md"
                >
                  known gaps in ownership checks
                </a>
                .
              </p>
            </div>
          </div>
        </div>
        <div className="whyBench">
          <strong>
            59.03 <span>ns</span>
          </strong>
          <p>
            Median time for Flatline to replay five events in memory across 50 samples on an Apple M5 Pro
            with Blood 0.0.28. This excludes storage and network calls.
          </p>
          <a className="wideLink" href="/performance#native">
            Reproduce the benchmark <span className="forward" aria-hidden="true" />
          </a>
        </div>
      </section>

      <section className="whyRecovery" id="workflows">
        <div className="size whySection">
          <div className="whyPair">
            <h2>Why we needed durable workflows</h2>
            <div>
              <p>
                A bank accepts a payment. Our server crashes before it saves the reply. When it restarts,
                how does it know whether to charge the customer or ship the order?
              </p>
              <p>
                Flatline saves the intended charge and its unique request key in SQLite or PostgreSQL
                before a worker contacts the bank. A replacement worker can use that key to find out what
                happened.
              </p>
            </div>
          </div>
          <div className="whyRoutes">
            <div>
              <h3>When we know nothing was sent</h3>
              <p>
                A reviewer corrects a company name that AI extracted from a document. The enrichment
                service goes offline before the request leaves. A new worker picks up the saved approval
                and retries on schedule. The reviewer doesn’t have to start again.
              </p>
              <a className="wideLink" href="/statecharts#enrichment">
                Watch AI enrichment resume <span className="forward" aria-hidden="true" />
              </a>
            </div>
            <div>
              <h3>When the result is uncertain</h3>
              <p>
                Flatline records an <code>UnknownOutcome</code> for the interrupted charge. An operator
                checks the original request with the bank. If payment succeeded, the order can ship. A
                retry requires confirmation that the charge never ran.
              </p>
              <a className="wideLink" href="/docs#unknown">
                Reconcile a payment <span className="forward" aria-hidden="true" />
              </a>
            </div>
          </div>
        </div>
      </section>

      <section className="whyMachine" id="state-machines">
        <div className="size whySection whyPair">
          <div>
            <h2>Why we use state machines</h2>
            <p>
              A state machine puts the rules for what can happen next in one place. We built Flatline as a
              Blood library so you can use those rules in a desktop app or a distributed service without
              running a separate workflow server.
            </p>
            <p>
              Here the warehouse sends the same receipt twice. The state machine accepts it while the
              order is waiting for stock. Once the order resumes, it ignores the duplicate. The statechart
              shows exactly when to issue a pick request.
            </p>
            <a className="wideLink" href="/statecharts#stock">
              Follow the backorder <span className="forward" aria-hidden="true" />
            </a>
          </div>
          <figure className="whyOrder">
            <figcaption>
              Order W-1042 <span>2 filters requested</span>
            </figcaption>
            <ol>
              <li>
                <strong>Out of stock</strong>
                <span>Save the order and wait for a delivery.</span>
              </li>
              <li>
                <strong>5 filters arrive</strong>
                <span>Record receipt R-51 and resume the order.</span>
              </li>
              <li>
                <strong>R-51 arrives again</strong>
                <span>Ignore the duplicate. Stock stays at 5.</span>
              </li>
              <li>
                <strong>2 reserved, 3 available</strong>
                <span>Send one pick request to the warehouse.</span>
              </li>
            </ol>
          </figure>
        </div>
      </section>

      <section className="size whySection whyPair whyCheck" id="verification">
        <h2>How we test critical workflows</h2>
        <div>
          <p>
            We can give a coding agent a specific rule to test. Two copies of the same receipt should
            produce one pick request. With Blood’s <code>pkg/verify</code>, we can explore other event
            sequences in a finite model using the same transition code our application runs.
          </p>
          <p>
            For mission-critical systems we also need evidence of recovery. We simulate power loss as
            SQLite closes, reopen the database and check for duplicate executions. We publish the commands
            and results so you can repeat the tests.
          </p>
          <div className="links">
            <a className="action" href="/docs/agents">
              Guide for coding agents <span className="forward" aria-hidden="true" />
            </a>
            <a className="wideLink" href="/performance#storage">
              Inspect recovery tests <span className="forward" aria-hidden="true" />
            </a>
          </div>
          <p className="small">Flatline 0.1.0 targets Blood 0.0.28, which is still in pre-alpha.</p>
        </div>
      </section>
    </div>
  );
}
