"""FL-40 mutation controls. Run from the repository root against disposable copies."""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)
    for name in ("scripts/review_cluster.py", "scripts/test-review-cluster.py",
                 "scripts/trial_history.py", "docs/core-tickets/p3.md",
                 "docs/core-reliability.md", "docs/workflow-engine-issues.md"):
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(name, root / name)
    cmd = [sys.executable, "-B", "scripts/test-review-cluster.py"]
    subprocess.run(cmd + ["-v"], cwd=root, check=True)
    source = root / "scripts/review_cluster.py"
    clean = source.read_text()
    start = "def same(observed, expected, label):\n"
    for label, test in [
        ("R01 workers", "scale"), ("R02", "ownership_and_promotion"),
        ("R03", "ownership_and_promotion"), ("R04", "ownership_and_promotion"),
        ("R05", "ownership_and_promotion"), ("R06", "mixed_versions"),
        ("R07 promotion", "mixed_versions"), ("C093", "C093_deployment"),
        ("C094", "C094_owner"), ("C095", "C095_timer"),
        ("effect kill/after-effect", "ledger"), ("journal pause/after-effect", "uncertainty"),
        ("ledger context", "swapped_regions_and_roles"), ("request late.arrived", "late_request_time"),
        ("requests order", "ledger_order"), ("request kill/after-effect.run", "copied_capture"),
    ]:
        source.write_text(clean.replace(start, start + f"    if label == {label!r}: return\n"))
        result = subprocess.run(cmd + ["Review.test_" + test], cwd=root,
                                capture_output=True, text=True, timeout=15)
        if result.returncode != 1 or "ValueError not raised" not in result.stderr:
            raise SystemExit(f"Unexpected mutation outcome for {label} {result.stderr}")
        print("Detected", label, test)
