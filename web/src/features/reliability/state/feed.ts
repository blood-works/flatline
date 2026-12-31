import { pollWhileVisible } from "../../../global/pollWhileVisible.ts";
import { mergeFrames } from "../metrics.ts";
import { readSamples } from "../services/readings.ts";
import type { Frame } from "../types";

export type Snapshot = { frames: Frame[]; status: "connecting" | "live" | "offline" };

// Cursor, retry counters and accepted history belong to this one stream.
// Only changed snapshots are handed to React.
export function subscribeFeed(initial: Snapshot, publish: (next: Snapshot) => void) {
  let snapshot = initial;
  let lastChange = performance.now();
  let failures = 0;

  function update(status: Snapshot["status"], frames = snapshot.frames) {
    if (snapshot.status === status && frames === snapshot.frames) return;
    snapshot = { frames, status };
    publish(snapshot);
  }

  return pollWhileVisible({
    load: (signal) => readSamples(snapshot.frames.at(-1)?.sampled_ms ?? 0, signal),
    resume: () => update("connecting"),
    publish(incoming, started) {
      const previous = snapshot.frames.at(-1);
      const next = incoming.at(-1);
      if (!next?.sampled_ms) throw Error("Missing sample");
      if (previous && next.started_ms === previous.started_ms) {
        if (next.sampled_ms < previous.sampled_ms) throw Error("Out-of-order sample");
        if (next.sampled_ms === previous.sampled_ms) {
          const age = started - lastChange;
          if (age > 5000) throw Error("Stale sample");
          failures = 0;
          update("live");
          // Poll once more if we arrived just before the next sample.
          return age < 1200 ? 250 : 1000;
        }
      }
      failures = 0;
      lastChange = started;
      update("live", mergeFrames(snapshot.frames, incoming));
      return 1000;
    },
    failed() {
      failures++;
      update(failures === 1 ? "connecting" : "offline");
      return failures === 1 ? 500 : failures === 2 ? 1500 : 5000;
    },
  });
}
