"""Developer CLI entry point for the packaged project installer and discovery hooks."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

# Python -I excludes the script directory. Import only from this release.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from install import DISCOVERY, ROOT, configure_hooks, initialise, require, transaction


def discovery(args):
    home = args.codex_home.expanduser().resolve()
    binary = Path(args.binary)
    kit = binary.parent/"kit"
    require(binary.is_absolute() and kit.resolve() == ROOT, "Invalid install location")
    remove = args.action == "remove"
    preview = args.action == "preview"
    links = []
    kept = []
    for name in (*DISCOVERY, "flatline", "flatline-patterns", "flatline-review"):
        folder = home/"skills"
        require(not folder.is_symlink(), "Review linked skills directory")
        dest = folder/name
        target = kit/".agents/skills"/name
        require((target/"SKILL.md").is_file(), "Missing skill " + name)
        if dest.is_symlink() and dest.readlink() == target:
            if remove:
                links.append((dest, target))
        elif dest.is_symlink() or dest.exists():
            kept.append(name)
        elif not remove:
            links.append((dest, target))
    changed = []
    try:
        with transaction() as write:
            info = configure_hooks(args, kit, (lambda *_: None) if preview else write, remove, binary=binary)
            if not preview:
                for dest, target in links:
                    if remove:
                        dest.unlink()
                    else:
                        dest.parent.mkdir(parents=True, exist_ok=True)
                        dest.symlink_to(target, target_is_directory=True)
                    changed.append((dest, target))
    except BaseException:
        for dest, target in reversed(changed):
            if remove:
                dest.symlink_to(target, target_is_directory=True)
            else:
                dest.unlink()
        raise
    return dict(action=args.action, command=[str(binary), "mcp", "serve"],
                hooks=info, skills_changed=[str(p) for p,_ in links], preserved=kept)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("configure", "preview", "remove", "init"))
    parser.add_argument("binary", nargs="?")
    parser.add_argument("--profile", default="state")
    parser.add_argument("--project", type=Path, default=Path.cwd())
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    args.codex_home = Path(os.getenv("CODEX_HOME") or Path.home()/".codex")
    try:
        result = initialise(args) if args.action == "init" else discovery(args)
        print(json.dumps(dict(ok=True, **result)))
    except (ValueError, OSError, subprocess.TimeoutExpired) as e:
        print(json.dumps(dict(ok=False, error=str(e))))
        sys.exit(1)
