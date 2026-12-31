// Keep the tuple order identical to the columns in the transition table.
export type Edge = [from: string, event: string, guard: string, to: string, action: string];
export type Scenario = {
  name: string;
  events: string[]; // Event names in order, starting at initial. Unique per source state.
  end: string;
  expect: string; // Include expected and forbidden effects, not just the final state.
};
export type Workflow = {
  id: string; // lower-case industry.slug
  title: string;
  industry: string; // e.g. Payments
  pattern: string; // e.g. Compensating saga
  summary: string;
  keywords: string; // space separated aliases
  owner: string;
  identity: string; // business and message identity
  invariant: string;
  recovery: string;
  initial: string;
  terminals: string[];
  edges: Edge[];
  scenarios: Scenario[]; // at least three traces
  // Runnable reference, with the precise scope of the example or adaptation.
  reference: {
    file: string; // repo relative
    symbol: string;
    test: string; // repo relative test file
    command: string;
    scope: string;
  };
};
