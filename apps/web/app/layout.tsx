import type { ReactNode } from "react";
import "../src/styles/tokens.css";
import "../src/styles/global.css";
import "./layout.css";

// Keep the shared layout HTML-only so a direct visit to a guide or the
// measurements never downloads React. Only interactive pages hydrate.
export default function RootLayout({ children }: { children: ReactNode }) {
  const repository = "https://github.com/blood-works/flatline";
  return (
    <>
      <meta name="theme-color" content="#16191e" />
      <a href="#main-content" className="skip">
        Skip to content
      </a>
      <header className="masthead">
        <nav className="size" aria-label="Primary">
          <a className="word" href="/" rel="home">
            <span className="mark" aria-hidden="true" />
            Flatline
          </a>
          <details className="mobileMenu">
            <summary aria-controls="primary-links">Menu</summary>
          </details>
          <div className="menu" id="primary-links">
            <a href="/why">Why</a>
            <a href="/statecharts">Statecharts</a>
            <a href="/reliability">Live simulations</a>
            <a href="/performance">Performance</a>
            <a href="/docs">Developers</a>
            <a href="/academy">Academy</a>
            <a href="/sponsor">Sponsorship</a>
          </div>
          <a className="git" href={repository}>
            GitHub <span className="external" aria-hidden="true" />
          </a>
        </nav>
      </header>
      <main id="main-content">{children}</main>
      <footer className="site-footer">
        <div className="size row">
          <a className="word" href="/" rel="home">
            <span className="mark" aria-hidden="true" />
            Flatline
          </a>
          <div>Open source software by Blood Works</div>
          <a href="/connect?view=signup">Free MCP access</a>
          <a href="/llms.txt">Agent index</a>
          <a href={repository}>
            View source <span className="external" aria-hidden="true" />
          </a>
          <a href="/sponsor">
            Support maintenance <span className="forward" aria-hidden="true" />
          </a>
        </div>
      </footer>
    </>
  );
}
