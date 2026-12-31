import { readPortal } from "../../../services/http.ts";
import type { DeploymentInfo } from "../deployment";
import type { Audit } from "../history";
import type { Frame } from "../types";

export async function readSamples(since: number, signal: AbortSignal): Promise<Frame[]> {
  const response = await readPortal(since ? `/api/reliability?since=${since}` : "/api/reliability", signal, 3500);
  const { frames } = await response.json();
  if (!Array.isArray(frames) || !frames.length) throw new Error("Empty feed");
  return frames;
}

export async function readDeployment(signal: AbortSignal): Promise<DeploymentInfo | null> {
  const response = await readPortal("/api/deployment", signal, 3500);
  return response.json();
}

export function historyPath(before: number) {
  return before ? `/api/history?before=${before}` as const : "/api/history";
}

export async function readAudit(before: number, signal: AbortSignal): Promise<Audit | null> {
  const response = await readPortal(historyPath(before), signal, 4000);
  return response.json();
}
