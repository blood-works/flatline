"""Exercise the portable skill without maintainer instructions or demo fixtures."""
from pathlib import Path
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]


def prepare(dest):
    (dest/"dispatch").mkdir()
    (dest/"workspace.blood").write_text('''Workspace {
    members: ["state", "workflow", "dispatch"]
    toolchain: "0.0.28"
}
''')
    for member in ("state", "workflow"):
        shutil.copytree(ROOT/"packages"/member, dest/member, ignore=shutil.ignore_patterns("*_tests.blood"))
    for skill in ("blood", "flatline"):
        shutil.copytree(ROOT/".agents/skills"/skill, dest/".agents/skills"/skill)
    # Retain the original locked package receipts' identifiers. No network or relock.
    deps = re.findall(r'    LockedDep \{\n      name: "(?:schedule|verify)".*?\n    }\n',
                      (ROOT/"package.lock").read_text(), re.S)
    if len(deps) != 2:
        raise ValueError("Review consumer dependency closure")
    (dest/"package.lock").write_text("Lock {\n  deps: [\n" + "".join(deps) + "  ]\n}\n")
    (dest/"dispatch/package.blood").write_text('''Package {
    name: "dispatch"
    version: "0.1.1"
    caps: []
    deps: [
        Dep { name: "flatline.state", source: .Path { path: "../state" } }
    ]
}
''')
    (dest/"dispatch/decision.blood").write_text("namespace dispatch\n")
    (dest/"assignment.md").write_text("""Implement a pure dispatch approval machine in dispatch/decision.blood
and add tests in dispatch/decision_tests.blood. Use Flatline's public API.
Expose Dispatch {}, Phase { Draft, Waiting, Sent }, Event { Approve, Receipt },
and Command { Send }. Start in Draft. Only the first approval emits Send and
moves to Waiting. Receipt while Waiting completes quietly. Ignore repeated
approvals and duplicate receipts. Reject a premature receipt. Preserve state
and emit no commands for ignored or rejected events. Support run_events and
enumerate only the two state-changing events from their respective states.
Use the local Blood and Flatline skills. No edits outside dispatch/.
""")


if __name__ == "__main__":
    if len(sys.argv) == 1:
        dest = Path(tempfile.mkdtemp(prefix="flatline-consumer-"))
        prepare(dest)
        print(dest)
    else:
        with tempfile.TemporaryDirectory() as folder:
            dest = Path(folder)
            prepare(dest)
            candidate = (ROOT/"tools/agents/dispatch.blood.in" if sys.argv[1] == "--check"
                         else Path(sys.argv[1])/"dispatch/decision.blood")
            shutil.copy2(candidate, dest/"dispatch/decision.blood")
            shutil.copy2(ROOT/"tools/agents/acceptance.blood.in", dest/"dispatch/acceptance_tests.blood")
            for engine in ("native", "vm"):
                cmd = ["blood", "--frozen", "--json", "test", "--engine", engine, "dispatch/acceptance_tests.blood"]
                result = subprocess.run(cmd, cwd=dest, env=dict(os.environ, BLOOD_NO_VERDICT_CACHE="1"),
                                        stdout=subprocess.PIPE, timeout=180)
                data = json.loads(result.stdout)
                if (result.returncode or not data["ok"] or data["passed"] != 2 or data["executed"] != 2 or
                        data["cached"] or data["skipped"] or data["refused"]):
                    raise ValueError(data)
                print(engine, "passed both consumer acceptance tests")
