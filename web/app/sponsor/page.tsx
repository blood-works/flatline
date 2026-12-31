import { PortalApp } from "../../src/components/PortalApp";
import { Icon } from "../../src/components/Icon";
import { Artwork, MotionPage, PauseAnimations } from "../../src/features/site/Motion";
import "./sponsor.css";

export const prerender = true;
export default function SponsorPage() {
  return (
    <MotionPage page="sponsor">
      <PortalApp />
      <link rel="alternate" type="text/markdown" href="/markdown/sponsor" />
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
              recovery tests
            </h1>
            <p>
              Fund a public test suite that shows how SQLite and PostgreSQL recover the same
              interrupted order across Blood releases.
            </p>
            <div className="links">
              <a className="action" href="/maintenance.txt" download>
                Download brief <Icon name="download" />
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
            <h2>Can a crash cause a double reservation?</h2>
            <p>
              A warehouse reserves three parts for a repair centre. The worker crashes before recording
              the reply. We want to test whether a replacement worker can recover that order
              without reserving the parts again.
            </p>
          </div>
          <div className="deliver">
            <h3>Test plan</h3>
            <dl>
              <div>
                <dt>Databases</dt>
                <dd>File-backed SQLite and PostgreSQL 16, before and after each Blood upgrade.</dd>
              </div>
              <div>
                <dt>Failure</dt>
                <dd>Stop the first worker after the warehouse accepts the order. Let a second worker take over.</dd>
              </div>
              <div>
                <dt>Pass condition</dt>
                <dd>The first worker can’t overwrite the new state. The second checks the receipt before
                  continuing. The warehouse log shows one reservation.</dd>
              </div>
              <div>
                <dt>Public record</dt>
                <dd>Commands, versions, seeds and traces for every run, including failures.</dd>
              </div>
            </dl>
          </div>
        </section>
        <section className="existing">
          <h2>What we’ve tested</h2>
          <div>
            <p>
              We interrupted SQLite 20 times as it closed on a simulated file system.{" "}
              <a className="line" href="/performance#storage">All five runs</a> finished with no duplicate executions.
              Physical power loss and the equivalent PostgreSQL test remain open.
            </p>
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
              Tell us which failure you want to reproduce and what evidence your team needs.
              GitHub issues are public. Leave out financial terms, credentials and private logs.
            </p>
            <a className="action" href="https://github.com/blood-works/flatline/issues">
              Discuss a test on GitHub <Icon name="arrow-up-right" />
            </a>
          </div>
        </div>
      </section>
    </MotionPage>
  );
}
