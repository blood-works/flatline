import { readWindow } from "../../src/server/reliability.server.ts";

const PERIOD = 30_000;
const DEADLINE = 5_000;
const railwayHost = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.up\.railway\.app$/i;

// The relay records exactly one run. A valid response must return a recent
// sample this producer actually emitted, including when a new frame arrived
// between sending the request and the portal reading the upstream cursor.
export function createProbe(host, frames, { now = Date.now, fetchImpl = fetch, schedule = setTimeout } = {}) {
  if (typeof host !== "string" || !railwayHost.test(host)) return null;
  const origin = "https://" + host;
  const lifetime = new AbortController();
  let timer;
  let checks = null;
  let since;
  let next;

  async function sample() {
    const started = now();
    // Keep the original cadence and leave actual gaps in the results.
    const missed = Math.max(0, Math.floor((started - next) / PERIOD));
    next += (missed + 1) * PERIOD;
    const latest = frames.at(-1);
    const begin = performance.now();
    let ok = false;
    try {
      const response = await fetchImpl(origin + "/api/reliability?since=" + latest.sampled_ms, {
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(DEADLINE)]),
      });
      const observed = (await readWindow(response)).at(-1);
      ok =
        observed.sampled_ms >= latest.sampled_ms &&
        frames.some(
          (frame) =>
            frame.started_ms === observed.started_ms &&
            frame.sampled_ms === observed.sampled_ms &&
            frame.received === observed.received &&
            frame.completed === observed.completed &&
            frame.transitions === observed.transitions,
        );
    } catch {
      // Connection errors, timeouts and invalid or stale data are failed checks.
      ok = false;
    }
    if (lifetime.signal.aborted) return;
    const elapsed = performance.now() - begin;
    ok &&= elapsed <= DEADLINE;
    const at = now();
    checks = {
      since,
      at,
      ok,
      successes: (checks?.successes ?? 0) + Number(ok),
      failures: (checks?.failures ?? 0) + Number(!ok),
      skipped: (checks?.skipped ?? 0) + missed,
      latencyMs: Math.round(elapsed),
    };
    timer = schedule(sample, Math.max(0, next - at));
    timer.unref?.();
  }

  return {
    start() {
      if (since !== undefined || !frames.length || lifetime.signal.aborted) return;
      since = next = now();
      return sample();
    },
    status: () => checks,
    stop() {
      lifetime.abort();
      clearTimeout(timer);
    },
  };
}
