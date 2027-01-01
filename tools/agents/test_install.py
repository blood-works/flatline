"""Exercise the built CLI and a fresh user kit in isolated Blood projects."""
from pathlib import Path
import hashlib
import json
import os
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]


def snapshot(folder):
    return {f.relative_to(folder): hashlib.sha256(f.read_bytes()).digest()
            for f in folder.rglob("*") if f.is_file()}


def check(root, binary):
    prefix = root/"local kit"
    skills = root/"skills"
    kit = prefix/"share/flatline"
    cli = prefix/"bin/flatline"
    env = dict(os.environ, CODEX_HOME=str(root/"codex"), FLATLINE_HOME=str(kit), BLOOD_NO_VERDICT_CACHE="1",
               FLATLINE_SQLITE_PATH=str(root/"unexpected.db"), FLATLINE_PG_URL="invalid")

    def run(*argv, cwd=root, fail=False):
        proc = subprocess.run(argv, cwd=cwd, env=env, text=True, capture_output=True, timeout=300)
        assert (proc.returncode != 0) == fail, (argv, proc.stderr[:1200], proc.stdout[:300])
        if fail:
            error = json.loads(proc.stderr)
            assert error["ok"] is False and error["error"], error
            return error["error"]
        return json.loads(proc.stdout) if "--json" in argv else proc.stdout

    def init(app, profile, *options, **kwargs):
        return run(cli, "--json", "init", "--project", app, "--profile", profile, *options, **kwargs)

    install = [sys.executable, ROOT/"tools/agents/install.py", "--binary", binary, "--prefix",
               prefix, "--skills-dir", skills, "--json"]
    config = root/"codex/hooks.json"
    config.parent.mkdir()
    foreign = {"hooks": [{"type": "command", "command": "echo unrelated"}]}
    original_config = {"description": "Keep", "hooks": {"SessionStart": [foreign], "Stop": [foreign]}}
    config.write_text(json.dumps(original_config))
    record = run(*install)
    first = config.read_bytes()
    assert record["ok"] and run(*install) == record and config.read_bytes() == first
    hooks = json.loads(first)["hooks"]
    assert hooks["SessionStart"][0] == foreign and hooks["Stop"] == [foreign]
    assert record["codex_hooks"]["events"] == ["SessionStart", "SubagentStart", "UserPromptSubmit"]
    assert not (root/"AGENTS.md").exists()
    assert run(*install, "--no-codex-hooks").get("codex_hooks") is None and config.read_bytes() == first
    assert run(*install, "remove-hooks")["ok"] and json.loads(config.read_text()) == original_config
    assert run(*install, "remove-hooks")["ok"] and json.loads(config.read_text()) == original_config
    config.write_text('{"hooks": {"SessionStart": "bad"}}')
    assert "Expected an array" in run(*install, fail=True)
    assert config.read_text() == '{"hooks": {"SessionStart": "bad"}}'
    config.write_text(json.dumps(original_config))
    assert run(*install) == record and config.read_bytes() == first
    other = root/"alternative"
    alt = run(*install, "--codex-home", other)
    assert alt["codex_hooks"]["path"] == str(other/"hooks.json") and config.read_bytes() == first
    assert (other/"hooks.json").stat().st_mode & 0o777 == 0o600

    def trigger(event, cwd, prompt=""):
        handler = hooks[event][-1]["hooks"][0]
        data = dict(cwd=str(cwd), hook_event_name=event, prompt=prompt)
        # Test the exact registered command, including quoting for the custom prefix.
        proc = subprocess.run(["/bin/sh", "-c", handler["command"]], input=json.dumps(data), cwd=cwd,
                              capture_output=True, text=True, check=True, timeout=handler["timeout"])
        assert not proc.stderr
        if not proc.stdout:
            return ""
        payload = json.loads(proc.stdout)
        assert list(payload) == ["hookSpecificOutput"]
        info = payload["hookSpecificOutput"]
        assert info["hookEventName"] == event
        return info["additionalContext"]

    ordinary = root/"ordinary"
    ordinary.mkdir()
    for event in record["codex_hooks"]["events"]:
        assert not trigger(event, ordinary, "payment and restart")
    assert not trigger("UserPromptSubmit", ordinary, "Review a blood pressure report")
    assert "recommend" in trigger("UserPromptSubmit", ordinary, "Create a new Blood project")
    for folder in record["discovery"]:
        assert (Path(folder)/"SKILL.md").is_file()
    assert run("blood", "--frozen", "--json", "check", cwd=kit)["ok"]
    contract = json.loads((kit/"apps/web/public/flatline.json").read_text())
    assert contract["codex"]["events"] == record["codex_hooks"]["events"]
    cases = [
        ("in-memory wizard with repeated events", "state", "state"),
        ("pure low confidence routing to human review", "patterns", "patterns"),
        ("SharePoint sync after restart, webhook throttling and human review", "workflow", "sqlite,patterns"),
        ("distributed workers, payment with lost reply", "workflow", "pg,runner"),
        ("reserve stock, charge card and compensate", "workflow", "sqlite,patterns"),
        ("in-memory lookup by customer id", "none", None),
        ("simple if/else to calculate a discount", "none", None),
        ("read only payment report", "none", None),
        ("retry a safe GET", "schedule", None),
        ("unknown operation", "clarify", None),
    ]
    for task, approach, profile in cases:
        plan = run(cli, "--json", "recommend", task)
        assert plan["approach"] == approach and plan["blood"] == contract["blood"], plan
        assert plan["flatline"] == contract["version"] == record["flatline"]
        if profile:
            assert plan["init"] == ["flatline", "--json", "init", "--profile", profile]
            if profile == "state":
                assert len(plan["skill_examples"]) == 1 and (kit/plan["skill_examples"][0]).is_file()
            assert [x["id"] for x in plan["examples"]] == plan["catalogue_ids"]
            for example in plan["examples"]:
                assert example["scope"] and example["symbol"] and "test" in example["test_args"]
            assert plan["patterns"] and all(p["example"] in plan["catalogue_ids"] for p in plan["patterns"])
        else:
            assert not (plan["init"] or plan["packages"] or plan["patterns"])
    assert not (root/"unexpected.db").exists()

    run("blood", "new", "modes")
    app = root/"modes"
    nested = app/"src"
    nested.mkdir()
    original = snapshot(app)
    for folder in (app, nested):
        for event in ("SessionStart", "SubagentStart"):
            message = trigger(event, folder)
            assert str(cli) in message and "flatline.state" in message and "input-only" in message
    assert not trigger("UserPromptSubmit", app, "Change the greeting")
    private = "do-not-echo-123"
    message = trigger("UserPromptSubmit", app, "Repeated events and payment " + private)
    assert "recommend" in message and private not in message
    assert snapshot(app) == original
    for profile in ["state", "patterns", "workflow", "sqlite", "runner", "pg"]:
        before = snapshot(app)
        result = init(app, profile, "--dry-run")
        assert result["planned_files"] and not result["files_changed"] and before == snapshot(app)
        actual = init(app, profile)
        assert actual["checked"] and actual["smoke_tests"] == 1
        assert actual["files_changed"] == result["planned_files"] and actual["packages"] == result["packages"]
        assert (app/"vendor/flatline/LICENSE-MIT").is_file()
        assert snapshot(app)[Path("AGENTS.md")] == original[Path("AGENTS.md")]
        if profile == "state":
            assert actual["packages"] == ["flatline.state"] and not actual["added_caps"]
            assert snapshot(app)[Path("main.blood")] == original[Path("main.blood")]
            assert not (app/"vendor/flatline/workflow").exists()
            source = app/".agents/skills/blood-state-machines/references/turnstile.blood.in"
            (app/"main.blood").write_bytes(source.read_bytes())
            for engine in ["native", "vm"]:
                tests = run("blood", "--frozen", "--json", "test", "--engine", engine, "main.blood", cwd=app)
                assert tests["passed"] == tests["executed"] == 2 and tests["ok"]
    before = snapshot(app)
    assert init(app, "pg,runner,sqlite,patterns")["files_changed"] == 0 and before == snapshot(app)
    edited = app/"vendor/flatline/state/machine.blood"
    edited.write_text(edited.read_text() + "\n// local edit\n")
    before = snapshot(app)
    assert "Different vendored" in init(app, "state", fail=True) and before == snapshot(app)

    workspace = root/"space"
    workspace.mkdir()
    run("blood", "new", "first", cwd=workspace)
    run("blood", "new", "second", cwd=workspace)
    first = workspace/"first"
    sibling = snapshot(workspace/"second")
    work = workspace/"workspace.blood"
    work.write_text('Workspace { members: ["first", "second"] toolchain: "0.0.27" }\n')
    before = snapshot(workspace)
    assert "Incompatible toolchain" in init(first, "state", fail=True) and before == snapshot(workspace)
    work.write_text('Workspace { members: ["first", "second"] }\n')
    main = first/"main.blood"
    valid = main.read_text()
    main.write_text(valid + "\npub fn broken(\n")
    before = snapshot(workspace)
    assert "failed" in init(first, "state", fail=True) and before == snapshot(workspace)
    main.write_text(valid)
    assert "recommend" in trigger("SubagentStart", workspace)
    assert init(first, "sqlite,patterns")["checked"]
    assert not (workspace/"AGENTS.md").exists()
    assert sibling == snapshot(workspace/"second")
    assert (workspace/".agents/skills/flatline-review/SKILL.md").is_file()
    assert not (root/"unexpected.db").exists()
    print("Verified discovery, 10 recommendation cases, 3 hooks, unchanged instructions, 6 profiles, staged checks, conflicts and workspace installs.")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        check(Path(folder).resolve(), Path(sys.argv[1]).resolve(strict=True))
