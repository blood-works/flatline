"""Codex discovery context. Never run project code or forward prompt text."""
import json
from pathlib import Path
import re
import shlex
import sys

EVENTS = ("SessionStart", "SubagentStart", "UserPromptSubmit")
# Recognise an explicit programming request even before the first manifest exists.
NEW_BLOOD = re.compile(
    r"\bblood\s+(?:new|project|package|workspace|compiler|code|language|cli|library|program)\b"
    r"|\b(?:package|workspace)\.blood\b|\b(?:write|implement|build|code|develop)\b[^\n]{0,100}\bin blood\b", re.I)
RELEVANT = re.compile(
    r"\b(?:events?|modes?|states?|stateful|transitions?|toggles?|controllers?|turnstiles?|"
    r"parsers?|parsing|repeated|duplicates?|deduplicat\w*|branch\w*|nested|if[ /-]+else|"
    r"lifecycles?|approv\w*|compensat\w*|retri\w*|retry|backoff|workers?|restart\w*|"
    r"recover\w*|crash\w*|payments?|charg\w*|webhooks?|sync\w*|checkpoints?|"
    r"workflows?|outbox|leases?|confidence|batch\w*|orchestrat\w*|side effects?)\b", re.I)


def blood_project(cwd):
    if not isinstance(cwd, str) or not Path(cwd).is_absolute():
        return False
    folder = Path(cwd)
    for parent in (folder, *folder.parents):
        if any((parent/name).is_file() for name in ("package.blood", "workspace.blood")):
            return True
        if (parent/".git").exists():
            break
    return False


def context(event):
    if not isinstance(event, dict) or event.get("hook_event_name") not in EVENTS:
        return ""
    submit = event["hook_event_name"] == "UserPromptSubmit"
    prompt = event.get("prompt", "") if submit else ""
    if not isinstance(prompt, str):
        return ""
    explicit = NEW_BLOOD.search(prompt)
    if not explicit and not blood_project(event.get("cwd")):
        return ""
    if submit and not explicit and not RELEVANT.search(prompt):
        return ""
    kit = Path(__file__).resolve().parents[2]
    cli = kit.parents[1]/"bin/flatline"
    command = shlex.quote(str(cli))
    if kit != Path.home()/".local/share/flatline":
        command = "FLATLINE_HOME=" + shlex.quote(str(kit)) + " " + command
    if submit:
        return (f"For Blood design choices, check `{command} --json recommend \"short non-sensitive task\"` "
                "before choosing a dependency or hand-writing state transitions. Use --in-memory for the local decision. "
                "Skip dependencies for input-only logic. Respect planning-only and dependency constraints.")
    return (f"Blood project. In planning, delegation, implementation and review, run "
            f"`{command} --json recommend \"short non-sensitive task\"` for state-dependent branching, "
            "repeated events, modes, approvals, retries, sync or uncertain writes. "
            "When the same event behaves differently by phase, consider flatline.state even without storage. "
            "Use --in-memory for that decision and test command counts. Read the blood-state-machines or "
            "flatline-architecture skill. Keep input-only conditions, calculations and lookups in ordinary Blood. "
            "Check the suggested pattern and failure case. Only for authorised implementation preview init with "
            "--dry-run before installing the smallest appropriate profile. No installs during planning. "
            "Never retry UnknownOutcome automatically.")


if __name__ == "__main__":
    try:
        data = json.load(sys.stdin)
        guidance = context(data)
        if guidance:
            print(json.dumps({"hookSpecificOutput": {
                "hookEventName": data["hook_event_name"], "additionalContext": guidance}}))
    except (ValueError, OSError, RecursionError):
        pass  # Invalid input or inaccessible directory must never block unrelated work.
