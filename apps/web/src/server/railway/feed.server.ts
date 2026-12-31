// The feeds are read-only. Do not propagate browser headers or follow upstream redirects.
export function fetchFeed(request: Request, url: URL, timeoutMs: number) {
  return fetch(url, {
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]),
  });
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Expected an object");
  return value as Record<string, unknown>;
}

// Check both advertised and decoded sizes. Public previews can be chunked, but
// the private deployment endpoint must declare a positive length.
export async function readFeed(response: Response, limit: number, requireLength = false) {
  const bytes = Number(response.headers.get("content-length"));
  if (!response.ok || !response.body || bytes > limit ||
      (requireLength && (!Number.isSafeInteger(bytes) || bytes < 1))) {
    await response.body?.cancel();
    throw Error("Invalid feed response");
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
      if (size > limit) throw Error("Feed too large");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
  return record(JSON.parse(text + decoder.decode()));
}

const headers = { "cache-control": "no-store" };

export function invalidCursor() {
  return Response.json({ error: "invalid_cursor" }, { status: 400, headers });
}

type FeedError = "deployment_unavailable" | "history_unavailable" | "feed_unavailable";

// Only validated projections and known errors cross the public HTTP boundary.
export async function feedResponse(error: FeedError, load: () => Promise<object | null>) {
  try {
    return Response.json(await load(), { headers });
  } catch {
    return Response.json({ error }, { status: 503, headers });
  }
}
