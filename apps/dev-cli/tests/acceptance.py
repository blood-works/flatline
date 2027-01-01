"""Exercise a disposable local portal, fresh Blood project and isolated real Codex home."""
from pathlib import Path
import json, os, re, shutil, subprocess, sys, tempfile, threading, urllib.parse, urllib.request

repo = Path(__file__).resolve().parents[1]
base = os.environ["FLATLINE_ORIGIN"]
assert re.fullmatch(r"http://(?:127\.0\.0\.1|localhost):\d+",base)
binary = Path(sys.argv[1]).resolve()
real = shutil.which("codex")
assert real

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp).resolve()
    home = root/"codex-home"
    home.mkdir()
    cfg = root/"config"
    kit = root/"package"
    env = dict(os.environ, CODEX_HOME=str(home), FLATLINE_CONFIG_DIR=str(cfg),
               FLATLINE_FILE_STORE="1", FLATLINE_NO_UPDATE="1")
    def run(*cmd,ok=True):
        p = subprocess.run(cmd,cwd=root,env=env,capture_output=True,text=True,timeout=150)
        assert (p.returncode == 0) == ok, (cmd,p.stderr[-500:],p.stdout[:250])
        return p.stdout
    run("sh",repo/"scripts/package.sh",kit,binary)
    cli = kit/"flatline"
    run("blood","new","consumer")
    agent = root/"consumer/AGENTS.md"
    before = agent.read_bytes() if agent.exists() else None
    assert json.loads(run(cli,"--json","recommend","convert Celsius to Fahrenheit"))["approach"]=="none"
    assert json.loads(run(cli,"--json","recommend","--in-memory","turnstile"))["approach"]=="state"
    preview = json.loads(run(cli,"setup","--dry-run"))
    assert preview["action"]=="preview" and not cfg.exists()
    run(cli,"catalogue","show","resilience.backoff",ok=False)
    # Test-only virtual passkey. No API keys, browser profiles or real accounts.
    fixture=Path(os.environ["FLATLINE_PASSKEY_FIXTURE"]).resolve()
    cookie=run("node",fixture)
    assert cookie.startswith("fl_local=")
    def submit(**data):
        req=urllib.request.Request(base+"/connect",urllib.parse.urlencode(data).encode(),
                                   {"Origin":base,"Cookie":cookie})
        return urllib.request.urlopen(req,timeout=10).read().decode()
    # Simulate losing the host acknowledgement AFTER its successful external mutation.
    shim=root/"codex"
    shim.write_text('#!/bin/sh\n"'+real+'" "$@" || exit 1\nif [ "$2" = add ]; then exit 9; fi\n')
    shim.chmod(0o700)
    p=subprocess.Popen([cli,"setup","--no-browser"],env=dict(env,PATH=str(root)+":"+env["PATH"]),
                       cwd=root,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
    timer=threading.Timer(30,p.kill)
    timer.start()
    try:
        line=p.stderr.readline()
        match=re.search(r"[A-F0-9]{5}-[A-F0-9]{5}",line)
        assert match, line
        submit(action="approve",code=match[0])
        out,err=p.communicate(timeout=20)
        assert p.returncode and "codex failed" in err,(out,err)
    finally:
        timer.cancel()
        if p.poll() is None: p.kill()
    assert (cfg/"setup.sqlite").exists() and (home/"config.toml").exists()
    assert json.loads(run(cli,"setup","--no-browser"))["ok"]
    assert json.loads(run(cli,"setup","--no-browser"))["skills_changed"]==[]
    assert json.loads(run(cli,"doctor","--json"))["codex_registered"]
    hooks=json.loads((home/"hooks.json").read_text())["hooks"]
    assert set(hooks)=={"SessionStart","SubagentStart","UserPromptSubmit"}
    assert hooks["SessionStart"][0]["hooks"][0]["command"].endswith("flatline hook")
    def hook(prompt):
        payload=json.dumps({"hook_event_name":"UserPromptSubmit","cwd":str(root/"consumer"),"prompt":prompt})
        return subprocess.check_output([cli,"hook"],env=env,input=payload,text=True)
    assert "--in-memory" in hook("repeat events changed by previous state")
    assert json.loads(hook("convert Celsius to Fahrenheit"))=={}
    secret = (cfg/"credential").read_text().splitlines()[1]
    for path in [cfg/"setup.sqlite",home/"config.toml",home/"hooks.json"]:
        assert secret.encode() not in path.read_bytes()
    for action in ["show","scenario","verify"]:
        assert json.loads(run(cli,"catalogue",action,"resilience.backoff"))
    assert json.loads(run(cli,"docs","search","retry"))["results"]
    assert json.loads(run(cli,"catalogue","search","backoff"))
    run(sys.executable,repo/"tests/codex.py")
    for dry in [True, False]:
        result=json.loads(run(cli,"init","--project","consumer","--profile","state",*(["--dry-run"] if dry else [])))
        assert result["checked"] and result["smoke_tests"]==1
        assert (root/"consumer/vendor/flatline/state").exists() != dry
    assert (agent.read_bytes() if agent.exists() else None)==before
    assert json.loads(run(cli,"logout"))["revoked"]
    run(cli,"auth","status",ok=False)
    run(cli,"mcp","remove")
    assert not (home/"skills/flatline").exists()
    assert "flatline" not in (home/"config.toml").read_text()
    run(real,"mcp","add","flatline","--","/bin/echo","existing")
    run(cli,"setup","--dry-run",ok=False)
    assert "/bin/echo" in (home/"config.toml").read_text()
    print("Local decision, signup, interrupted setup, resume, Codex MCP, fresh init, logout and conflict preservation passed")
