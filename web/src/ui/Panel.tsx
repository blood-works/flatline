import type { ReactNode } from "react";
import "./Panel.css";

export interface PanelProps {
  title?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function Panel({ title, action, children, className }: PanelProps) {
  return (
    <section className={`fl-panel${className ? ` ${className}` : ""}`}>
      {(title || action) && (
        <header className="fl-panel-header">
          {title && <h2 className="fl-panel-title">{title}</h2>}
          {action}
        </header>
      )}
      <div className="fl-panel-body">{children}</div>
    </section>
  );
}
