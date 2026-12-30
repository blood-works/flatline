import type { ReactNode } from "react";
import "./Badge.css";

export type BadgeTone = "neutral" | "cyan" | "ok" | "warn" | "danger" | "violet";

export interface BadgeProps {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
}

export function Badge({ tone, children, className }: BadgeProps) {
  return (
    <span className={`fl-badge fl-badge-${tone ?? "neutral"}${className ? ` ${className}` : ""}`}>
      {children}
    </span>
  );
}
