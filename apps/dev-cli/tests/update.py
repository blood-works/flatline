"""Run against a native binary. Uses ephemeral keys and a loopback-only release host."""
import functools, http.server, json, os, platform, subprocess, sys, tempfile, threading, time
from pathlib import Path

repo = Path(__file__).resolve().parents[1]
binary = Path(sys.argv[1]).resolve()
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp).resolve()
    site = root/"website"
    feed = site/"cli"
    feed.mkdir(parents=True)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(http.server.SimpleHTTPRequestHandler, directory=site))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    prefix = root/"home/.local"
    origin = f"http://127.0.0.1:{server.server_port}"
    env = dict(os.environ, HOME=str(root/"home"))
    for key in ("FLATLINE_ORIGIN","FLATLINE_FEED","FLATLINE_RELEASE_KEY","PREFIX"):
        env.pop(key,None)
    for key in ("CI", "FLATLINE_NO_UPDATE"):
        env.pop(key, None)
    def run(*cmd, ok=True):
        p = subprocess.run(cmd, env=env, cwd=repo, capture_output=True, text=True, timeout=65)
        assert (p.returncode == 0) == ok, (cmd,p.stderr[-500:],p.stdout[:300])
        return p.stdout
    secret=root/"key.pem"
    run("openssl", "genrsa", "-out", secret, "2048")
    run("openssl", "rsa", "-in", secret, "-pubout", "-out", site/"cli-release.pub")
    def release(seq, ttl=600):
        run("sh","scripts/release.sh",str(seq),str(int(time.time())+ttl),secret,feed,binary)
    release(1)
    # Serve the shipped script with only the portal origin changed to loopback.
    script=run("sh","scripts/bootstrap.sh")
    published="https://flatline-erp.up.railway.app"
    assert script.count(published)==1
    assert script == (repo.parents[1]/"apps/web/public/install.sh").read_text(), "Regenerate the portal installer"
    (site/"install.sh").write_text(script.replace(published,origin))
    command="curl -fsSL https://flatline-erp.up.railway.app/install.sh | sh"
    assert command in (repo/"README.md").read_text()
    def paste(ok=True):
        run("sh","-c",command.replace(published,origin),ok=ok)
    paste()
    paste(ok=False)
    assert (prefix/"share/flatline-cli/origin").read_text().strip()==origin
    assert (prefix/"share/flatline-cli/feed").read_text().strip()==origin+"/cli"
    assert run(prefix/"bin/flatline","--version").strip()==run(binary,"--version").strip()
    print("One-line curl installation and existing binary protection passed")
    cli=prefix/"bin/flatline"
    base=prefix/"share/flatline-cli"
    current=base/"current"
    def sequence():
        return int((current/"sequence").read_text())
    target=feed/f"{platform.system()}-{platform.machine()}"
    assert sequence()==1
    assert json.loads(run(cli,"update","--check"))["update"]=="current"
    release(2)
    assert json.loads(run(cli,"update","--check"))["sequence"]==2 and sequence()==1
    sig=target/"manifest.sig"
    good=sig.read_bytes()
    sig.write_bytes(b"invalid")
    run(cli,"update",ok=False)
    sig.write_bytes(good)
    archive=target/"2.tar.gz"
    good=archive.read_bytes()
    archive.write_bytes(b"modified")
    run(cli,"update",ok=False)
    assert sequence()==1
    archive.write_bytes(good)
    run(cli,"update")
    assert sequence()==2 and (base/"previous/sequence").read_text().strip()=="1"
    release(1)
    run(cli,"update",ok=False)
    release(3,-5)
    run(cli,"update",ok=False)
    assert sequence()==2
    release(3)
    (base/"last-check").unlink()
    env["FLATLINE_CONFIG_DIR"]=str(root/"empty")
    env["FLATLINE_NO_UPDATE"]="1"
    run(cli,"auth","status",ok=False)
    assert not (base/"last-check").exists()
    del env["FLATLINE_NO_UPDATE"]
    run(cli,"auth","status",ok=False)
    for _ in range(150):
        if sequence()==3: break
        time.sleep(.1)
    assert sequence()==3, (base/"last-update.log").read_text()
    print("Signed bootstrap, check, tamper, rollback, expiry, opt-out and automatic upgrade passed")
    server.shutdown()
