export const prerender = true;

function PaymentPath() {
  return (
    <figure className="payment-plate">
      <figcaption>
        <span className="guide-legend">Payment recovery</span>
        <span>Attempt 1</span>
      </figcaption>
      <div className="payment-path" aria-hidden="true">
        <img src="/guide/charge.svg" alt="" width="72" height="60" />
        <div className="payment-wire" />
        <img src="/guide/unknown.svg" alt="" width="72" height="60" />
        <div className="payment-wire after-check" />
        <img src="/guide/verified.svg" alt="" width="72" height="60" />
      </div>
      <div className="payment-labels">
        <span>Charge requested</span>
        <span>Outcome unknown</span>
        <span>Capture verified</span>
      </div>
      <p>Flatline holds the charge until you verify the result against the original request.</p>
    </figure>
  );
}

export default function DocsIndexPage() {
  const demoSource = "https://github.com/blood-works/flatline/blob/main/examples/demo";
  const startDemo = `unset FLATLINE_PG_URL FLATLINE_SQLITE_PATH
blood pkg fetch
blood --frozen run flatline.example.demo.main -- --port 8080 --seed-demo`;

  const paymentTransition = `.PaymentOutcomeUnknown { idempotency_key } => {
    if s.phase != OrderPhase.Charging {
        return flatline.state.ignore(s.clone(), "unexpected PaymentOutcomeUnknown")
    }
    let next = s.clone()
    next.unknown_charge_key = idempotency_key.clone()
    flatline.state.accept_quiet(move next)
}`;

  return (
    <div className="size recovery">
      <title>Developer guide | Flatline</title>
      <meta
        name="description"
        content="Run the native Flatline demo, inspect an interrupted charge and verify the payment against its original request before continuing."
      />
      <nav aria-label="Guide contents" className="guide-index">
        <strong className="guide-legend">On this page</strong>
        <a href="#demo">Run the native demo</a>
        <a href="#unknown">Inspect the interruption</a>
        <a href="#decision">Verify the payment</a>
        <a href="#audit">Check the audit log</a>
        <div className="small">Flatline 0.1.0<br />Blood 0.0.28</div>
      </nav>
      <article>
        <h1>Recover an interrupted payment</h1>
        <p className="guide-lead">
          A worker crashes before it records the result of a charge. Compare two local orders and
          use the original payment key to resolve the interrupted one without charging twice.
        </p>
        <PaymentPath />
        <section id="demo">
          <h2>Run the native demo</h2>
          <p>
            Use <a href="/docs/quickstart#prerequisites">Blood 0.0.28 and Clang 16 or newer</a>. From
            the <a href="https://github.com/blood-works/flatline">Flatline repository</a> root,
            run these commands in a fresh shell. Clearing the two store settings gives you an
            empty SQLite database in memory.
          </p>
          <pre className="cmd" tabIndex={0} aria-label="Start the local demo"><code>{startDemo}</code></pre>
          <p>
            Leave the process running and open the control room at{" "}
            <a href="http://127.0.0.1:8080/">127.0.0.1:8080</a>. The{" "}
            <a href={`${demoSource}/server.blood#L225-L242`}>demo executor</a> simulates a crash
            on the first charge attempt. No money changes hands.
          </p>
          <table>
            <caption>Expected results before reconciliation</caption>
            <thead>
              <tr>
                <th scope="col">Workflow</th>
                <th scope="col">Order phase</th>
                <th scope="col">Payment activity</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row"><code>order:demo-ok-1</code></th>
                <td>Completed</td>
                <td>Succeeded</td>
              </tr>
              <tr>
                <th scope="row"><code>order:demo-crash-1</code></th>
                <td>Charging</td>
                <td><strong>Unknown<wbr />Outcome</strong></td>
              </tr>
            </tbody>
          </table>
        </section>
        <section id="unknown">
          <h2>Inspect the interruption</h2>
          <p>
            Select <code>order:demo-crash-1</code>. Under <strong>Activity Intents</strong>,
            find <code>charge_payment</code>. The attempt count stays at 1, with zero retries.
            Match its idempotency key to <code>unknown_charge_key</code> in the decoded order state.
          </p>
          <p>
            The order stays in <code>Charging</code> because the worker could not establish the
            result. The <a href="/docs/architecture#safety-invariants">state machine</a> records the
            key and calls <code>accept_quiet</code>, which updates the state without issuing
            another payment command.
          </p>
          <figure>
            <figcaption>
              <a href={`${demoSource}/workflow.blood#L313-L320`}>examples/demo/workflow.blood</a>
              <span>Lines 313–320</span>
            </figcaption>
            <pre className="cmd" tabIndex={0} aria-label="Blood transition for an unknown payment outcome">
              <code>{paymentTransition}</code>
            </pre>
          </figure>
          <p>
            To trace this decision through the code, <a href="/docs/agents#inspect">ask your coding
            agent to find the recovery tests</a> using Blood’s built-in tools.
          </p>
        </section>
        <section id="decision">
          <h2>Verify the payment</h2>
          <p>
            Before resolving a charge, look up the original request with the provider using its
            idempotency key. Check the merchant account, amount and payment reference.{" "}
            <strong>If the evidence is inconclusive, leave the charge unresolved.</strong> A timeout
            alone cannot tell you whether the provider took payment.
          </p>
          <dl>
            <dt>Confirm Succeeded</dt>
            <dd>The provider confirms capture. Record its payment ID so the workflow can continue to shipping.</dd>
            <dt>Confirm Not Executed</dt>
            <dd>The provider confirms the request never ran. The activity returns to <code>Pending</code> and can run again.</dd>
            <dt>Confirm Failed</dt>
            <dd>The provider confirms a definitive failure. Record the reason so the order can release its inventory reservation.</dd>
          </dl>
          <p>
            For this local exercise, assume the provider confirmed capture. Under{" "}
            <strong>Parked UnknownOutcome Intents</strong>, match the key for <code>order:demo-crash-1</code> and
            choose <strong>Confirm Succeeded</strong>. The{" "}
            <a href={`${demoSource}/ui.blood#L878-L886`}>demo control room</a> supplies a simulated payment ID.
          </p>
        </section>
        <section id="audit">
          <h2>Check the audit log</h2>
          <p>
            Reopen the order and find <code>ActivityReconciled</code> in the audit log for the same
            key. Check that <code>charge_payment</code> succeeded on attempt 1. Once shipping finishes,
            the order should read <code>Completed</code> and the payment ID should be{" "}
            <code>pay-reconciled-demo-crash-1</code>.
          </p>
          <p>
            Stop the demo with <kbd>Ctrl</kbd> + <kbd>C</kbd> to discard the in-memory database.
            The <a href={`${demoSource}/demo_tests.blood#L251-L340`}>reconciliation test</a> checks
            the same recovery path with a separate order and asserts that the unresolved charge key clears.
          </p>
          <p className="small">
            Blood 0.0.28 is pre-alpha. Its cryptography and TLS bindings remain unaudited. Keep this exercise local.
          </p>
        </section>
      </article>
    </div>
  );
}
