import { readFileSync } from "node:fs";
import type { Checks, LiveService, DeploymentInfo } from "../features/reliability/deployment.ts";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const region = /^[a-z0-9-]{2,45}$/;
const integer = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;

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
    s.id === portal.id ||
    typeof s.id !== "string" ||
    !uuid.test(s.id) ||
    typeof s.region !== "string" ||
    !region.test(s.region) ||
    !integer(s.uptime) ||
    (s.memoryMiB !== null && !integer(s.memoryMiB))
  )
    throw Error("Unverified service");
  const { project, environment, id, region: where, uptime, memoryMiB } = s;
  return { project, environment, id, region: where, uptime, memoryMiB };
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
    if (!upstream.ok || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > 4096) {
      await upstream.body?.cancel();
      throw Error("Deployment unavailable");
    }
    const { service, checks } = await upstream.json();
    const at = Date.now();
    const info: DeploymentInfo = {
      portal,
      relay: readService(service, portal),
      at,
      checks: readChecks(checks, at),
    };
    return Response.json(info, { headers });
  } catch {
    return Response.json({ error: "deployment_unavailable" }, { headers, status: 503 });
  }
}
