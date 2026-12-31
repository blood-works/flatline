import { previewUrl, useRailwayPreview } from "./railwayPreview.server.ts";
import { readFileSync } from "node:fs";
import type {
  Checks,
  LiveService,
  DeploymentInfo,
  ServiceNode,
} from "../features/reliability/deployment.ts";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const region = /^[a-z0-9-]{2,45}$/;
const integer = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;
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

function readService(s: LiveService, portal: LiveService): LiveService {
  if (
    !s ||
    s.project !== portal.project ||
    s.environment !== portal.environment ||
    typeof s.id !== "string" ||
    !uuid.test(s.id) ||
    s.id.toLowerCase() === portal.id.toLowerCase() ||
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
  return nodes.map((node: ServiceNode) => {
    const service = readService(node, portal);
    const { name, requests, transitions, event, ingress, egress } = node;
    const id = service.id.toLowerCase();
    const isRelay = id === relay.id.toLowerCase();
    if (
      !nodeNames.has(name) ||
      !integer(requests) ||
      ((ingress !== undefined || egress !== undefined) && (!integer(ingress) || !integer(egress))) ||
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

function readChecks(c: Checks | null, now: number): Checks | null {
  if (!c) return null;
  const { since, at, ok, successes, failures, skipped, latencyMs } = c;
  if (
    typeof ok !== "boolean" ||
    ![since, at, successes, failures, skipped, latencyMs].every(integer) ||
    !since ||
    at < since ||
    at > now + 2000 ||
    now - at > 65000 ||
    (!successes && !failures)
  )
    return null;
  return { since, at, ok, successes, failures, skipped, latencyMs };
}

export async function deploymentInfo(request: Request): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  if (useRailwayPreview()) {
    try {
      const response = await fetch(previewUrl("deployment"), {
        redirect: "error", cache: "no-store",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(2500)]),
      });
      if (!response.ok || !response.body || Number(response.headers.get("content-length")) > maxDeploymentBytes) {
        await response.body?.cancel();
        throw Error("Deployment unavailable");
      }
      const { portal, relay, at, checks, nodes } = JSON.parse(await boundedBody(response.body));
      const now = Date.now();
      if (typeof portal?.project !== "string" || !uuid.test(portal.project) ||
          typeof portal.environment !== "string" || !uuid.test(portal.environment) ||
          !integer(at) || at > now + 2000 || now - at > 65000) throw Error("Invalid portal");
      const verified = readService(relay, portal);
      return Response.json({
        portal: readService(portal, verified), relay: verified, at,
        checks: readChecks(checks, now),
        nodes: nodes === undefined ? undefined : readNodes(nodes, portal, verified),
      }, { headers });
    } catch {
      return Response.json({ error: "deployment_unavailable" }, { headers, status: 503 });
    }
  }
  const portal = railwayService();
  if (!portal || portal.project !== process.env.FLATLINE_PUBLIC_RAILWAY_PROJECT_ID)
    return Response.json(null, { headers });
  try {
    const origin = new URL(process.env.FLATLINE_ERP_URL ?? "");
    if (
      origin.protocol !== "http:" ||
      !origin.hostname.endsWith(".railway.internal") ||
      origin.pathname !== "/" ||
      origin.username ||
      origin.password ||
      origin.search ||
      origin.hash
    )
      throw Error("Invalid origin");
    const upstream = await fetch(new URL("/deployment", origin), {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(2000)]),
    });
    const bytes = Number(upstream.headers.get("content-length"));
    if (
      !upstream.ok ||
      !upstream.body ||
      !Number.isSafeInteger(bytes) ||
      bytes < 1 ||
      bytes > maxDeploymentBytes
    ) {
      await upstream.body?.cancel();
      throw Error("Deployment unavailable");
    }
    const { service, checks, nodes } = JSON.parse(await boundedBody(upstream.body));
    const at = Date.now();
    const info: DeploymentInfo = {
      portal,
      relay: readService(service, portal),
      at,
      checks: readChecks(checks, at),
    };
    if (nodes !== undefined) info.nodes = readNodes(nodes, portal, info.relay);
    return Response.json(info, { headers });
  } catch {
    return Response.json({ error: "deployment_unavailable" }, { headers, status: 503 });
  }
}

async function boundedBody(source: ReadableStream<Uint8Array>) {
  // Enforce the cap on decoded bytes too, even if the advertised length is smaller.
  const body = new Uint8Array(maxDeploymentBytes);
  const reader = source.getReader();
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > maxDeploymentBytes) throw Error("Deployment too large");
      body.set(value, length);
      length += value.byteLength;
    }
  } finally {
    await reader.cancel();
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(body.subarray(0, length));
}
