// Keep the tuple order identical to the columns in the transition table.
export type Edge = [from: string, event: string, guard: string, to: string, action: string];
export type Scenario = {
  name: string;
  events: string[]; // Event names in order, starting at initial. Unique per source state.
  end: string;
  expect: string; // Include expected and forbidden effects, not just the final state.
};
export type Authority = {
  publisher: string;
  title: string;
  url: string;
  section: string;
  rule: string;
  boundary: string;
};
export type OperationRule = {
  operation: string;
  publication: string;
  required: string[];
  token: string;
  success: string;
  receipts: string[];
  errors: string[];
  tracking: boolean;
  status: string;
  values: string[];
};
export type WaitRule = {
  id: string;
  name: string;
  service: string;
  operation: string;
  publication: string;
  minDelay: number;
  maxDelay: number;
  acceptors: {
    state: "success" | "failure" | "retry";
    kind: "output" | "errorType" | "success";
    path: string;
    comparator: string;
    expected: string;
  }[];
};
export type PageRule = {
  id:string; publication:string; required:string[]; inputToken:string; outputToken:string;
  items:string; mandatory:boolean; pageSize:string; partial:string[];
};
export type Workflow = {
  lifecycle?: {
    repo:string; version:string; sha:string; model:string;
    limits:Record<string,string>; aliases:string[];
    openEnded:boolean;
  };
  pagination?: PageRule;
  waiter?: WaitRule;
  composition?: {
    level: "Workflow" | "System";
    components: { id:string; role:string; contract:string }[];
    storage:string;
    failure:string;
  };
  source?: Authority;
  contract?: OperationRule;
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
