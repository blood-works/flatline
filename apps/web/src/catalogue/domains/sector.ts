import type { Workflow } from "../types.ts";

// Published IDs are part of the CLI contract. Preserve them across title edits.
export function sector(prefix: string, industry: string, cases: Record<string, Omit<Workflow, "id" | "industry">>): Workflow[] {
  return Object.entries(cases).map(([slug, row]) => ({
    id: prefix + "." + slug,
    industry,
    ...row,
  }));
}
