export type LiveService = {
  project: string;
  environment: string;
  id: string;
  region: string;
  uptime: number;
  memoryMiB: number | null;
};
export type Checks = {
  since: number;
  at: number;
  ok: boolean;
  successes: number;
  failures: number;
  skipped: number;
  latencyMs: number;
};
export type DeploymentInfo = {
  portal: LiveService;
  relay: LiveService;
  at: number;
  checks: Checks | null;
};
