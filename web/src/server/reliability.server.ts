import { previewUrl, useRailwayPreview } from "./railwayPreview.server.ts";
import { readFrame, type Frame } from "../features/reliability/types.ts";

// Shared by the private relay and the public read-only Vessel route.
export const WINDOW = 61;
const MAX_AGE_MS = 5_000;
const MAX_BYTES = 128 * 1024;

export function current(frame: Frame | undefined, now = Date.now()) {
  return (
    !!frame &&
    frame.started_ms > 0 &&
    frame.started_ms <= frame.sampled_ms &&
    frame.sampled_ms >= now - MAX_AGE_MS &&
    frame.sampled_ms <= now + 2_000
  );
}

export function follows(previous: Frame, frame: Frame) {
  return (
    frame.started_ms === previous.started_ms &&
    frame.sampled_ms > previous.sampled_ms &&
    frame.received >= previous.received &&
    frame.completed >= previous.completed &&
    frame.authorised >= previous.authorised &&
    frame.audit_failures >= previous.audit_failures &&
    frame.transitions >= previous.transitions
  );
}

export function cursor(url: URL): number | null {
  const since = url.searchParams.get("since");
  if (since === null) return null;
  if (!/^\d{1,16}$/.test(since) || !Number.isSafeInteger(Number(since))) {
    throw new Error("Invalid sample cursor");
  }
  return Number(since);
}

// Bound the decoded response too, including a chunked or compressed response.
export async function readWindow(response: Response): Promise<Frame[]> {
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > MAX_BYTES) {
    await response.body?.cancel();
    throw new Error("Snapshot unavailable");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw new Error("Snapshot too large");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
  const raw = JSON.parse(text + decoder.decode()).frames;
  if (!Array.isArray(raw) || !raw.length || raw.length > WINDOW) throw new Error("Invalid window");
  const frames = raw.map(readFrame);
  const latest = frames[frames.length - 1];
  if (
    !current(latest) ||
    latest.sampled_ms - frames[0].sampled_ms > 61_000 ||
    frames.some((frame, i) => i > 0 && !follows(frames[i - 1], frame))
  ) {
    throw new Error("Stale or inconsistent window");
  }
  return frames;
}

export async function reliabilitySnapshot(request: Request): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  let since;
  try {
    since = cursor(new URL(request.url));
  } catch {
    return Response.json({ error: "invalid_cursor" }, { status: 400, headers });
  }
  try {
    // Only use the configured origin. Never forward cookies, query strings or writes.
    const preview = useRailwayPreview();
    const url = preview ? previewUrl("reliability") : new URL(process.env.FLATLINE_ERP_URL ?? "");
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      (!preview && url.pathname !== "/") ||
      url.search ||
      url.hash
    )
      throw new Error("Invalid origin");
    if (!preview) url.pathname = "/snapshot";
    if (since !== null) url.searchParams.set("since", String(since));
    const response = await fetch(url, {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(1_500)]),
    });
    return Response.json({ frames: await readWindow(response) }, { headers });
  } catch {
    return Response.json({ error: "feed_unavailable" }, { status: 503, headers });
  }
}
