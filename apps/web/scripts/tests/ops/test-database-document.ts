/**
 * Smoke test a subset of dbDocument Redis branches using cached Redis 7.4.
 *
 * Run with `bun apps/web/scripts/tests/ops/test-database-document.ts`. Requires local
 * Docker with redis:7-alpine already cached. No host mounts, published ports,
 * downloads, user services, or upstream database connections.
 */

import { randomUUID } from "node:crypto";
import { documentSystems } from "../../../src/catalogue/databases/dbDocument.ts";

const IMAGE = "redis:7-alpine";
const SOCKET = "/tmp/redis.sock";

type CommandOpts = {
  raw?: boolean;
  data?: Buffer;
  error?: string;
};

type RedisCommandFn = (args: (string | number)[], opts?: CommandOpts) => unknown;
type VerifyFn = (machine: string, code: string, end: string, observed: boolean) => void;

function catalogue(): Record<string, string> {
  const entries = documentSystems
    .filter((s) => s.engine === "Redis")
    .flatMap((s) =>
      s.workflows.flatMap(([, , , , ...checks]) =>
        checks.flatMap(([slug, , , , , ...options]) =>
          options.map(([event, , end]) => [`db.${slug}/${event}`, end] as const),
        ),
      ),
    );
  return Object.fromEntries(entries);
}

function docker(args: string[], data?: Buffer): Buffer {
  const result = Bun.spawnSync(["docker", ...args], {
    stdin: data,
    timeout: 20_000,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `docker ${args.join(" ")} failed (${result.exitCode}): ${result.stderr.toString("utf8")}`,
    );
  }
  return Buffer.from(result.stdout);
}

async function withServer<T>(fn: (command: RedisCommandFn) => Promise<T> | T): Promise<T> {
  // Redis itself listens exclusively on the container-local Unix socket.
  const name = "flatline-redis-test-" + randomUUID().replaceAll("-", "");
  const container = docker([
    "run",
    "--pull",
    "never",
    "--rm",
    "--detach",
    "--network",
    "none",
    "--name",
    name,
    "--tmpfs",
    "/data",
    IMAGE,
    "redis-server",
    "--port",
    "0",
    "--unixsocket",
    SOCKET,
    "--save",
    "",
    "--appendonly",
    "no",
  ])
    .toString("utf8")
    .trim();

  try {
    const command: RedisCommandFn = (args, opts = {}) => {
      const options = opts.raw ? ["--raw", "-D", ""] : ["-2", "--json"];
      if (opts.data !== undefined) {
        options.push("-X", "PAYLOAD");
      }
      const reply = docker(
        ["exec", "-i", container, "redis-cli", "-s", SOCKET, ...options, ...args.map(String)],
        opts.data,
      );
      if (opts.error) {
        const text = reply.toString("utf8");
        if (!text.includes(opts.error)) {
          throw new Error(
            `Expected error ${JSON.stringify(opts.error)} for ${JSON.stringify(args)}, got ${JSON.stringify(text)}`,
          );
        }
        return true;
      }
      return opts.raw ? reply : JSON.parse(reply.toString("utf8"));
    };

    for (let i = 0; i < 50; i++) {
      const probe = Bun.spawnSync(["docker", "exec", container, "test", "-S", SOCKET], {
        timeout: 5_000,
      });
      if (probe.exitCode === 0) {
        break;
      }
      await Bun.sleep(100);
    }

    if (command(["PING"]) !== "PONG") {
      throw new Error("No response from isolated Redis");
    }
    const info = (command(["INFO", "server"], { raw: true }) as Buffer).toString("utf8");
    const version = info.split("redis_version:")[1]?.split(/\r?\n/)[0] ?? "unknown";
    console.log("Isolated Redis", version);
    return await fn(command);
  } finally {
    // Never remove an existing container if the name was already taken.
    docker(["rm", "--force", container]);
  }
}

function streams(r: RedisCommandFn, verify: VerifyFn): void {
  verify(
    "group-creation",
    "MissingStream",
    "StreamMissing",
    Boolean(r(["XGROUP", "CREATE", "events", "billing", "0"], { error: "requires the key" })),
  );
  for (const n of [1, 2]) {
    if (r(["XADD", "events", `${n}-0`, "row", n]) !== `${n}-0`) {
      throw new Error("Failed to seed stream");
    }
  }
  verify("group-creation", "Created", "GroupKnown", r(["XGROUP", "CREATE", "events", "billing", "0"]) === "OK");
  verify(
    "group-creation",
    "Collision",
    "ExistingGroup",
    Boolean(r(["XGROUP", "CREATE", "events", "billing", "0"], { error: "BUSYGROUP" })),
  );
  const read = ["XREADGROUP", "GROUP", "billing", "worker"];
  const page = r([...read, "STREAMS", "events", ">"]);
  verify(
    "group-origin",
    "Beginning",
    "HistorySelected",
    Bun.deepEquals(
      page,
      [["events", [["1-0", ["row", "1"]], ["2-0", ["row", "2"]]]]],
      true,
    ),
  );
  verify(
    "delivery-selector",
    "History",
    "ReplayRead",
    Bun.deepEquals(r([...read, "STREAMS", "events", "0"]), page, true),
  );
  verify("delivery-reply", "Empty", "NoDelivery", r([...read, "STREAMS", "events", ">"]) === null);
  const pending = ["XPENDING", "events", "billing"];
  verify(
    "pending-detail",
    "Summary",
    "AggregateOnly",
    Bun.deepEquals((r(pending) as unknown[]).slice(0, 3), [2, "1-0", "2-0"], true),
  );
  const rows = r([...pending, "IDLE", 0, "-", "+", 10]) as unknown[][];
  verify(
    "pending-age",
    "OldEnough",
    "IdleCandidate",
    Bun.deepEquals(
      rows.map((row) => row.slice(0, 2)),
      [["1-0", "worker"], ["2-0", "worker"]],
      true,
    ),
  );
  verify(
    "pending-age",
    "Recent",
    "StillActive",
    Bun.deepEquals(r([...pending, "IDLE", 600000, "-", "+", 10]), [], true),
  );
  if (r(["XDEL", "events", "2-0"]) !== 1) {
    throw new Error("Missing pending deletion fixture");
  }
  const [cursor, claimed, removed] = r([
    "XAUTOCLAIM",
    "events",
    "billing",
    "successor",
    0,
    "0-0",
  ]) as [unknown, unknown, unknown];
  verify("claim-cursor", "Exhausted", "SweepComplete", cursor === "0-0");
  verify("deleted-entry", "Deleted", "PayloadLost", Bun.deepEquals(removed, ["2-0"], true));
  const pendingAfter = r([...pending, "-", "+", 1]) as unknown[][];
  verify(
    "deleted-entry",
    "Claimed",
    "OwnershipObserved",
    Bun.deepEquals(claimed, [["1-0", ["row", "1"]]], true) && pendingAfter[0]?.[1] === "successor",
  );
  const ack = ["XACK", "events", "billing", "1-0"];
  verify("ack-count", "Removed", "PendingCleared", r(ack) === 1);
  verify("ack-count", "NoRemoval", "AlreadyAbsent", r(ack) === 0);
  verify(
    "pending-age",
    "Gone",
    "PendingMissing",
    Bun.deepEquals(r([...pending, "-", "+", 10]), [], true),
  );
}

function copyKey(source: RedisCommandFn, target: RedisCommandFn, verify: VerifyFn): void {
  verify("copy-expiry", "Gone", "ExpiredSource", source(["PEXPIRETIME", "item"]) === -2);
  verify("dump-bytes", "Nil", "SourceGone", source(["DUMP", "item"]) === null);
  source(["SET", "item", "revision-42"]);
  verify("copy-expiry", "Persistent", "NonexpiringKey", source(["PEXPIRETIME", "item"]) === -1);
  source(["PEXPIRE", "item", 600000]);
  const deadline = source(["PEXPIRETIME", "item"]) as number;
  verify("copy-expiry", "Expiring", "DeadlineCaptured", deadline > 0);
  const payload = source(["DUMP", "item"], { raw: true }) as Buffer;
  verify("dump-bytes", "Value", "BytesCaptured", payload.length > 0);
  const restore = ["RESTORE", "item", deadline, "PAYLOAD", "ABSTTL"];
  verify(
    "restore-reply",
    "Restored",
    "TargetCreated",
    target(restore, { data: payload }) === "OK" && target(["GET", "item"]) === "revision-42",
  );
  verify("expiry-readback", "SameDeadline", "ExpiryConfirmed", target(["PEXPIRETIME", "item"]) === deadline);
  verify(
    "restore-reply",
    "Busy",
    "DestinationConflict",
    Boolean(target(restore, { data: payload, error: "BUSYKEY" })),
  );
  verify("expiry-readback", "Missing", "DestinationAbsent", target(["PEXPIRETIME", "absent"]) === -2);
}

async function main(): Promise<void> {
  const expected = catalogue();
  const seen = new Set<string>();

  const verify: VerifyFn = (machine, code, end, observed) => {
    const name = `db.redis-${machine}/${code}`;
    if (!observed || expected[name] !== end) {
      throw new Error(
        `Check failed: ${name} (observed=${observed}, expected=${expected[name]}, end=${end})`,
      );
    }
    seen.add(name);
  };

  await withServer(async (source) => {
    streams(source, verify);
    await withServer((target) => {
      copyKey(source, target, verify);
    });
  });

  const machines = new Set([...seen].map((s) => s.split("/")[0]));
  console.log(`Verified ${seen.size} Redis branches across ${machines.size} machines`);
}

if (import.meta.main) {
  await main();
}
