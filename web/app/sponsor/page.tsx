import { Icon } from "../../src/features/site/Icon";
import { Artwork, MotionPage, PauseAnimations } from "../../src/features/site/Motion";
import "./sponsor.css";

export const prerender = true;
export default function SponsorPage() {
  return (
    <MotionPage page="sponsor">
      <title>Support maintenance | Flatline</title>
      <meta
        name="description"
        content="Support reproducible Flatline recovery tests on SQLite and PostgreSQL. Read the proposed test matrix and download the sponsorship brief."
      />
      <section className="proposal">
        <div className="size">
          <div className="prose">
            <h1>
              Sponsor Flatline’s
              <br />
              recovery tests.
            </h1>
            <p>
              Fund a public test suite that shows how SQLite and PostgreSQL recover the same
              interrupted order across Blood releases.
            </p>
            <div className="links">
              <a className="action" href="/maintenance.txt" download>
                Download brief <Icon name="download" />
              </a>
              <a className="wideLink" href="#scope">
                Review the proposal <Icon name="arrow-right" />
              </a>
            </div>
          </div>
          <div className="stack">
            <Artwork kind="stack" />
          </div>
          <PauseAnimations />
        </div>
      </section>
      <div className="size">
        <section className="scope" id="scope">
          <div>
            <h2>
              One interrupted order.
              <br />
              Two databases.
            </h2>
            <p>
              A warehouse reserves three parts for a repair centre. The worker crashes before recording
              the reply. Can another worker take over without reserving the same parts twice?
            </p>
          </div>
          <div className="deliver">
            <article>
              <span className="stamp">01</span>
              <div>
                <h3>Reproduce the crash on both databases</h3>
                <p>
                  Use synthetic orders and competing workers on file-backed SQLite and PostgreSQL 16.
                  Repeat each run before and after a Blood upgrade.
                </p>
              </div>
            </article>
            <article>
              <span className="stamp">02</span>
              <div>
                <h3>Check the recovery decision</h3>
                <p>
                  Show that Flatline holds the uncertain request, rejects a stale worker’s update and
                  accepts evidence for the original reservation. Check for a second reservation in the
                  warehouse log.
                </p>
              </div>
            </article>
            <article>
              <span className="stamp">03</span>
              <div>
                <h3>Publish the results by version</h3>
                <p>
                  Give reviewers the commands, versions, seeds and traces to repeat each check. Record
                  failures and gaps alongside the passing tests.
                </p>
              </div>
            </article>
          </div>
        </section>
        <section className="scope existing">
          <div>
            <h2>What we’ve tested</h2>
          </div>
          <div>
            <p>
              We interrupted SQLite 20 times as it closed on a simulated file system. All five runs
              finished with no duplicate executions. We still need to test physical power loss and
              repeat the recovery scenario on PostgreSQL.
            </p>
            <a className="wideLink" href="/performance#storage">
              Inspect storage results <Icon name="arrow-right" />
            </a>
            <p className="small">
              Flatline 0.1.0 targets pre-alpha Blood 0.0.28. Its cryptography and TLS packages remain
              unaudited.
            </p>
          </div>
        </section>
      </div>
      <section className="contact">
        <div className="size">
          <h2>Discuss sponsorship</h2>
          <div>
            <p>
              Start a public discussion with the test you would support and the evidence you need. Keep
              financial terms, operational details, credentials and sensitive logs private.
            </p>
            <a className="action" href="https://github.com/blood-works/flatline/issues">
              Visit GitHub issues <Icon name="arrow-up-right" />
            </a>
          </div>
        </div>
      </section>
    </MotionPage>
  );
}
