"""Assemble only the Flatline profiles and skills that can be installed by this CLI."""
from pathlib import Path
import shutil
import sys

app = Path(__file__).resolve().parents[1]
root = app.parents[1]
sys.path.insert(0, str(root / "tools/agents"))
from install import BLOOD, FOLDERS, SKILLS, VERSION, transfer_sources

out = Path(sys.argv[1])
if (out / "version").read_text().strip() != VERSION:
    sys.exit("The developer binary and installation kit versions differ")
if (root / ".agents/skills/blood/.version").read_text().strip() != BLOOD:
    sys.exit("The Blood skill and installation kit versions differ")

kit = out / "kit"
agents = kit / "tools/agents"
agents.mkdir(parents=True)
shutil.copy2(root / "tools/agents/install.py", agents)
shutil.copy2(app / "scripts/setup.py", agents)
for name in ("package.lock", "LICENSE-MIT", "LICENSE-APACHE"):
    shutil.copy2(root / name, kit)
for source in FOLDERS.values():
    relative = Path("packages") / source
    transfer_sources(root / relative, kit / relative, tests=False)
for name in SKILLS:
    relative = Path(".agents/skills") / name
    shutil.copytree(root / relative, kit / relative,
                    ignore=shutil.ignore_patterns("__pycache__", ".DS_Store", "*.pyc"))
