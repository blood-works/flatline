export interface DocCodeExample {
  label: string;
  language: string;
  code: string;
  source?: string;
  declaration?: boolean;
}

export interface DocTable {
  caption: string;
  columns: readonly string[];
  rows: readonly (readonly string[])[];
}

// Each row is an independent path. A branch shares its first node with other rows.
export interface Diagram {
  caption: string;
  paths: readonly (readonly string[])[];
  payment?: boolean;
}

export interface DocSection {
  id: string;
  heading: string;
  paragraphs: readonly string[];
  // An obligation for the coding agent, never a precomputed verdict.
  guarantee?: {
    given: string;
    required: string;
    forbidden: string;
    excludes: string;
  };
  bullets?: readonly string[];
  diagram?: Diagram;
  code?: DocCodeExample;
  examples?: readonly DocCodeExample[];
  table?: DocTable;
  callout?: {
    tone: "info" | "warn" | "ok";
    title: string;
    body: string;
  };
}

export interface DocPage {
  slug: string;
  title: string;
  shortTitle: string;
  summary: string;
  diagram?: Diagram;
  sections: readonly DocSection[];
}

export function shell(label: string, code: string): DocCodeExample {
  return { label, code, language: "sh" };
}

export function test(label: string, file: string, filter = ""): DocCodeExample {
  return shell(label, `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test ${file}${filter ? ` -k '${filter}'` : ""}`);
}

export const repo = "https://github.com/blood-works/flatline";
export const compatibility = {
  flatline: "0.1.1",
  blood: "0.0.28",
  stable: false,
  policy: "Flatline’s 0.x API can change. We aim to release Flatline 1.0.0 alongside Blood 1.0.0 once Blood is stable and Flatline passes its own API, upgrade and crash recovery checks.",
} as const;
export const version = `Flatline ${compatibility.flatline} · Blood ${compatibility.blood} (pre-alpha)`;
export const releaseGuidance = `Flatline ${compatibility.flatline} targets Blood ${compatibility.blood}. ${compatibility.policy} Use the compiler pinned in workspace.blood and verify each new pairing before claiming support.`;
