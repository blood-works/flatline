"""Check Flatline's repository layout without fetching packages or running builds."""
import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
errors = []


def require(condition, message):
    if not condition:
        errors.append(message)


def read(path):
    return (ROOT / path).read_text(encoding="utf-8")


workspace = read("workspace.blood")
members = json.loads(re.search(r'members:\s*(\[.*?\])', workspace, re.S)[1])
toolchain = re.search(r'toolchain:\s*"([^"]+)"', workspace)[1]
require(toolchain == read(".agents/skills/blood/.version").strip(), "Blood skill and toolchain differ")
require(len(set(members)) == len(members), "Duplicate workspace member")
ci = read(".github/workflows/ci.yml")
pins = dict(re.findall(r'^  (BLOOD_(?:VERSION|LINUX_\w+_SHA256)): "([^"]+)"', ci, re.M))
require(pins.get("BLOOD_VERSION") == toolchain, "CI and workspace Blood versions differ")
for arch in ("X86_64", "ARM64"):
    require(re.fullmatch(r"[a-f0-9]{64}", pins.get(f"BLOOD_LINUX_{arch}_SHA256", "")),
            f"Missing Linux {arch} Blood checksum in CI")
for dockerfile in ROOT.glob("Dockerfile*"):
    build = read(dockerfile)
    args = dict(re.findall(r"^ARG (BLOOD_\w+)=(\S+)$", build, re.M))
    for key, value in pins.items():
        require(args.get(key) == value, f"{dockerfile.name} and CI differ on {key}")
    for member in members:
        parent = member.split("/")[0]
        require(any(f"COPY {path}/ {path}/" in build.splitlines() for path in (parent, member)),
                f"{dockerfile.name} does not copy {member}")

portal = json.loads(read("apps/web/package.json"))
require(portal.get("private") is True, "Expected a private npm application in apps/web")
locked = json.loads(read("apps/web/package-lock.json"))["packages"][""]
for key in ("name", "version", "dependencies", "devDependencies"):
    require(portal.get(key) == locked.get(key), f"Portal lockfile differs on {key}")

# Do not descend into installed dependencies or generated builds.
manifests = {}
for area in ("apps", "packages"):
    for directory, children, files in os.walk(ROOT / area):
        children[:] = [d for d in children if d not in {"node_modules", ".vessel", "vendor"}]
        if "package.blood" in files:
            folder = Path(directory).relative_to(ROOT).as_posix()
            manifests[folder] = read(Path(directory) / "package.blood")
require(manifests, "Empty Blood workspace")
for folder in sorted(set(members) ^ manifests.keys()):
    errors.append(f"{folder} must be under apps/ or packages/ and listed in workspace.blood")


def field(manifest, key):
    match = re.search(rf'^\s*{key}:\s*"([^"]+)"', manifest, re.M)
    return match[1] if match else None


names = {}
for folder, manifest in manifests.items():
    name = field(manifest, "name")
    require(name, f"Missing package name in {folder}")
    require(name not in names, f"Duplicate package {name}")
    names[name] = folder
    require(bool(field(manifest, "entry")) == folder.startswith("apps/"),
            f"{folder} must have an entry only if it is an application")
    require(field(manifest, "version") == portal["version"], f"{folder} and portal versions differ")

for folder, manifest in manifests.items():
    for dep, path in re.findall(r'Dep\s*\{\s*name:\s*"([^"]+)",\s*source:\s*\.Path\s*\{\s*path:\s*"([^"]+)"', manifest):
        target = names.get(dep)
        require(target and (ROOT / folder / path).resolve() == ROOT / target, f"{folder} cannot resolve {dep} via {path}")
        require(not (folder.startswith("packages/") and target and target.startswith("apps/")),
                f"Library {folder} depends on application {dep}")

# The older design plans record the layout at the time of writing.
guides = [*ROOT.glob("*.md"), *(ROOT / "docs").glob("*.md"), ROOT / ".agents/README.md"]
guides.extend((ROOT / "apps").glob("*/README.md"))
guides.extend((ROOT / ".agents/skills").glob("*/SKILL.md"))
for guide in guides:
    content = read(guide)
    if guide.name != "CHANGELOG.md":
        for source in set(re.findall(r"\b(?:apps|packages)/[\w./-]+\.blood\b", content)):
            require((ROOT / source).is_file(), f"{guide.relative_to(ROOT)} references missing {source}")
    for label in re.findall(r'\]\(([^)\s]+)\)', content):
        url = urlsplit(label)
        if url.scheme or not url.path or url.path.startswith("/"):
            continue
        path = guide.parent / unquote(url.path)
        require(path.exists(), f"{guide.relative_to(ROOT)} links to missing {label}")

if errors:
    sys.exit("\n".join(errors))
print(f"Checked {len(names)} Blood members, portal, path dependencies and {len(guides)} guides")
