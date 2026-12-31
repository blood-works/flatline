import { readFileSync } from "node:fs";
import { privateDeploymentUrl, previewUrl, useRailwayPreview } from "./railway/config.server.ts";
import { feedResponse, fetchFeed, readFeed, record } from "./railway/feed.server.ts";
import type {
  Checks,
  LiveService,
  DeploymentInfo,
  ServiceNode,
} from "../features/reliability/deployment.ts";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const region = /^[a-z0-9-]{2,45}$/;
const integer = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const maxDeploymentBytes = 8 * 1024;
const nodeNames = new Set([
  "web-store",
  "marketplace",
  "trade",
  "flatline-erp",
  "manchester",
  "rotterdam",
  "leipzig",
  "payments",
  "dispatch",
  "bank-api",
  "carrier-api",
]);

// These four identifiers are supplied by Railway to each running container.
// Whitelist them individually. No project API token is needed in either service.
export function railwayService(): LiveService | null {
  const {
    RAILWAY_PROJECT_ID: project,
    RAILWAY_DEPLOYMENT_ID: id,
    RAILWAY_ENVIRONMENT_ID: environment,
    RAILWAY_REPLICA_REGION: where,
  } = process.env;
  if (
    !project ||
    !id ||
    !environment ||
    !where ||
    ![project, id, environment].every((v) => uuid.test(v)) ||
    !region.test(where)
  )
    return null;
  let memoryMiB = null;
  try {
    const bytes = Number(readFileSync("/sys/fs/cgroup/memory.current", "utf8"));
    if (integer(bytes)) memoryMiB = Math.round(bytes / 1048576);
  } catch {
    /* A runtime without cgroup v2 still reports elapsed process time. */
  }
  return { project, environment, id, region: where, uptime: Math.floor(process.uptime()), memoryMiB };
}

function readService(value: unknown, portal?: LiveService): LiveService {
  const s = record(value);
  if (
    typeof s.project !== "string" ||
    !uuid.test(s.project) ||
    typeof s.environment !== "string" ||
    !uuid.test(s.environment) ||
    typeof s.id !== "string" ||
    !uuid.test(s.id) ||
    (portal && (s.project !== portal.project || s.environment !== portal.environment ||
      s.id.toLowerCase() === portal.id.toLowerCase())) ||
    typeof s.region !== "string" ||
    !region.test(s.region) ||
    !integer(s.uptime) ||
    (s.memoryMiB !== null && !integer(s.memoryMiB))
  )
    throw Error("Unverified service");
  const { project, environment, id, region: where, uptime, memoryMiB } = s;
  return { project, environment, id, region: where, uptime, memoryMiB };
}

function readNodes(nodes: unknown, portal: LiveService, relay: LiveService): ServiceNode[] {
  if (!Array.isArray(nodes) || nodes.length > nodeNames.size) throw Error("Invalid service list");
  const names = new Set<string>();
  const ids = new Set<string>();
  return nodes.map((value: unknown) => {
    const node = record(value);
    const service = readService(node, portal);
    const { name, requests, transitions, event, ingress, egress } = node;
    const id = service.id.toLowerCase();
    const isRelay = id === relay.id.toLowerCase();
    if (
      typeof name !== "string" ||
      !nodeNames.has(name) ||
      !integer(requests) ||
      (ingress === undefined) !== (egress === undefined) ||
      (ingress !== undefined && !integer(ingress)) ||
      (egress !== undefined && !integer(egress)) ||
      (transitions !== undefined && !integer(transitions)) ||
      (event !== undefined &&
        (typeof event !== "string" || event.length > 64 || /[^A-Za-z0-9 .,'():_-]/.test(event))) ||
      names.has(name) ||
      ids.has(id) ||
      isRelay !== (name === "flatline-erp")
    )
      throw Error("Unverified service node");
    names.add(name);
    ids.add(id);
    return { ...service, name, requests, transitions, event: event || undefined, ingress, egress };
  });
}

function readChecks(value: unknown, now: number): Checks | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const c = record(value);
  const { since, at, ok, successes, failures, skipped, latencyMs } = c;
  if (
    typeof ok !== "boolean" ||
    !integer(since) || !integer(at) ||
    !integer(successes) || !integer(failures) ||
    !integer(skipped) || !integer(latencyMs) ||
    !since ||
    at < since ||
    at > now + 2000 ||
    now - at > 65000 ||
    (!successes && !failures)
  )
    return null;
  return { since, at, ok, successes, failures, skipped, latencyMs };
}

async function loadDeployment(request: Request): Promise<DeploymentInfo | null> {
  const preview = useRailwayPreview();
  const local = preview ? null : railwayService();
  if (!preview && (!local || local.project !== process.env.FLATLINE_PUBLIC_RAILWAY_PROJECT_ID))
    return null;

  const url = preview ? previewUrl("deployment") : privateDeploymentUrl();
  const response = await fetchFeed(request, url, preview ? 2_500 : 2_000);
  const raw = await readFeed(response, maxDeploymentBytes, !preview);
  const now = Date.now();
  const at = preview ? raw.at : now;
  if (!integer(at) || at > now + 2_000 || now - at > 65_000) throw Error("Invalid sample time");

  // Use our own identity for private requests. A preview includes both services.
  const portal = local ?? readService(raw.portal);
  const relay = readService(preview ? raw.relay : raw.service, portal);
  const checks = readChecks(raw.checks, now);
  const nodes = raw.nodes === undefined ? undefined : readNodes(raw.nodes, portal, relay);
  return { portal, relay, at, checks, nodes };
}

export function deploymentInfo(request: Request): Promise<Response> {
  return feedResponse("deployment_unavailable", () => loadDeployment(request));
}
