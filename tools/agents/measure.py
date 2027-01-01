#!/usr/bin/env python3
"""Benchmark only. Forward arguments to Blood unchanged and record compact evidence."""
import hashlib
import json
from pathlib import Path
import os
import subprocess
import sys
import time

args = sys.argv[1:]
session = json.loads(Path("assignment.json").read_text())
digest = hashlib.sha256(Path(session["file"]).read_bytes()).hexdigest()
start = time.time()
env = dict(os.environ, BLOOD_NO_VERDICT_CACHE="1")
for key in ("FLATLINE_PG_URL", "FLATLINE_SQLITE_PATH", "DATABASE_URL"):
    env.pop(key, None)
result = subprocess.run(["blood", *args], capture_output=True, env=env)
event = dict(args=args, source=digest, start=start, seconds=round(time.time()-start, 3),
             exit=result.returncode, output_bytes=len(result.stdout)+len(result.stderr))
try:
    reply = json.loads(result.stdout)
    for key in ("ok", "picked", "executed", "cached", "passed", "failed", "skipped", "refused"):
        if type(reply.get(key)) in (bool, int):
            event[key] = reply[key]
except (ValueError, AttributeError):
    pass
with open("measurements.jsonl", "a") as log:
    print(json.dumps(event), file=log)
sys.stdout.buffer.write(result.stdout)
sys.stderr.buffer.write(result.stderr)
sys.exit(result.returncode)
