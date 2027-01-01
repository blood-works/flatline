import type { ReactNode } from "react";
import "../../src/features/docs/DocsShell.css";
import "../../src/features/docs/DocsProse.css";

export default function DocsLayout({ children }: { children: ReactNode }) {
  return <div className="docs">{children}</div>;
}
