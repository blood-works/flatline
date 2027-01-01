#!/usr/bin/env python3
"""Install a matched user kit, or stage and verify an offline Blood project."""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
VERSION = "0.1.1"
BLOOD = "0.0.28"
DISCOVERY = ("flatline-architecture", "blood-state-machines")
SKILLS = ("blood", *DISCOVERY, "flatline-patterns", "flatline", "flatline-review")
FOLDERS = {"state": "state", "workflow": "workflow", "patterns": "patterns",
           "sqlite": "stores/sqlite", "runner": "runner", "pg": "stores/pg"}
MARK = "flatline-kit.json"
GUIDE = b"""
<!-- flatline:discovery -->
In Blood projects, during planning, delegation, implementation and review,
check whether behaviour depends on the current state or earlier events.
For repeated events, nested branches, modes, lifecycles, sync or external effects,
run `flatline --json recommend "brief description"` before choosing dependencies.
Try ~/.local/bin/flatline if needed. Use --in-memory for local decisions.
Read the installed blood-state-machines or flatline-architecture skill.
Prefer flatline.state for in-memory machines with guarded transitions, ignored
repeats and command counts. Keep simple if/else, conversion, search and CRUD
in ordinary Blood. Review the suggested patterns, evidence and failure test.
For authorised implementation preview the selected init command with --dry-run
before applying. Never install for planning alone or automatically retry UnknownOutcome.
"""


def require(ok, message):
    if not ok:
        raise ValueError(message)


def run(folder, *args):
    env = dict(os.environ, BLOOD_NO_VERDICT_CACHE="1")
    for key in ("FLATLINE_SQLITE_PATH", "FLATLINE_PG_URL", "DATABASE_URL"):
        env.pop(key, None)
    proc = subprocess.run(args, cwd=folder, capture_output=True, text=True, env=env, timeout=300)
    if proc.returncode:
        raise ValueError(" ".join(args[:4]) + " failed. " + (proc.stderr + proc.stdout)[:1800])
    return proc.stdout


def check_version(folder):
    require(run(folder, "blood", "--version").startswith("blood " + BLOOD + " "),
            f"Flatline {VERSION} requires Blood {BLOOD}")
    require((ROOT/".agents/skills/blood/.version").read_text().strip() == BLOOD,
            "Incompatible Blood skill")


def members(text):
    match = re.search(r'\bmembers\s*:\s*\[([^\]]*)\]', text)
    require(match, "Expected explicit workspace members")
    items = re.sub(r"//[^\n]*", "", match[1])
    require(not re.sub(r'"[^"]+"|[,\s]+', "", items), "Expected explicit member paths")
    paths = re.findall(r'"([^"]+)"', items)
    require(all(isinstance(name, str) and name and not Path(name).is_absolute()
                and ".." not in Path(name).parts for name in paths), "Unsafe workspace member")
    return paths


def transfer_sources(src, dest, tests=True):
    dest.mkdir(parents=True, exist_ok=True)
    for file in src.iterdir():
        if file.suffix not in (".blood", ".c", ".h") or not file.is_file():
            continue
        if not tests and (file.name.endswith(("_tests.blood", "_spec.blood")) or file.name == "tests.blood"):
            continue
        if not tests and file.name == "package.blood":
            text = re.sub(r'(?ms)^    test_(?:deps|caps): \[.*?\]\s*?\n(?=    deps:|})', '', file.read_text())
            (dest/file.name).write_text(text)
        else:
            shutil.copy2(file, dest/file.name)


def safe_path(root, relative):
    path = root/relative
    require(path.resolve() == path and path.is_relative_to(root), f"Refusing linked path {path}")
    return path


@contextmanager
def transaction():
    # Replace individual files atomically. Roll back this run on validation or I/O failure.
    changes = []
    made = []
    def write(path, data, mode=0o644):
        previous = path.read_bytes() if path.exists() else None
        if previous == data:
            return
        missing = []
        parent = path.parent
        while not parent.exists():
            missing.append(parent)
            parent = parent.parent
        for folder in reversed(missing):
            folder.mkdir()
            made.append(folder)
        original_mode = path.stat().st_mode & 0o777 if previous is not None else mode
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
            tmp.write(data)
        temp = Path(tmp.name)
        try:
            temp.chmod(original_mode)
            temp.replace(path)
        finally:
            temp.unlink(missing_ok=True)
        changes.append((path, previous))
    try:
        yield write
    except BaseException:
        for path, previous in reversed(changes):
            if previous is None:
                path.unlink(missing_ok=True)
            else:
                path.write_bytes(previous)
        for folder in reversed(made):
            if not any(folder.iterdir()):
                folder.rmdir()
        raise


HOOK_EVENTS = ("SessionStart", "SubagentStart", "UserPromptSubmit")


def unique_fields(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), "Duplicate JSON key in hooks.json")
    return result


def configure_hooks(args, kit, write, remove=False, *, binary=None):
    # Only change exact Flatline entries. Leave unrelated groups and trust decisions alone.
    home = args.codex_home.expanduser()
    require(home.is_absolute(), "Codex home must be absolute")
    path = safe_path(home.resolve(), "hooks.json")
    before = path.read_bytes() if path.exists() else None
    config = json.loads(before, object_pairs_hook=unique_fields) if before is not None else {}
    require(isinstance(config, dict), "Expected an object in hooks.json")
    hooks = config.setdefault("hooks", {})
    require(isinstance(hooks, dict), "Expected hooks to be an object")
    if binary is None:
        script = safe_path(kit, "tools/agents/codex_hook.py")
        command = shlex.join([sys.executable, "-I", "-S", "-B", str(script)])
        marker = shlex.quote(str(script))
    else:
        command = marker = shlex.join([str(binary), "hook"])
    entry = {"hooks": [{"type": "command", "command": command, "timeout": 3}]}
    changed = False
    for event in HOOK_EVENTS:
        groups = hooks.get(event, [])
        require(isinstance(groups, list), f"Expected an array for {event}")
        found = False
        for group in groups.copy():
            require(isinstance(group, dict) and isinstance(group.get("hooks"), list),
                    f"Invalid group in {event}")
            for item in group["hooks"]:
                require(isinstance(item, dict), f"Invalid handler in {event}")
                if marker not in str(item.get("command", "")):
                    continue
                require(not found and group == entry, f"Review modified or duplicate Flatline handler in {event}")
                found = True
                if remove:
                    groups.remove(group)
                    changed = True
                    if not groups:
                        del hooks[event]
        if not found and not remove:
            hooks.setdefault(event, []).append(entry)
            changed = True
    if changed:
        require((path.read_bytes() if path.exists() else None) == before, "Concurrent hooks.json edit")
        write(path, (json.dumps(config, indent=2) + "\n").encode(), 0o600)
    return dict(path=str(path), events=[] if remove else list(HOOK_EVENTS),
                review="Removed Flatline registrations" if remove else
                "Review new or changed commands with /hooks in Codex. Registration does not grant trust.")


def install(args):
    check_version(ROOT)
    prefix = args.prefix.expanduser().resolve()
    kit = safe_path(prefix, "share/flatline")
    binary = safe_path(prefix, "bin/flatline")
    skills = args.skills_dir.expanduser().resolve()
    discovery = [safe_path(skills, name) for name in DISCOVERY]
    owned = (kit/MARK).is_file() and json.loads((kit/MARK).read_text()).get("binary") == str(binary)
    require(owned or not (kit.exists() or binary.exists()), "A different CLI or kit already exists. Choose a clean --prefix.")
    for folder in discovery:
        require(not folder.exists() or ((folder/MARK).is_file() and
                json.loads((folder/MARK).read_text()).get("kit") == str(kit)),
                f"Existing discovery skill is unmanaged at {folder}")
    with tempfile.TemporaryDirectory() as folder:
        stage = Path(folder)
        exe = stage/"flatline"
        if args.binary:
            shutil.copy2(args.binary.resolve(), exe)
        else:
            run(ROOT, "blood", "pkg", "fetch")
            run(ROOT, "blood", "--frozen", "build", "flatline.cli.main", "-o", str(exe))
        require(run(stage, str(exe), "--version").strip() == VERSION, "CLI version mismatch")
        sample = json.loads(run(stage, str(exe), "--json", "recommend", "approval lifecycle"))
        require(sample["blood"] == BLOOD and sample["approach"] == "state", "CLI discovery probe failed")
        payload = stage/"kit"
        payload.mkdir()
        for path in ["workspace.blood", "package.lock", "blood-lint.json", "LICENSE-MIT", "LICENSE-APACHE",
                     "tools/agents/install.py", "tools/agents/codex_hook.py", "apps/web/public/flatline.json"]:
            (payload/path).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT/path, payload/path)
        for name in members((ROOT/"workspace.blood").read_text()):
            transfer_sources(ROOT/name, payload/name)
        for name in SKILLS:
            shutil.copytree(ROOT/".agents/skills"/name, payload/".agents/skills"/name)
        record = dict(flatline=VERSION, blood=BLOOD, binary=str(binary), kit=str(kit), discovery=list(map(str, discovery)))
        (payload/MARK).write_text(json.dumps(record, indent=2) + "\n")
        with transaction() as write:
            if args.guide_dir:
                path = guide_path(args.guide_dir)
                record["guide"] = str(path)
                write(path, guidance(path))
            for path in payload.rglob("*"):
                if path.is_file():
                    write(safe_path(kit, path.relative_to(payload)), path.read_bytes())
            write(binary, exe.read_bytes(), 0o755)
            for folder in discovery:
                skill = payload/".agents/skills"/folder.name
                for path in skill.rglob("*"):
                    if path.is_file():
                        write(safe_path(folder, path.relative_to(skill)), path.read_bytes())
                write(folder/MARK, (payload/MARK).read_bytes())
            if not args.no_codex_hooks:
                record["codex_hooks"] = configure_hooks(args, kit, write)
        return record


def guide_path(folder):
    root = folder.expanduser().resolve(strict=True)
    require(root.is_dir() and root not in (Path.home(), Path("/")), "Choose a specific projects directory")
    return safe_path(root, "AGENTS.md")


def guidance(path):
    text = path.read_bytes() if path.exists() else b""
    return text if b"<!-- flatline:discovery -->" in text else text + GUIDE


# Find only direct list fields. Nested dependency caps, strings and comments
# must never be treated as the application's own capability ceiling.
def list_field(text, field):
    depth = 0
    for token in re.finditer(r'//[^\n]*|"(?:\\.|[^"\\])*"|[{}]|\b(\w+)\s*:\s*\[', text):
        if depth == 1 and token[1] == field:
            return token
        depth += (token[0] == "{") - (token[0] == "}")
    return None


def extend(text, field, items):
    if not items:
        return text
    match = list_field(text, field)
    if match:
        depth = 1
        for token in re.finditer(r'//[^\n]*|"(?:\\.|[^"\\])*"|\[|\]', text[match.end():]):
            depth += (token[0] == "[") - (token[0] == "]")
            if depth == 0:
                end = match.end() + token.start()
                return text[:end] + "\n        " + "\n        ".join(items) + "\n    " + text[end:]
        raise ValueError("Unclosed list " + field)
    end = text.rfind("}")
    require(end >= 0, "Expected Blood manifest")
    return text[:end] + "\n    " + field + ": [\n        " + "\n        ".join(items) + "\n    ]\n" + text[end:]


def locked(text):
    return {name: digest for name, digest in re.findall(r'LockedDep\s*\{\s*name: "([^"]+)"[^}]*?hash: "([^"]+)"', text)}


def seed_lock(stage, existing):
    # A sandbox can read the package cache even when Blood cannot update
    # its mirror. Offer the tested receipts and let Blood verify and prune.
    release = (ROOT/"package.lock").read_text()
    if not existing.exists():
        (stage/"package.lock").write_text(release)
        return
    text = existing.read_text()
    entries = re.findall(r'    LockedDep \{\n.*?\n    \}\n', release, re.S)
    present = locked(text)
    missing = "".join(entry for entry in entries if locked(entry).keys().isdisjoint(present))
    deps = list_field(text, "deps")
    if deps and missing:
        text = text[:deps.end()] + "\n" + missing + text[deps.end():]
    (stage/"package.lock").write_text(text)


def verify(stage, app, namespace):
    run(stage, "blood", "--frozen", "check")
    probe = stage/app/"flatline_setup_tests.blood"
    require(not probe.exists(), "Reserved setup test path already exists")
    probe.write_text('namespace ' + namespace + '\n\ntest "installation verifies an accepted decision" {\n'
                     '    let step = flatline.state.accept_quiet<u64, u64>(1)\n'
                     '    assert step.is_accepted()\n}\n')
    data = json.loads(run(stage, "blood", "--frozen", "--json", "test", str(probe.relative_to(stage))))
    require(data["ok"] and data["executed"] == data["passed"] == 1 and not data["refused"] and not data["skipped"],
            "Installation smoke test did not execute")
    probe.unlink()


def initialise(args):
    target = args.project.expanduser().resolve(strict=True)
    require((target/"package.blood").is_file(), "Use --project with a Blood package directory")
    root = next((p for p in (target, *target.parents) if (p/"workspace.blood").is_file()), target)
    app = target.relative_to(root)
    work = safe_path(root, "workspace.blood")
    workspace = work.read_text() if work.exists() else 'Workspace {\n    members: [\n        "."\n    ]\n}\n'
    original = members(workspace)
    require(str(app) in original, "Target must be an explicit member of this workspace")
    manifest = safe_path(root, app/"package.blood").read_text()
    name = re.search(r'\bname\s*:\s*"([\w.]+)"', manifest)
    require(name and not name[1].startswith("flatline."), "Choose an application package")
    for pin in re.findall(r'\btoolchain\s*:\s*"([^"]+)"', workspace + manifest):
        require(pin == BLOOD, "Incompatible toolchain pin " + pin)
    check_version(root)
    if args.profile == "guide":
        path = guide_path(target)
        data = guidance(path)
        changed = int(not path.exists() or path.read_bytes() != data)
        if not args.dry_run and changed:
            with transaction() as write:
                write(path, data)
        return dict(flatline=VERSION, blood=BLOOD, project=str(target), packages=[], guide=str(path),
                    files_changed=0 if args.dry_run else changed, planned_files=changed,
                    dry_run=args.dry_run, checked=False, smoke_tests=0)
    cache = Path(os.environ.get("XDG_CACHE_HOME") or Path.home()/".cache")/"blood/v1/pkgs"
    blood_env = {}
    if cache.is_absolute() and cache.is_dir() and "BLOOD_PKG_CACHE" not in os.environ:
        os.environ["BLOOD_PKG_CACHE"] = str(cache)
        if not os.access(cache, os.W_OK):
            blood_env["BLOOD_PKG_CACHE"] = str(cache)
    if not re.search(r'\btoolchain\s*:', workspace):
        workspace = workspace[:workspace.rfind("}")] + f'\n    toolchain: "{BLOOD}"\n}}\n'
    requested = set(args.profile.split(","))
    require(requested <= FOLDERS.keys(), "Unknown profile. Choose " + ", ".join(FOLDERS))
    requested.add("state")
    if requested.intersection({"sqlite", "runner", "pg"}):
        requested.add("workflow")
    vendor = Path("vendor/flatline")
    existing_lock = safe_path(root, "package.lock")
    before = locked(existing_lock.read_text()) if existing_lock.exists() else {}
    planned = {}
    def plan(rel, data):
        path = safe_path(root, rel)
        prior = path.read_bytes() if path.exists() else None
        if prior != data:
            planned[path] = (prior, data)
    with tempfile.TemporaryDirectory() as folder:
        stage = Path(folder)
        for licence in ("LICENSE-MIT", "LICENSE-APACHE"):
            data = (ROOT/licence).read_bytes()
            old = safe_path(root, vendor/licence)
            require(not old.exists() or old.read_bytes() == data, f"Different licence at {old}")
            plan(vendor/licence, data)
        for member in original:
            transfer_sources(safe_path(root, member), stage/member)
        seed_lock(stage, existing_lock)
        deps, extra, caps, packages = [], [], set(), []
        for profile, source in FOLDERS.items():
            if profile not in requested:
                continue
            rel = vendor/source
            out = stage/rel
            transfer_sources(ROOT/"packages"/source, out, tests=False)
            for path in out.iterdir():
                old = safe_path(root, rel/path.name)
                require(not old.exists() or old.read_bytes() == path.read_bytes(), f"Different vendored source at {old}")
                plan(rel/path.name, path.read_bytes())
            if str(rel) not in original:
                extra.append(json.dumps(str(rel)))
            text = (out/"package.blood").read_text()
            package = re.search(r'name: "([^"]+)"', text)[1]
            packages.append(package)
            ceiling = re.search(r'\bcaps: (\[[^\]]*\])', text)[1]
            caps.update(re.findall(r'\.\w+', ceiling))
            path = os.path.relpath(root/rel, target)
            if re.search(r'\bname\s*:\s*"' + re.escape(package) + '"', manifest):
                require(f'path: "{path}"' in manifest, "Existing dependency has another source for " + package)
            else:
                deps.append(f'Dep {{ name: "{package}", source: .Path {{ path: "{path}" }}, caps: {ceiling} }}')
        workspace = extend(workspace, "members", extra)
        if "pg" in requested and not re.search(r'via:\s*\["pg",\s*"tls.io"\]', workspace):
            workspace = extend(workspace, "grants", ['Grant { source: .Blood, via: ["pg", "tls.io"], caps: [.Fs, .Net] }'])
        manifest = extend(manifest, "deps", deps)
        current = list_field(manifest, "caps")
        existing = manifest[current.end():].split("]", 1)[0] if current else ""
        missing = caps - set(re.findall(r'\.\w+', re.sub(r"//[^\n]*", "", existing)))
        if missing and not current and re.search(r'\bentry\s*:', manifest):
            missing.add(".Stdio")  # Keep the greeting executable created by blood new usable.
        manifest = extend(manifest, "caps", sorted(missing))
        for path, text in [(Path("workspace.blood"), workspace), (app/"package.blood", manifest)]:
            (stage/path).write_text(text)
            plan(path, text.encode())
        run(stage, "blood", "pkg", "lock", "--offline")
        lock = (stage/"package.lock").read_text()
        after = locked(lock)
        require(before.items() <= after.items(), "Would replace existing locked dependencies")
        pins = locked((ROOT/"package.lock").read_text())
        require(all(pins.get(k, v) == v for k, v in after.items()), "Dependency conflicts with the tested release")
        plan(Path("package.lock"), lock.encode())
        verify(stage, app, name[1])
        for skill in SKILLS:
            base = Path(".agents/skills")/skill
            if safe_path(root, base).exists():
                require((root/base/"SKILL.md").is_file(), "Incomplete local skill " + skill)
                if skill == "blood":
                    require((root/base/".version").read_text().strip() == BLOOD, "Incompatible local Blood skill")
                continue
            for path in (ROOT/base).rglob("*"):
                if path.is_file():
                    plan(path.relative_to(ROOT), path.read_bytes())
        if not args.dry_run and planned:
            with transaction() as write:
                for path, (previous, data) in planned.items():
                    require((path.read_bytes() if path.exists() else None) == previous, f"Concurrent edit at {path}")
                    write(path, data)
                run(root, "blood", "--frozen", "check")
    return dict(flatline=VERSION, blood=BLOOD, project=str(target), packages=packages,
                added_caps=sorted(missing), skills=list(SKILLS), dry_run=args.dry_run,
                files_changed=0 if args.dry_run else len(planned), planned_files=len(planned),
                manifests=[str(p.relative_to(root)) for p in planned if p.name in ("package.blood", "workspace.blood", "package.lock")],
                checked=True, smoke_tests=1, blood_env=blood_env)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("install", "init", "remove-hooks"), nargs="?", default="install")
    parser.add_argument("--prefix", type=Path, default=Path.home()/".local")
    parser.add_argument("--skills-dir", type=Path, default=Path.home()/".agents/skills")
    parser.add_argument("--codex-home", type=Path, default=Path(os.getenv("CODEX_HOME") or Path.home()/".codex"),
                        help="Codex user configuration directory (defaults to CODEX_HOME or ~/.codex)")
    parser.add_argument("--no-codex-hooks", action="store_true", help="Skip user hook registration")
    parser.add_argument("--guide-dir", type=Path, help="Also append discovery guidance to a chosen parent directory's AGENTS.md")
    parser.add_argument("--binary", type=Path, help="Use an already built, trusted matching CLI")
    parser.add_argument("--project", type=Path, default=Path.cwd())
    parser.add_argument("--profile", default="state")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    try:
        require(args.action == "init" or not args.dry_run, "Use init --dry-run for project preview")
        if args.action == "remove-hooks":
            with transaction() as write:
                kit = safe_path(args.prefix.expanduser().resolve(), "share/flatline")
                info = {"codex_hooks": configure_hooks(args, kit, write, remove=True)}
        else:
            info = initialise(args) if args.action == "init" else install(args)
        print(json.dumps(dict(ok=True, **info), indent=None if args.json else 2))
    except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
        print(json.dumps(dict(ok=False, error=str(exc))), file=sys.stderr)
        sys.exit(1)
