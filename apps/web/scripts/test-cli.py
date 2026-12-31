"""Install a release from a loopback mirror into an empty home."""
import functools
import http.server
import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading

site = Path(__file__).resolve().parents[1] / "public"
manifest = json.loads((site / "flatline.json").read_text())
installer = (site / "install.sh").read_text()
origin = "https://flatline-erp.up.railway.app"
assert installer.count(origin) == 1
handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(site))
with tempfile.TemporaryDirectory() as home, http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    env = {"HOME": home, "PATH": os.environ["PATH"]}
    script = installer.replace(origin, f"http://127.0.0.1:{server.server_port}")
    subprocess.run(["sh"], input=script, text=True, env=env, check=True, timeout=60)
    cli = Path(home) / ".local/bin/flatline"

    def run(*args):
        return subprocess.check_output([str(cli), *args], text=True, env=env, timeout=30).strip()

    assert run("--version") == manifest["cliVersion"]
    assert json.loads(run("--json", "recommend", "--in-memory", "A second click cancels a selection"))
    assert json.loads(run("update", "--check")) == {"update": "current"}
    server.shutdown()
