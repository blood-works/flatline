"""Check a packaged developer CLI in a fresh apps/ + packages/ consumer workspace."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

app = Path(__file__).resolve().parents[1]
binary = Path(sys.argv[1]).resolve()
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp).resolve()
    workspace = root / "workspace"
    client = workspace / "apps/checkout"
    sibling = workspace / "packages/stock"
    package = root / "CLI package"
    env = dict(os.environ, FLATLINE_NO_UPDATE="1", CODEX_HOME=str(root / "codex"),
               FLATLINE_CONFIG_DIR=str(root / "config"), BLOOD_NO_VERDICT_CACHE="1")

    def run(*args, cwd=root):
        return subprocess.check_output(args, cwd=cwd, env=env, text=True, timeout=300)

    def snapshot(folder):
        return {p.relative_to(folder): p.read_bytes() for p in folder.rglob("*") if p.is_file()}

    run("sh", app / "scripts/package.sh", package, binary)
    cli = package / "flatline"
    for folder in (client, sibling):
        folder.parent.mkdir(parents=True)
        run("blood", "new", folder.name, cwd=folder.parent)
    (workspace / "workspace.blood").write_text('Workspace { members: ["apps/checkout", "packages/stock"] }\n')
    before = snapshot(workspace)
    instructions = before.get(Path("apps/checkout/AGENTS.md"))
    original = snapshot(sibling)
    result = json.loads(run(cli, "--json", "recommend", "--in-memory", "repeated events in a wizard"))
    assert result["packages"] == ["flatline.state"] and result["examples"]
    for example in result["examples"]:
        path = Path(example["test_args"][3])
        assert path.parts[0] in ("apps", "packages") and (app.parents[1] / path).is_file()
    assert json.loads(run(cli, "--json", "recommend", "convert Celsius to Fahrenheit"))["approach"] == "none"
    init = [cli, "--json", "init", "--project", client, "--profile", "sqlite,patterns,runner,pg"]
    preview = json.loads(run(*init, "--dry-run"))
    assert preview["checked"] and preview["planned_files"] and snapshot(workspace) == before
    installed = json.loads(run(*init))
    assert installed["smoke_tests"] == 1 and installed["files_changed"] == preview["planned_files"]
    assert '../../vendor/flatline/state' in (client / "package.blood").read_text()
    assert len(list((workspace / "vendor/flatline").rglob("package.blood"))) == 6
    assert snapshot(sibling) == original and snapshot(client).get(Path("AGENTS.md")) == instructions
    assert not (workspace / "AGENTS.md").exists()
    assert (workspace / ".agents/skills/flatline/SKILL.md").is_file()
    assert json.loads(run(*init))["files_changed"] == 0
    run("blood", "--frozen", "check", cwd=workspace)
    print("Verified packaged recommendations, preview, six profiles, sibling preservation and repeat installation.")
