import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

function projectEvent({ id, event, sku, quantity, cents }) {
  if (
    typeof event !== "string" ||
    event.length > 7 ||
    ![id, sku, quantity, cents].every(Number.isSafeInteger)
  ) {
    throw new Error("Invalid order machine input");
  }
  return { id, event, sku, quantity, cents };
}

// Each coordinator owns exactly one native run. A lost acknowledgement is
// ambiguous, so neither the child nor a request is restarted automatically.
export function createMachine(executable = process.env.FLATLINE_MACHINE_BIN || "flatline-machine") {
  const child = spawn(executable, [], { stdio: ["pipe", "pipe", "inherit"] });
  const replies = createInterface({ input: child.stdout });
  let seq = 0;
  let pending;
  let failure;

  function stop(error) {
    if (failure) return;
    failure = error;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      pending = undefined;
    }
    replies.close();
    child.stdin.destroy();
    child.kill();
  }

  child.on("error", stop);
  child.stdin.on("error", stop);
  replies.on("error", stop);
  child.once("exit", () => stop(new Error("Order machine exited")));
  replies.once("close", () => stop(new Error("Order machine stream closed")));
  replies.on("line", (line) => {
    let ack;
    try {
      ack = JSON.parse(line);
    } catch {
      return stop(new Error("Invalid order machine response"));
    }
    if (!pending || ack?.seq !== seq || ack.accepted !== pending.count) {
      return stop(new Error("Order machine rejected batch " + seq));
    }
    clearTimeout(pending.timer);
    pending.resolve(ack.accepted);
    pending = undefined;
  });

  return {
    async apply(events) {
      if (failure) throw failure;
      if (pending) throw new Error("Another order batch is pending");
      let batch;
      try {
        if (!Array.isArray(events) || events.length > 8192) throw new Error("Invalid order batch");
        batch = JSON.stringify({ seq: ++seq, events: Array.from(events, projectEvent) }) + "\n";
      } catch (error) {
        stop(error);
        throw error;
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => stop(new Error("Order machine timed out")), 5000);
        pending = { count: events.length, resolve, reject, timer };
        child.stdin.write(batch);
      });
    },
    close() {
      stop(new Error("Order machine closed"));
    },
  };
}
