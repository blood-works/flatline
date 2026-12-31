import { PortalApp } from "../../src/components/PortalApp";
import { paymentBrief } from "../../src/content/flowLinks";
import { FlowSections } from "../../src/features/flows/FlowSections";
import { Icon } from "../../src/components/Icon";
import "./statecharts.css";

export const prerender = true;
export default function StatechartsPage() {
  return (
    <div className="statecharts">
      <PortalApp />
      <link rel="preload" as="image" href="/statecharts.svg" fetchPriority="high" />
      <link rel="alternate" type="text/markdown" href="/markdown/statecharts" />
      <title>Statecharts for fault-tolerant systems | Flatline</title>
      <meta
        name="description"
        content="Give your AI agents recovery rules and test cases from Flatline statecharts. See how seven workflows handle outages, duplicate messages and missing replies."
      />
      <header className="chartHero">
        <div className="size">
          <div>
            <h1>Give your AI agents the context to build <span>fault-tolerant</span> systems.</h1>
            <p>
              A bank debits an account, but its reply never arrives. Flatline statecharts
              give your agent the recovery rules and test cases to prevent a second debit.
            </p>
            <div className="links">
              <a className="action" href="/statecharts/catalogue">
                Browse statecharts <Icon name="arrow-right" />
              </a>
              <a
                className="wideLink"
                href={paymentBrief}
                download="payment-recovery.brief.json"
                aria-label="Download a sample brief for AI agents about payment recovery (JSON)"
              >
                Sample brief <Icon name="download" />
              </a>
            </div>
          </div>
          <picture>
            <source media="(prefers-reduced-motion: no-preference)" srcSet="/statecharts.svg#play" />
            <img fetchPriority="high" src="/statecharts.svg" alt="" width="900" height="520" />
          </picture>
        </div>
      </header>
      <FlowSections />
    </div>
  );
}
