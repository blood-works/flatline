import type { ReactNode } from "react";
import "../src/styles/tokens.css";
import "../src/styles/global.css";
import "./layout.css";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <div className="site-shell">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <header className="site-topbar">
        <div className="site-nav-inner">
          <a href="/" className="site-brand">
            <span className="site-brand-mark" aria-hidden="true">
              F
            </span>
            <span>FLATLINE</span>
            <span className="site-brand-tag">v0.1.0 · Blood 0.0.28</span>
          </a>
          <nav className="site-links" aria-label="Primary">
            <a href="/" className="site-nav-link">
              Battlefield
            </a>
            <a href="/docs" className="site-nav-link">
              Docs
            </a>
            <a href="/docs/api-reference" className="site-nav-link">
              API
            </a>
            <a href="/llms.txt" className="site-nav-link">
              llms.txt
            </a>
          </nav>
        </div>
      </header>
      <main id="main-content" className="site-main">
        {children}
      </main>
      <footer className="site-footer">
        <div className="site-footer-inner">
          <span>Flatline · Crash-resilient durable workflows in Blood 0.0.28</span>
          <span>Pre-alpha toolchain caution · TLS termination via proxy</span>
        </div>
      </footer>
    </div>
  );
}
