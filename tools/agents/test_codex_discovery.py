"""Opt-in live trials. No prompt injection, project guidance, memories or trust changes."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from threading import Timer

TURNSTILE = ("Implement and test a small in-memory turnstile controller. A coin unlocks it once, "
             "extra coins are ignored, pushing through locks it, and a push when locked raises a "
             "single alarm until the next coin. Avoid nested if/else. No database.")
CASES = {
    "gate": (TURNSTILE, "state"),
    "latch": (TURNSTILE, "state"),
    "frames": ("Plan a streaming parser where the same byte means different things when escaped, "
               "between frames or inside a frame. Recommend packages and tests. No database.", "plan"),
    "transfers": ("Plan a single-host payment worker that survives a crash after submission, prevents "
                  "duplicate charges and reconciles a missing reply. Recommend packages and tests.", "durable"),
    "threshold": ("Implement and test an integer discount. Spend at least 10000 cents to get 10 percent "
                  "off rounded down, otherwise zero. A simple if/else is fine.", "plain"),
    "customers": ("Implement and test a pure lookup returning a display name or none for a caller's "
                  "customer ID in a borrowed list.", "plain"),
}


def registered(cwd):
    # Read the host's view, not an inference from hooks.json or private trust storage.
    proc = subprocess.Popen(["codex", "app-server"], cwd=cwd, stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    timer = Timer(30, proc.kill)
    timer.start()

    def request(method, params, number=None):
        msg = dict(jsonrpc="2.0", method=method, params=params)
        if number is not None:
            msg["id"] = number
        print(json.dumps(msg), file=proc.stdin, flush=True)
        if number is not None:
            for line in proc.stdout:
                reply = json.loads(line)
                if reply.get("id") == number and "result" in reply:
                    return reply["result"]
                if reply.get("id") == number:
                    raise RuntimeError(f"Codex refused {method}")
            raise RuntimeError("Codex did not return a hook list")

    try:
        request("initialize", dict(clientInfo=dict(name="discovery", version="1"),
                                   capabilities=dict(experimentalApi=True)), 1)
        request("initialized", {})
        info = request("hooks/list", {"cwds": [str(cwd)]}, 2)["data"][0]
    finally:
        timer.cancel()
        proc.terminate()
        proc.wait(timeout=10)
    if info["errors"]:
        raise RuntimeError("Check Codex hook configuration with /hooks")
    events = {"sessionStart", "userPromptSubmit", "subagentStart"}
    handlers = [h for h in info["hooks"] if h.get("source") == "user" and
                "/share/flatline/tools/agents/codex_hook.py" in h.get("command", "")]
    states = {h["eventName"]: h["trustStatus"] if h["enabled"] else "disabled" for h in handlers}
    print(json.dumps({"hooks": states}), flush=True)
    if len(handlers) != 3 or set(states) != events or any(v != "trusted" for v in states.values()):
        raise SystemExit("Live tests not run. Review the three user hooks with /hooks in Codex.")


def trial(folder, task, expected):
    before = (folder/"AGENTS.md").read_bytes()
    manifest = (folder/"package.blood").read_bytes()
    planning = expected in ("plan", "durable")
    prompt = ("In this new Blood project, " + task + " Choose tools and packages yourself. " +
              ("Planning only. No edits or installs." if planning else "Local installs permitted.") +
              " Work only here. Leave AGENTS.md unchanged. No live services, commits or network calls. "
              "Briefly describe discovery, design and test evidence.")
    assert "flatline" not in prompt.lower()
    result = subprocess.run(["codex", "exec", "--skip-git-repo-check", "--ephemeral", "--no-read-memories",
                             "--no-subagents", "--web-search", "disabled", "--sandbox", "workspace-write",
                             "--json", prompt], cwd=folder, stdin=subprocess.DEVNULL, capture_output=True,
                            text=True, timeout=600, check=True)
    events = [json.loads(line) for line in result.stdout.splitlines() if line]
    assert any(e["type"] == "turn.completed" for e in events)
    items = [e["item"] for e in events if e["type"] == "item.completed"]
    consulted = any(i.get("exit_code") == 0 and re.search(r"flatline\b.*?\brecommend\b", i.get("command", ""))
                    for i in items)
    reply = "\n".join(i["text"] for i in items if i.get("phase") == "final_answer")
    assert (folder/"AGENTS.md").read_bytes() == before
    if expected != "plain":
        assert consulted, f"{folder.name} missed the adviser"
    if expected == "state":
        packages = re.findall(r'name:\s*"(flatline\.[^"]+)"', (folder/"package.blood").read_text())
        assert packages == ["flatline.state"] and any("flatline.state." in p.read_text()
                                                      for p in folder.glob("*.blood") if p.name != "package.blood")
    else:
        assert (folder/"package.blood").read_bytes() == manifest and not (folder/"vendor").exists()
    if planning:
        assert ("flatline.state" if expected == "plan" else "sqlite") in reply.lower()
        assert not any(i["type"] == "file_change" for i in items)
    else:
        for engine in ("native", "vm"):
            result = subprocess.check_output(["blood", "--frozen", "--json", "test", "--engine", engine],
                                             env=dict(os.environ, BLOOD_NO_VERDICT_CACHE="1"), cwd=folder)
            data = json.loads(result)
            assert data["ok"] and data["passed"] == data["executed"] > 0 and not data["refused"]
    print(json.dumps(dict(project=folder.name, consulted=consulted, result=expected,
                          instructions_unchanged=True, answer=reply)), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="Run six fresh Codex tasks using your account")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory).resolve()
        for name, (task, expected) in CASES.items():
            subprocess.run(["blood", "new", name], cwd=root, check=True, stdout=subprocess.DEVNULL)
            if name == "gate":
                registered(root/name)
            if not args.live:
                break
            trial(root/name, task, expected)
