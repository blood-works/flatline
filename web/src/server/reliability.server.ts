import { snapshotUrl } from "./railway/config.server.ts";
import { feedResponse, fetchFeed, invalidCursor, readFeed } from "./railway/feed.server.ts";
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

export async function readWindow(response: Response): Promise<Frame[]> {
  const { frames: raw } = await readFeed(response, MAX_BYTES);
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
  let since;
  try {
    since = cursor(new URL(request.url));
  } catch {
    return invalidCursor();
  }
  return feedResponse("feed_unavailable", async () => {
    const url = snapshotUrl();
    if (since !== null) url.searchParams.set("since", String(since));
    const response = await fetchFeed(request, url, 1_500);
    return { frames: await readWindow(response) };
  });
}
