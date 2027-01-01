"""Exercise a refused restart against a separate SQLite writer, then recover."""
from contextlib import closing
from pathlib import Path
import select
import sqlite3
import subprocess
import tempfile

from operations import LIMITS, Trial, build, profile, require, verify


def check(binary):
    with tempfile.TemporaryDirectory() as work:
        t = Trial(Path(work), binary)
        t.env = {k: v for k, v in t.env.items() if not k.startswith("OPS_")}
        subprocess.run([binary], cwd=work, env=dict(t.env, OPS_COUNT="8"), check=True, timeout=30)
        before = t.state()
        # Hold a writer only after open, to exercise recovery rather than startup.
        with subprocess.Popen([binary], cwd=work, env=dict(t.env, OPS_WORKER="held"),
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as worker:
            try:
                require(select.select([worker.stdout], [], [], LIMITS["startup_s"])[0], "startup timeout")
                require(worker.stdout.readline() == b"READY\n", "worker failed before admission")
                with closing(sqlite3.connect(t.folder / "journal.db")) as writer:
                    writer.execute("BEGIN IMMEDIATE")
                    output, _ = worker.communicate(b"!", timeout=LIMITS["drain_s"])
                    writer.rollback()
            finally:
                if worker.poll() is None:
                    worker.kill()
            require(worker.returncode != 0 and
                    b"worker=held turn=0 operation=recover_expired backend=Error.Busy" in output.splitlines(), output)
        require(t.state() == before, "refused writer changed the backlog")
        samples, _ = profile(t, 1)
        settled = t.state()
        verify(settled, samples, 8)
        profile(t, 1)
        require(t.state() == settled, "idle restart changed a parked or completed attempt")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        binary, evaluated = build(Path(folder))
        check(binary)
        print(f"SQLite contention verified on {evaluated}")
