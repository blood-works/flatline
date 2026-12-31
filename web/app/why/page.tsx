import "./why.css";

export const prerender = true;

export default function WhyPage() {
  return (
    <div className="why">
      <meta name="markdown" content="/markdown/why" />
      <title>Why we chose Blood and built Flatline</title>
      <meta
        name="description"
        content="Why we chose Blood for agentic engineering and built Flatline to bring durable workflows and state machines to mission-critical applications."
      />
      <section className="whyHero">
        <div className="size">
          <h1>Why we chose Blood and built Flatline</h1>
          <p>
            We wanted coding agents to follow a rule through an entire codebase. We also needed to
            know what would happen to a customer’s money if the program stopped halfway through a payment.
          </p>
          <img fetchPriority="high" src="/why.svg" width="900" height="560" alt="" />
        </div>
      </section>

      <section id="blood" className="size whySection">
        <div className="whyPair">
          <div>
            <h2>Before an agent changes a retry rule</h2>
            <p>
              Ask it to find every caller of <code>reconcile_intent</code>. A text search can miss
              a reference or turn up an unrelated function with the same name. Blood lets the agent
              ask the compiler directly.
            </p>
            <p>
              The agent can then check which callers handle an uncertain payment and run the test
              that stops a second worker from charging twice.
            </p>
            <a className="wideLink" href="/docs/agents#inspect">
              Trace the rule in Flatline <span className="forward" aria-hidden="true" />
            </a>
          </div>
          <figure className="whyQuery">
            <figcaption>Find the callers</figcaption>
            <pre><code>blood --frozen --json show --callers flatline.workflow.reconcile_intent</code></pre>
            <p>Run this in the Flatline checkout. The agent can use the JSON result to find the
              code that depends on this decision.</p>
          </figure>
        </div>
        <div className="whyNative">
          <h3>Why we use Blood for the application too</h3>
          <p>
            We wanted native code with Rust-style ownership, inferred lifetimes and no garbage collector.
            Between edits, Blood reuses compiler results and skips tests a change cannot affect.
          </p>
          <p>
            On an Apple M5 Pro, Flatline replayed five events in memory in a median of 59.03 ns
            over 50 samples with Blood 0.0.28. The{" "}
            <a className="line" href="/performance#native">benchmark</a> excludes storage and network calls.
          </p>
          <p className="small">
            Blood is pre-alpha. Review the{" "}
            <a className="line" href="https://github.com/anomalyco/blood-benchmarks">language benchmarks</a>{" "}
            and the{" "}
            <a className="line" href="https://github.com/anomalyco/blood/blob/dev/.github/SECURITY.md">known gaps in ownership checks</a>.
          </p>
        </div>
      </section>

      <section className="whyRecovery" id="workflows">
        <div className="size whySection">
          <div className="whyPair">
            <h2>When is a retry safe?</h2>
            <div>
              <p>
                Before contacting the bank, the worker saves the intended charge and its request key in
                SQLite or PostgreSQL. If the worker crashes, the next decision depends on what the bank received.
              </p>
            </div>
          </div>
          <dl className="whyRoutes">
            <div>
              <dt>The request never left</dt>
              <dd>
                A known failure before dispatch can be retried on schedule. The same rule lets an{" "}
                <a className="line" href="/statecharts#enrichment">AI enrichment job</a>{" "}
                resume after an outage without asking a reviewer to approve the same document again.
              </dd>
            </div>
            <div>
              <dt>The reply never arrived</dt>
              <dd>
                Flatline records <code>UnknownOutcome</code>. An operator uses the original key to{" "}
                <a className="line" href="/docs/payment-recovery#unknown">check the payment</a>.
                If it succeeded, the order can ship. A retry requires evidence that the bank never charged the customer.
              </dd>
            </div>
          </dl>
        </div>
      </section>

      <section className="whyMachine" id="state-machines">
        <div className="size whySection whyPair">
          <div>
            <h2>One delivery, two receipts</h2>
            <p>
              A state machine puts the rules for what can happen next in one place. We built Flatline as a
              Blood library so you can use those rules in a desktop app or a distributed service without
              running a separate workflow server.
            </p>
            <p>
              A warehouse sends the same receipt twice. The order accepts the first copy while it waits
              for stock. Once the order resumes, that receipt can no longer trigger a second pick.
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
