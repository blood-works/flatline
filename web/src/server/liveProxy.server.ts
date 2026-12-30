export const MAX_BODY_BYTES = 64 * 1024;
export const WRITE_LIMIT_PER_MIN = 20;
export const WRITE_WINDOW_MS = 60_000;
export const MAX_RATE_LIMIT_BUCKETS = 4096;
export const UPSTREAM_TIMEOUT_MS = 5_000;
export const DEFAULT_QUEUE_AUTO_RESUME_MS = 15_000;

const DEFAULT_BACKEND_URL = "http://127.0.0.1:8081";
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._:@-]{1,128}$/;
const FORBIDDEN_ENCODED_RE = /%(?:2e|2f|5c|00|25)/i;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f\\]/;

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
}

export interface RateLimiter {
  check(ip: string, nowMs: number, limit?: number, windowMs?: number): RateLimitResult;
}

export interface QueueResumeTimers {
  schedule(queue: string, delayMs: number, resumeFn: () => void): void;
  cancel(queue: string): void;
  disposeAll(): void;
}

export interface LiveProxyOptions {
  upstreamUrl?: string;
  timeoutMs?: number;
  maxBodyBytes?: number;
  writeLimitPerMin?: number;
  writeWindowMs?: number;
  queueAutoResumeMs?: number;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
  rateLimiter?: RateLimiter;
  queueTimers?: QueueResumeTimers;
}

type ValidationResult =
  | { ok: true; upstreamPath: string; pausedQueue?: string; resumedQueue?: string }
  | { ok: false; status: 400 | 403; reason: string };

export function createRateLimiter(maxBuckets = MAX_RATE_LIMIT_BUCKETS): RateLimiter {
  const buckets = new Map<string, number[]>();
  const hardCap = Math.max(1, Math.floor(maxBuckets));

  return {
    check(ip, nowMs, limit = WRITE_LIMIT_PER_MIN, windowMs = WRITE_WINDOW_MS) {
      const cutoff = nowMs - windowMs;
      const existing = buckets.get(ip) ?? [];
      const active = existing.filter((ts) => ts > cutoff);

      if (active.length >= limit) {
        const oldest = active[0] ?? nowMs;
        const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
        buckets.set(ip, active);
        return { allowed: false, retryAfterSec };
      }

      if (!buckets.has(ip) && buckets.size >= hardCap) {
        for (const [key, list] of buckets.entries()) {
          const fresh = list.filter((ts) => ts > cutoff);
          if (fresh.length === 0) buckets.delete(key);
          else buckets.set(key, fresh);
        }
        while (buckets.size >= hardCap) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey === undefined) break;
          buckets.delete(oldestKey);
        }
      }

      active.push(nowMs);
      buckets.set(ip, active);

      while (buckets.size > hardCap) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey === undefined) break;
        buckets.delete(oldestKey);
      }

      return { allowed: true, retryAfterSec: 0 };
    },
  };
}

export function createQueueResumeTimers(): QueueResumeTimers {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  return {
    schedule(queue, delayMs, resumeFn) {
      const prev = timers.get(queue);
      if (prev) clearTimeout(prev);

      const handle = setTimeout(() => {
        timers.delete(queue);
        resumeFn();
      }, delayMs);
      if (typeof handle === "object" && handle !== null && "unref" in handle && typeof handle.unref === "function") {
        handle.unref();
      }
      timers.set(queue, handle);
    },
    cancel(queue) {
      const prev = timers.get(queue);
      if (prev) {
        clearTimeout(prev);
        timers.delete(queue);
      }
    },
    disposeAll() {
      for (const handle of timers.values()) {
        clearTimeout(handle);
      }
      timers.clear();
    },
  };
}

const defaultRateLimiter = createRateLimiter();
const defaultQueueTimers = createQueueResumeTimers();

function jsonResponse(body: Record<string, unknown>, status: number, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

function isTraversalOrUnsafeSegment(seg: string): boolean {
  if (!seg || seg === "." || seg === "..") return true;
  if (seg.includes("..") || seg.includes("/") || seg.includes("\\")) return true;
  if (CONTROL_CHAR_RE.test(seg) || FORBIDDEN_ENCODED_RE.test(seg)) return true;
  return false;
}

function isSafeDynamicSegment(seg: string): boolean {
  return !isTraversalOrUnsafeSegment(seg) && SAFE_SEGMENT_RE.test(seg);
}

export function validateProxyTarget(method: string, pathSegments: readonly string[]): ValidationResult {
  if (!Array.isArray(pathSegments) || pathSegments.length === 0) {
    return { ok: false, status: 400, reason: "empty_path" };
  }

  for (const seg of pathSegments) {
    if (typeof seg !== "string" || isTraversalOrUnsafeSegment(seg)) {
      return { ok: false, status: 400, reason: "invalid_path_segment" };
    }
  }

  const m = method.toUpperCase();
  if (m !== "GET" && m !== "POST") {
    return { ok: false, status: 403, reason: "method_not_allowed" };
  }

  const n = pathSegments.length;
  const [a, b, c, d, e] = pathSegments;

  if (m === "GET") {
    if (n === 1 && (a === "health" || a === "metrics")) {
      return { ok: true, upstreamPath: `/${a}` };
    }
    if (n === 2 && a === "live" && (b === "stats" || b === "frame")) {
      return { ok: true, upstreamPath: `/live/${b}` };
    }
    if (n === 3 && a === "admin" && b === "v1" && (c === "workflows" || c === "statecharts")) {
      return { ok: true, upstreamPath: `/admin/v1/${c}` };
    }
    if (n === 4 && a === "admin" && b === "v1") {
      if ((c === "workflows" || c === "statecharts" || c === "barriers" || c === "queues") && isSafeDynamicSegment(d)) {
        return { ok: true, upstreamPath: `/admin/v1/${c}/${encodeURIComponent(d)}` };
      }
      if (c === "intents" && (d === "dead-letters" || d === "unknown-outcomes")) {
        return { ok: true, upstreamPath: `/admin/v1/intents/${d}` };
      }
    }
    if (
      n === 5 &&
      a === "admin" &&
      b === "v1" &&
      c === "workflows" &&
      isSafeDynamicSegment(d) &&
      (e === "audit" || e === "statechart")
    ) {
      return { ok: true, upstreamPath: `/admin/v1/workflows/${encodeURIComponent(d)}/${e}` };
    }
    return { ok: false, status: 403, reason: "route_not_allowlisted" };
  }

  // POST allowlist (note: /live/callbacks and /metrics are intentionally excluded for public traffic)
  if (n === 2 && a === "live" && (b === "events" || b === "chaos")) {
    return { ok: true, upstreamPath: `/live/${b}` };
  }
  if (
    n === 4 &&
    a === "admin" &&
    b === "v1" &&
    c === "intents" &&
    (d === "reconcile" || d === "replay" || d === "replay-bulk")
  ) {
    return { ok: true, upstreamPath: `/admin/v1/intents/${d}` };
  }
  if (n === 5 && a === "admin" && b === "v1" && c === "queues" && isSafeDynamicSegment(d)) {
    if (e === "pause") {
      return { ok: true, upstreamPath: `/admin/v1/queues/${encodeURIComponent(d)}/pause`, pausedQueue: d };
    }
    if (e === "resume") {
      return { ok: true, upstreamPath: `/admin/v1/queues/${encodeURIComponent(d)}/resume`, resumedQueue: d };
    }
  }

  return { ok: false, status: 403, reason: "route_not_allowlisted" };
}

function normalizeUpstreamBase(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}

/**
 * Resolve client IP preferring the trusted reverse-proxy `x-forwarded-for` header
 * (leftmost hop; Railway's edge proxy overwrites/prepends the client IP and must sit
 * in front of this server). Falls back to `x-real-ip` only when `x-forwarded-for` is absent.
 */
function extractClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp.slice(0, 64);
  return "local";
}

async function readBodyWithinLimit(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; body: Uint8Array | undefined } | { ok: false; status: 400 | 413; reason: string }> {
  const contentLengthRaw = request.headers.get("content-length");
  if (contentLengthRaw !== null) {
    const declared = Number(contentLengthRaw);
    if (!Number.isFinite(declared) || declared < 0) {
      return { ok: false, status: 400, reason: "invalid_content_length" };
    }
    if (declared > maxBytes) {
      return { ok: false, status: 413, reason: "body_too_large" };
    }
  }

  if (!request.body) {
    return { ok: true, body: undefined };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, status: 413, reason: "body_too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, reason: "body_read_failed" };
  }

  if (total === 0) return { ok: true, body: undefined };
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, body: merged };
}

function buildCombinedSignal(requestSignal: AbortSignal, timeoutMs: number): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([requestSignal, timeoutSignal]);
  }
  return timeoutSignal;
}

export async function handleLiveProxyRequest(
  request: Request,
  pathSegments: readonly string[],
  options: LiveProxyOptions = {},
): Promise<Response> {
  const validation = validateProxyTarget(request.method, pathSegments);
  if (!validation.ok) {
    return jsonResponse({ error: validation.reason }, validation.status);
  }

  const upstreamRaw = options.upstreamUrl ?? process.env.FLATLINE_BACKEND_URL ?? DEFAULT_BACKEND_URL;
  const upstreamBase = normalizeUpstreamBase(upstreamRaw);
  if (!upstreamBase) {
    return jsonResponse({ backend_available: false, reason: "invalid_upstream_url" }, 503);
  }

  const timeoutMs = options.timeoutMs ?? UPSTREAM_TIMEOUT_MS;
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BODY_BYTES;
  const writeLimitPerMin = options.writeLimitPerMin ?? WRITE_LIMIT_PER_MIN;
  const writeWindowMs = options.writeWindowMs ?? WRITE_WINDOW_MS;
  const queueAutoResumeMs = options.queueAutoResumeMs ?? DEFAULT_QUEUE_AUTO_RESUME_MS;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const nowMs = options.nowMs ?? Date.now;
  const rateLimiter = options.rateLimiter ?? defaultRateLimiter;
  const queueTimers = options.queueTimers ?? defaultQueueTimers;

  const isWrite = request.method.toUpperCase() === "POST";
  let body: Uint8Array | undefined;

  if (isWrite) {
    const clientIp = extractClientIp(request);
    const limitCheck = rateLimiter.check(clientIp, nowMs(), writeLimitPerMin, writeWindowMs);
    if (!limitCheck.allowed) {
      return jsonResponse(
        { error: "rate_limit_exceeded", retry_after_sec: limitCheck.retryAfterSec },
        429,
        { "retry-after": String(limitCheck.retryAfterSec) },
      );
    }

    const bodyRes = await readBodyWithinLimit(request, maxBodyBytes);
    if (!bodyRes.ok) {
      return jsonResponse({ error: bodyRes.reason }, bodyRes.status);
    }
    body = bodyRes.body;
  }

  let search = "";
  if (!isWrite) {
    try {
      const incomingUrl = new URL(request.url);
      if (incomingUrl.search && !CONTROL_CHAR_RE.test(incomingUrl.search)) {
        search = incomingUrl.search;
      }
    } catch {
      return jsonResponse({ error: "invalid_request_url" }, 400);
    }
  }

  const targetUrl = `${upstreamBase}${validation.upstreamPath}${search}`;
  const outHeaders = new Headers();
  const accept = request.headers.get("accept");
  if (accept) outHeaders.set("accept", accept);
  if (isWrite) {
    outHeaders.set("content-type", request.headers.get("content-type") ?? "application/json");
  }
  const reqId = request.headers.get("x-request-id");
  if (reqId && /^[\x21-\x7e]{1,128}$/.test(reqId)) {
    outHeaders.set("x-request-id", reqId);
  }

  let upstreamRes: Response;
  try {
    upstreamRes = await fetchImpl(targetUrl, {
      method: request.method.toUpperCase(),
      headers: outHeaders,
      body: isWrite && body ? new Uint8Array(body) : undefined,
      signal: buildCombinedSignal(request.signal, timeoutMs),
      redirect: "error",
    });
  } catch {
    return jsonResponse({ backend_available: false, reason: "hub_unreachable" }, 503);
  }

  if (validation.pausedQueue && upstreamRes.ok) {
    const queue = validation.pausedQueue;
    const resumeUrl = `${upstreamBase}/admin/v1/queues/${encodeURIComponent(queue)}/resume`;
    queueTimers.schedule(queue, queueAutoResumeMs, () => {
      void fetchImpl(resumeUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
      }).catch(() => {});
    });
  } else if (validation.resumedQueue && upstreamRes.ok) {
    queueTimers.cancel(validation.resumedQueue);
  }

  const respHeaders = new Headers();
  const contentType = upstreamRes.headers.get("content-type");
  if (contentType) respHeaders.set("content-type", contentType);
  respHeaders.set("cache-control", "no-store");

  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    headers: respHeaders,
  });
}
