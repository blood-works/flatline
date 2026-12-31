"""Smoke test a subset of dbDocument Redis branches using cached Redis 7.4.

Run with python3 apps/web/scripts/test-database-document.py. Requires Node (TS
imports) and local Docker with redis:7-alpine already cached. No host mounts,
published ports, downloads, user services, or upstream database connections.
"""
from contextlib import contextmanager
import json
from pathlib import Path
import subprocess
import time
from uuid import uuid4


IMAGE = "redis:7-alpine"
SOCKET = "/tmp/redis.sock"


def catalogue():
    js = """
      import { documentSystems } from './src/catalogue/dbDocument.ts';
      const entries = documentSystems.filter(s => s.engine === 'Redis')
        .flatMap(s => s.workflows.flatMap(([, , , , ...checks]) =>
          checks.flatMap(([slug, , , , , ...options]) =>
            options.map(([event, , end]) => ['db.' + slug + '/' + event, end]))));
      console.log(JSON.stringify(Object.fromEntries(entries)));
    """
    return json.loads(subprocess.check_output(
        ["node", "--input-type=module", "-e", js], cwd=Path(__file__).resolve().parents[1],
        timeout=20))


def docker(*args, data=None):
    return subprocess.check_output(["docker", *args], input=data, timeout=20)


@contextmanager
def server():
    # Redis itself listens exclusively on the container-local Unix socket.
    name = "flatline-redis-test-" + uuid4().hex
    container = docker("run", "--pull", "never", "--rm", "--detach", "--network", "none",
                       "--name", name, "--tmpfs", "/data", IMAGE, "redis-server",
                       "--port", "0", "--unixsocket", SOCKET, "--save", "", "--appendonly", "no"
                       ).decode().strip()
    try:
        def command(*args, raw=False, data=None, error=None):
            options = ["--raw", "-D", ""] if raw else ["-2", "--json"]
            if data is not None:
                options += ["-X", "PAYLOAD"]
            reply = docker("exec", "-i", container, "redis-cli", "-s", SOCKET,
                           *options, *map(str, args), data=data)
            if error:
                if error not in reply.decode():
                    raise AssertionError((args, reply, error))
                return True
            return reply if raw else json.loads(reply)

        for _ in range(50):
            if subprocess.run(["docker", "exec", container, "test", "-S", SOCKET],
                              timeout=5).returncode == 0:
                break
            time.sleep(0.1)
        if command("PING") != "PONG":
            raise AssertionError("No response from isolated Redis")
        version = command("INFO", "server", raw=True).decode().split("redis_version:")[1].splitlines()[0]
        print("Isolated Redis", version)
        yield command
    finally:
        # Never remove an existing container if the name was already taken.
        docker("rm", "--force", container)


def streams(r, verify):
    verify("group-creation", "MissingStream", "StreamMissing",
           r("XGROUP", "CREATE", "events", "billing", "0", error="requires the key"))
    for n in (1, 2):
        if r("XADD", "events", f"{n}-0", "row", n) != f"{n}-0":
            raise AssertionError("Failed to seed stream")
    verify("group-creation", "Created", "GroupKnown",
           r("XGROUP", "CREATE", "events", "billing", "0") == "OK")
    verify("group-creation", "Collision", "ExistingGroup",
           r("XGROUP", "CREATE", "events", "billing", "0", error="BUSYGROUP"))
    read = ("XREADGROUP", "GROUP", "billing", "worker")
    page = r(*read, "STREAMS", "events", ">")
    verify("group-origin", "Beginning", "HistorySelected",
           page == [["events", [["1-0", ["row", "1"]], ["2-0", ["row", "2"]]]]])
    verify("delivery-selector", "History", "ReplayRead", r(*read, "STREAMS", "events", "0") == page)
    verify("delivery-reply", "Empty", "NoDelivery", r(*read, "STREAMS", "events", ">") is None)
    pending = ("XPENDING", "events", "billing")
    verify("pending-detail", "Summary", "AggregateOnly", r(*pending)[:3] == [2, "1-0", "2-0"])
    rows = r(*pending, "IDLE", 0, "-", "+", 10)
    verify("pending-age", "OldEnough", "IdleCandidate",
           [row[:2] for row in rows] == [["1-0", "worker"], ["2-0", "worker"]])
    verify("pending-age", "Recent", "StillActive", r(*pending, "IDLE", 600000, "-", "+", 10) == [])
    if r("XDEL", "events", "2-0") != 1:
        raise AssertionError("Missing pending deletion fixture")
    cursor, claimed, removed = r("XAUTOCLAIM", "events", "billing", "successor", 0, "0-0")
    verify("claim-cursor", "Exhausted", "SweepComplete", cursor == "0-0")
    verify("deleted-entry", "Deleted", "PayloadLost", removed == ["2-0"])
    verify("deleted-entry", "Claimed", "OwnershipObserved",
           claimed == [["1-0", ["row", "1"]]] and r(*pending, "-", "+", 1)[0][1] == "successor")
    ack = ("XACK", "events", "billing", "1-0")
    verify("ack-count", "Removed", "PendingCleared", r(*ack) == 1)
    verify("ack-count", "NoRemoval", "AlreadyAbsent", r(*ack) == 0)
    verify("pending-age", "Gone", "PendingMissing", r(*pending, "-", "+", 10) == [])


def copy_key(source, target, verify):
    verify("copy-expiry", "Gone", "ExpiredSource", source("PEXPIRETIME", "item") == -2)
    verify("dump-bytes", "Nil", "SourceGone", source("DUMP", "item") is None)
    source("SET", "item", "revision-42")
    verify("copy-expiry", "Persistent", "NonexpiringKey", source("PEXPIRETIME", "item") == -1)
    source("PEXPIRE", "item", 600000)
    deadline = source("PEXPIRETIME", "item")
    verify("copy-expiry", "Expiring", "DeadlineCaptured", deadline > 0)
    payload = source("DUMP", "item", raw=True)
    verify("dump-bytes", "Value", "BytesCaptured", bool(payload))
    restore = ("RESTORE", "item", deadline, "PAYLOAD", "ABSTTL")
    verify("restore-reply", "Restored", "TargetCreated",
           target(*restore, data=payload) == "OK" and target("GET", "item") == "revision-42")
    verify("expiry-readback", "SameDeadline", "ExpiryConfirmed",
           target("PEXPIRETIME", "item") == deadline)
    verify("restore-reply", "Busy", "DestinationConflict",
           target(*restore, data=payload, error="BUSYKEY"))
    verify("expiry-readback", "Missing", "DestinationAbsent", target("PEXPIRETIME", "absent") == -2)


def main():
    expected = catalogue()
    seen = set()

    def verify(machine, code, end, observed):
        name = "db.redis-" + machine + "/" + code
        if not observed or expected.get(name) != end:
            raise AssertionError((name, observed, expected.get(name), end))
        seen.add(name)

    with server() as source:
        streams(source, verify)
        with server() as target:
            copy_key(source, target, verify)
    print(f"Verified {len(seen)} Redis branches across {len({s.split('/')[0] for s in seen})} machines")


if __name__ == "__main__":
    main()
