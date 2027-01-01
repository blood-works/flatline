// Short identifiers are globally unique across this collection. Use lower-kebab-case.
// Each observation has a precise factual predicate and a named end state.
// Only the FIRST transition's ending unlocks the next step. All other
// outcomes are distinct stops unless they explicitly share that same ending.
export type DbCheck = [
  slug: string, title: string, url: string, section: string, recovery: string,
  ...branches: [event: string, predicate: string, end: string][]
];
export type DbWorkflow = [
  slug: string, title: string, handoff: string, recovery: string,
  ...checks: DbCheck[]
];
export type DbSystem = {
  slug: string;
  title: string;
  engine: string;
  edition: string;
  publisher: string;
  summary: string;
  storage: string;
  recovery: string;
  workflows: DbWorkflow[];
};
