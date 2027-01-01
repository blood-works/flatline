"""Local synthetic restart benchmark. Requires Blood, ps and a disposable PG16 port."""
import argparse
from collections import Counter, defaultdict
from contextlib import ExitStack, nullcontext
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import re
import runpy
import shutil
import sqlite3
import contextlib
import subprocess
import tempfile
import time

from fault_transactions import ROOT, Trial, unpack

postgres = runpy.run_path(str(ROOT / "scripts/test-journal-upgrade.py"))["postgres"]
LIMITS = dict(startup_s=30, drain_s=45, first_progress_s=15, worker_rss_kib=131072,
              connections_per_worker=1, maintenance_per_turn=[2, 2, 8])
CLIENTS = "FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'"


def require(ok, detail):
    if not ok:
        raise RuntimeError(detail)



def queries(store):
    source = ROOT / "packages/stores" / store
    src = (source / "store.blood").read_text()
    defs = (source / "codec.blood").read_text() if store == "pg" else src
    cols = re.search(r'const INTENT_COLS: str =\s*"([^"]+)"', defs)[1]
    markers = {"claim": "ORDER BY priority DESC, next_attempt_at_ns ASC",
               "heartbeat": "UPDATE intents SET lease_expires_at_ns = ",
               "review": "ORDER BY updated_at_ns ASC, idempotency_key ASC LIMIT"}
    markers["lookup"] = ("SELECT $INTENT_COLS FROM intents WHERE idempotency_key = $1 FOR UPDATE"
                         if store == "pg" else "SELECT $INTENT_COLS FROM intents WHERE idempotency_key = ?")
    for op, marker in markers.items():
        line, = [s.strip() for s in src.splitlines() if marker in s]
        statement = json.loads(line.removesuffix(",")).replace("$INTENT_COLS", cols)
        floor = -(1 << 63)
        stamp = floor + 1800000000000000000
        if store == "pg":
            values = dict(lookup=["'6:work-2/1/0/4:work'"], claim=["'busy'", stamp, "'w0'", "'60000000000'", "false", 1],
                          review=["'UnknownOutcome'", "''", "''", floor, "''", 8],
                          heartbeat=[stamp, "'1'", stamp, "'6:work-2/1/0/4:work'"])
            statement = re.sub(r"\$(\d+)", lambda m: str(values[op][int(m[1])-1]), statement)
        else:
            values = dict(lookup=["'6:work-2/1/0/4:work'"], claim=["'busy'", stamp, 1],
                          review=["'UnknownOutcome'", "''", "''", "''", "''", floor, floor, "''", 8],
                          heartbeat=[stamp, "'1'", stamp, "'6:work-2/1/0/4:work'"])
            require(statement.count("?") == len(values[op]), "SQLite bind drift")
            for value in values[op]:
                statement = statement.replace("?", str(value), 1)
        require(";" not in statement and "$" not in statement, "unexpected adapter statement")
        yield op, statement


def plans(t):
    if t.url:
        version = t.psql("SHOW server_version")
        require(version.startswith("16."), version)
        return dict(version=version, **{op: t.psql("EXPLAIN " + sql).splitlines() for op, sql in queries("pg")})
    with contextlib.closing(sqlite3.connect(t.folder / "journal.db")) as src, \
            contextlib.closing(sqlite3.connect(t.folder / "plans.db")) as dst:
        src.backup(dst)
    details = json.loads(subprocess.check_output([t.binary], cwd=t.folder, env=dict(t.env, OPS_PLAN="1")))
    return dict(version="bsqlite 0.1.0 c3b7430d145ebedb7248e0b92a86780d14c8c211",
                **dict(zip(("claim", "heartbeat", "review", "lookup"), details, strict=True)))


def install_explain(folder, main):
    # Explain the adapter statements with the same embedded engine that executed them.
    sql = [statement for _, statement in queries("sqlite")]
    helper = (ROOT / "scripts/operations_plan.blood.in").read_text()
    helper = helper.replace("/*QUERIES*/", json.dumps(sql))
    (folder/"packages/stores/sqlite/operations_plan.blood").write_text(helper)
    marker = '        if std.sys.Env.var("FLATLINE_PG_URL")'
    require(main.count(marker) == 1, "changed driver")
    return main.replace(marker, '''        if std.sys.Env.var("OPS_PLAN").is_some() {
            let info = flatline.store.sqlite.explain_operations()?
            std.sys.Stdio.write_out(std.bytes.of_str(info))?
            return
        }
''' + marker)

def build(folder):
    for item in ("workspace.blood", "package.lock", "blood-lint.json"):
        shutil.copyfile(ROOT/item, folder/item)
    for package in ("packages", "apps/cli", "apps/dev-cli", "apps/bench", "apps/sim"):
        shutil.copytree(ROOT/package, folder/package)
    demo = folder/"apps/demo"
    demo.mkdir()
    shutil.copyfile(ROOT/"apps/demo/package.blood", demo/"package.blood")
    driver = (ROOT/"scripts/fault_writer.blood.in").read_text()
    main = install_explain(folder, driver[driver.index("pub fn main()"):])
    (demo/"main.blood").write_text((ROOT/"scripts/operations.blood.in").read_text() + "\n" + main)
    report = json.loads(subprocess.check_output(["blood", "--frozen", "--json", "check"], cwd=folder))
    require(report["head"] == report["evaluated"] and report["ok"], "stale compiler result")
    subprocess.run(["blood", "--frozen", "lint", "apps/demo/main.blood"], cwd=folder,
                   stdout=subprocess.DEVNULL, check=True)
    binary = folder/"ops"
    subprocess.run(["blood", "--frozen", "build", "flatline.example.demo.main", "-o", binary],
                   cwd=folder, check=True, stdout=subprocess.DEVNULL)
    return binary, report["evaluated"]


def profile(t, workers, interrupt=False, *, phase="active", probe=None):
    # Every worker opens its own handle, then waits on an input pipe. Its
    # private file keeps output backpressure out of the measured SQL path.
    with ExitStack() as stack:
        start = time.monotonic()
        children = []
        paths = []
        for i in range(workers):
            path = t.folder/f"worker-{i}.log"
            paths.append(path)
            out = stack.enter_context(path.open("wb"))
            proc = subprocess.Popen([t.binary], env=dict(t.env, OPS_WORKER=f"w{i}"), cwd=t.folder,
                                    stdin=subprocess.PIPE, stdout=out, stderr=out)
            children.append(proc)
            stack.callback(proc.wait, timeout=5)
            stack.callback(proc.stdin.close)
            stack.callback(proc.kill)
        while not all(p.stat().st_size for p in paths):
            require(time.monotonic() - start < LIMITS["startup_s"], "worker startup deadline")
            time.sleep(.005)
        for proc, path in zip(children, paths):
            require(path.read_bytes() == b"READY\n" and proc.poll() is None,
                    f"worker unavailable {path.read_text()[:300]}")
        peak_rss = peak_clients = 0

        def measure():
            nonlocal peak_rss, peak_clients
            pids = [str(p.pid) for p in children if p.poll() is None]
            if not pids:
                return
            ps = subprocess.run(["ps", "-o", "rss=", "-p", ",".join(pids)],
                                capture_output=True, text=True, timeout=3)
            require(ps.returncode == 0 or all(p.poll() is not None for p in children), ps.stderr)
            peak_rss = max(peak_rss, sum(map(int, ps.stdout.split())))
            if t.url:
                clients = probe.clients(t) if probe else int(t.psql("SELECT count(*) " + CLIENTS))
                peak_clients = max(peak_clients, clients)
            require(peak_clients <= LIMITS["connections_per_worker"] * workers, "connection limit")
            require(0 < peak_rss <= LIMITS["worker_rss_kib"] * workers, "sampled memory limit")

        measure()
        initial_rss = peak_rss
        if t.url:
            require(peak_clients == workers, ("missing open connections", peak_clients, workers))
        if interrupt:
            # Only the newly created, random test database's idle worker sessions.
            if t.url:
                replies = t.psql("SELECT pg_terminate_backend(pid, 3000) " + CLIENTS)
                require(replies.splitlines() == ["t"] * workers, "lost connection control")
            return
        # Keep setup and teardown of competing work outside the drain timer.
        # Each injected database connection must be gone before the leak check.
        competing = stack.enter_context(ExitStack())
        if probe:
            competing.enter_context(probe.run(t))
        ready = time.monotonic()
        for proc in children:
            proc.stdin.write(b"!")
            proc.stdin.close()
        while any(p.poll() is None for p in children):
            if time.monotonic() - ready >= LIMITS["drain_s"]:
                counts = [len(path.read_bytes().splitlines()) - 1 for path in paths]
                raise RuntimeError(("drain deadline", phase, "lines after READY by worker", counts))
            measure()
            time.sleep(.01)
        end = time.monotonic()
        competing.close()
        samples = []
        for proc, path in zip(children, paths):
            lines = path.read_text().splitlines()
            require(proc.returncode == 0, ("worker error", lines[-3:]))
            require(len(lines) >= 3, "missing idle polls")
            samples.extend(map(json.loads, lines[1:]))
        if t.url:
            require(t.psql("SELECT count(*) " + CLIENTS) == "0", "pool leak")
        return samples, dict(startup_ms=round(1000*(ready-start), 2), drain_ms=round(1000*(end-ready), 2),
                             ready_worker_rss_kib=initial_rss, sampled_worker_rss_kib=peak_rss, peak_pg_connections=peak_clients)


def distribution(values):
    ordered = sorted(values)
    require(ordered, "missing timing sample")
    return {"n": len(ordered), **{f"p{q}": ordered[math.ceil(len(ordered)*q/100)-1] for q in (50, 95, 99, 99.9)}}


def verify(state, samples, n):
    history = defaultdict(Counter)
    for row in state["audit_log"]:
        history[row["workflow_id"]][row["kind"]] += 1
    jobs = {r["workflow_id"]: r for r in unpack(state["intents"])}
    require(len(jobs) == len(state["intents"]) == len(state["workflows"]) == n, "job count")
    expected = Counter()
    for i in range(n):
        wf = f"work-{i}"
        row = jobs[wf]
        abandoned = i % 4 == 0
        key = f"{len(wf)}:{wf}/1/0/4:work"
        status = "UnknownOutcome" if abandoned else "Succeeded"
        require(row["idempotency_key"] == key and row["status"] == status and
                row["attempt"] == (1 if abandoned else 2) and row["retry_attempt"] == int(not abandoned)
                and row["output_json"] == ("" if abandoned else str(i)) and not row["lease_owner"], row)
        events = Counter(Initialized=1, TransitionAccepted=1, TimerFired=1)
        if abandoned:
            events.update(LeaseRecovered=1)
        else:
            events.update(ActivityCompleted=1, ActivityRetryScheduled=1, ActivityHeartbeated=1)
            expected[(key, "minor" if i % 8 == 1 else "busy")] += 1
        require(history[wf] == events, (wf, history[wf]))
    require(Counter((s["key"], s["queue"]) for s in samples if s["key"]) == expected, "duplicated or missing work")
    require(Counter(r["status"] for r in state["timers"]) == {"Fired": n}, "timer loss")
    require(Counter(r["status"] for r in state["signals"]) == {"InFlight": 1, "Processed": 3*n-1}, "signal loss")
    broken, = [r for r in state["signals"] if r["status"] == "InFlight"]
    require(broken["payload_json"] == "{broken" and broken["signal_id"] == "input-0" and
            [s["malformed"] for s in samples if s["malformed"]] == ["input-0"], "malformed signal consumed")
    for key, total, limit in zip(("recovered", "fired", "delivered"), (n//4, n, 3*n-1), LIMITS["maintenance_per_turn"]):
        require(sum(s[key] for s in samples) == total and max(s[key] for s in samples) <= limit, key)
    progress = {}
    for queue in ("busy", "minor"):
        rows = [s for s in samples if s["key"] and s["queue"] == queue]
        first = min(s["finished_ns"] for s in rows)
        require(first < LIMITS["first_progress_s"]*10**9, queue)
        progress[queue] = dict(count=len(rows), first_ms=round(first/1e6, 2),
                               max_age_ms=round(max(s["oldest_ns"] for s in rows)/1e6, 2))
    return progress


def trial(binary, store, port, workers, n, interrupt, *, probe=None):
    with tempfile.TemporaryDirectory() as work, (postgres(port) if store == "pg" else nullcontext()) as url:
        t = Trial(Path(work), binary, url)
        t.env = {k: v for k, v in t.env.items() if not k.startswith("OPS_")}
        subprocess.run([binary], cwd=work, env=dict(t.env, OPS_COUNT=str(n)), check=True, timeout=120)
        before = t.state()
        backlog_plans = plans(t)
        require(Counter(r["status"] for r in before["intents"]) == {"InFlight": n//4, "Pending": 3*n//4}, "seed")
        if interrupt:
            profile(t, workers, True)
            require(before == t.state(), "interruption changed backlog")
        samples, metrics = profile(t, workers, probe=probe)
        state = t.state()
        progress = verify(state, samples, n)
        idle, idle_metrics = profile(t, workers, phase="idle")
        require(not any(s["key"] or s["recovered"] or s["fired"] or s["delivered"] or s["malformed"]
                        for s in idle) and state == t.state(), "unexpected replay")
        idle_plans = plans(t)
        # One active lease and no competing clients. Use the same progress
        # checkpoint as the saturated run. Never write into the input journal
        # until after checking the idle restart against its full snapshot.
        control = json.loads(subprocess.check_output([binary], cwd=work, env=dict(t.env, OPS_IDLE="1"), timeout=30))
        after = t.state()
        checks = [r for r in after["audit_log"] if r["workflow_id"] == "heartbeat-control"]
        require(len(control) == sum(r["kind"] == "ActivityHeartbeated" for r in checks) == 64, "idle control")
        for table in state:
            require(state[table] == [r for r in after[table] if r.get("workflow_id") != "heartbeat-control"],
                    f"control interfered with {table}")
        return dict(plans=dict(backlog=backlog_plans, idle=idle_plans), store=store, workers=workers, size=n, interrupted=interrupt, progress=progress,
                    items_per_s=round(750*n/metrics["drain_ms"], 2), active=metrics, idle=idle_metrics,
                    idle_heartbeat_ns=distribution(control), latency_ns={f"{phase}_{op}": distribution(s[op+"_ns"] for s in rows
                                if op != "heartbeat" or s["key"])
                                for phase, rows in [("active", samples), ("idle", idle)]
                                for op in (["claim", "review", "heartbeat"] if phase == "active" else ["claim", "review"])})

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pg-port", type=int, required=True)
    parser.add_argument("--size", type=int, default=128)
    args = parser.parse_args()
    require(args.size in (64, 128, 256), "choose a tested backlog size")
    with tempfile.TemporaryDirectory() as work:
        binary, evaluated = build(Path(work))
        print(json.dumps(dict(limits=LIMITS, evaluated=evaluated, os=platform.platform(),
                              cores=os.cpu_count(), compiler=subprocess.check_output(
                                  ["blood", "--version"], text=True).strip(),
                              sha256=hashlib.sha256(binary.read_bytes()).hexdigest())), flush=True)
        for workers, interrupt in [(1, False), (8, False), (32, False), (8, True)]:
            for store in ("sqlite", "pg"):
                try:
                    result = trial(binary, store, args.pg_port, workers, args.size, interrupt)
                except Exception as exc:
                    raise RuntimeError(f"{store} size={args.size} workers={workers} interrupted={interrupt}") from exc
                print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main()

