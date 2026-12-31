import { Link } from "vessel-react";
import { Icon } from "../src/features/site/Icon";
import { Artwork, MotionPage, PauseAnimations } from "../src/features/site/Motion";
import { FlowSections } from "../src/features/flows/FlowSections";
import { PaymentReceipt } from "../src/features/site/PaymentReceipt";
import { HomeRun, HomeSimulation } from "../src/features/reliability/HomeRun";
import "./home.css";

export const prerender = true;
export default function HomePage() {
  return (
    <MotionPage page="index">
      <title>Flatline | State machines and durable workflows for Blood</title>
      <meta
        name="description"
        content="Flatline is a native Blood library for state machines and durable workflows. Trace and test recovery rules with your coding agent and resume work after a crash."
      />
      <section className="start">
        <div className="size">
          <div className="headline">
            <h1>
              State machines and <br />
              durable workflows <br />
              for Blood.
            </h1>
            <p>
              We build faster because AI coding agents can trace and test our Blood code. Flatline is a
              native library that records each step so your app can recover after a crash without charging
              a customer twice.
            </p>
            <div className="links">
              <Link className="action" href="/statecharts">
                View statecharts <Icon name="arrow-right" />
              </Link>
              <Link className="quiet" href="/why">
                Why we chose Blood <Icon name="arrow-right" />
              </Link>
            </div>
          </div>
          <div className="sculpture">
            <Artwork kind="river" />
          </div>
          <PauseAnimations />
        </div>
      </section>
      <HomeSimulation>
        <FlowSections embedded />
        <div className="size allFlows">
          <Link className="wideLink" href="/statecharts">
            Explore all seven statecharts <Icon name="arrow-right" />
          </Link>
        </div>
        <section className="evidence">
          <div className="size proof">
            <div className="row">
              <div>
                <h2>Performance and recovery</h2>
              </div>
              <Link className="wideLink" href="/performance">
                See all results <Icon name="arrow-right" />
              </Link>
            </div>
            <div className="figures">
              <Link href="/performance#native">
                <div className="number">
                  2.222 <span>µs</span>
                </div>
                <p>
                  Median time to initialise a workflow, apply one event, claim an activity and record
                  completion in memory.
                </p>
                <span className="base">50 samples on Apple M5 Pro</span>
              </Link>
              <Link href="/performance#storage">
                <div className="number">
                  15 <span>/ 15</span>
                </div>
                <p>
                  All 15 runs finished with no outstanding work across memory, SQLite on disk and SQLite on
                  a simulated file system.
                </p>
                <span className="base">5 seeds per store</span>
              </Link>
              <Link href="/performance#storage">
                <div className="number">
                  20 <span>cuts</span>
                </div>
                <p>
                  SQLite reopened after every simulated disk interruption. The runs recorded no duplicate
                  executions.
                </p>
                <span className="base">Simulated power loss in SimFs</span>
              </Link>
            </div>
            <HomeRun />
          </div>
        </section>
      </HomeSimulation>
      <section className="build size work" id="payment" aria-labelledby="payment-title">
        <div className="prose">
          <h2 id="payment-title">Did the payment go through?</h2>
          <p>
            In the local demo, a worker crashes before it records the result. Flatline blocks a retry. You
            use the original request key to confirm the payment and ship the order without charging twice.
          </p>
          <div className="links">
            <Link className="action" href="/docs#demo">
              Open demo guide <Icon name="book-open" />
            </Link>
            <Link className="wideLink" href="/docs/agents#inspect">
              Trace with AI <Icon name="arrow-right" />
            </Link>
          </div>
          <small>Flatline 0.1.0 · Blood 0.0.28 (pre-alpha)</small>
        </div>
        <PaymentReceipt />
      </section>
      <section className="help work">
        <div className="size">
          <div className="prose">
            <h2>Sponsor recovery testing.</h2>
            <p>
              Fund a public record of how Flatline recovers the same interrupted order on SQLite and
              PostgreSQL with each new Blood release.
            </p>
            <Link href="/sponsor" className="action">
              Explore sponsorship <Icon name="arrow-right" />
            </Link>
          </div>
          <div className="stack">
            <Artwork kind="stack" />
          </div>
        </div>
      </section>
    </MotionPage>
  );
}
