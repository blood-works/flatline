import { PortalApp } from "../src/components/PortalApp";
import { Link } from "vessel-react";
import { Icon } from "../src/components/Icon";
import { Artwork, MotionPage, PauseAnimations } from "../src/features/site/Motion";
import { river } from "../src/features/site/river";
import { FlowSections } from "../src/features/flows/FlowSections";
import { PaymentReceipt } from "../src/features/site/PaymentReceipt";
import { HomeRun, HomeSimulation } from "../src/features/reliability/HomeRun";
import "./home.css";

export const prerender = true;
export default function HomePage() {
  return (
    <MotionPage page="index">
      <PortalApp />
      <link rel="alternate" type="text/markdown" href="/markdown/home" />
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
              Blood lets your coding agent find and test the rules behind an order.
              Flatline saves each step so a new worker can resume after a crash.
            </p>
            <div className="links">
              <Link className="action" href="/docs/agents">
                Build with an agent <Icon name="arrow-right" />
              </Link>
              <Link className="line" href="/why">
                Why Blood?
              </Link>
            </div>
          </div>
          <div className="sculpture">
            <Artwork kind="river" paint={river} />
          </div>
          <PauseAnimations />
        </div>
      </section>
      <HomeSimulation>
        <FlowSections embedded />
        <nav className="size allFlows" aria-label="More statecharts">
          <Link className="wideLink" href="/statecharts">
            See all seven examples <Icon name="arrow-right" />
          </Link>
          <Link className="line" href="/statecharts/catalogue">Search the catalogue</Link>
        </nav>
        <section className="evidence">
          <div className="size proof">
            <h2>Performance and recovery</h2>
            <HomeRun />
            <div className="benchRecord">
              <div>
                <h3>Local test results</h3>
                <Link className="wideLink" href="/performance">
                  Methods and raw data <Icon name="arrow-right" />
                </Link>
              </div>
              <dl>
                <div>
                  <dt>One workflow in memory <span>From initialisation to activity completion. Median of 50 samples on Apple M5 Pro.</span></dt>
                  <dd>2.222 µs</dd>
                </div>
                <div>
                  <dt>Runs with no work left <span>Five seeds each in memory, SQLite on disk and SQLite on SimFs</span></dt>
                  <dd>15 of 15</dd>
                </div>
                <div>
                  <dt>Simulated power cuts <span>SQLite reopened every time with no duplicate executions</span></dt>
                  <dd>20</dd>
                </div>
              </dl>
            </div>
          </div>
        </section>
      </HomeSimulation>
      <section className="build size work" id="payment" aria-labelledby="payment-title">
        <div className="prose">
          <h2 id="payment-title">Did the payment go through?</h2>
          <p>
            The bank took the payment, but the worker crashed before it saved the reply.
            Your agent can <Link className="line" href="/docs/agents#inspect">trace the rule</Link>{" "}
            that blocks a second charge while the shop waits for confirmation.
          </p>
          <div className="links">
            <Link className="action" href="/docs/payment-recovery#demo">
              How payment recovery works <Icon name="book-open" />
            </Link>
          </div>
          <small>Flatline 0.1.0 · Blood 0.0.28 (pre-alpha)</small>
        </div>
        <PaymentReceipt />
      </section>
      <section className="help work">
        <div className="size">
          <div className="prose">
            <h2>Sponsor recovery testing</h2>
            <p>
              Fund a public record of how Flatline recovers the same interrupted order on SQLite and
              PostgreSQL with each new Blood release.
            </p>
            <Link href="/sponsor" className="wideLink">
              Read the test plan <Icon name="arrow-right" />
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
