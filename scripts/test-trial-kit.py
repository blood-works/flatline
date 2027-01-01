"""Rebuild locally, then exercise public recovery APIs in two clean applications."""
import argparse
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import zipfile

SCRIPTS = Path(__file__).resolve().parent
builder = runpy.run_path(str(SCRIPTS/'build-trial-kit.py'))
postgres = runpy.run_path(str(SCRIPTS/'test-journal-upgrade.py'))['postgres']
sha = builder['sha']
PROFILES = {'flatline.state','flatline.workflow','flatline.store.sqlite','flatline.store.pg','flatline.runner'}


def require(ok, detail):
    if not ok:
        raise ValueError(detail)


def run(work, *args, **extra):
    env = {k:v for k,v in os.environ.items() if k not in
           ('FLATLINE_PG_URL','FLATLINE_TRIAL_DATABASE','DATABASE_URL','FLATLINE_SQLITE_PATH','BLOOD_TEST_VM')}
    env.update(BLOOD_NO_VERDICT_CACHE='1',PYTHONDONTWRITEBYTECODE='1',**extra)
    proc = subprocess.run(args,cwd=work,env=env,timeout=600,capture_output=True,text=True)
    if proc.returncode:
        raise ValueError((args[:4],proc.returncode,proc.stderr[-500:],proc.stdout[-1800:]))
    return proc.stdout


def snapshot(root):
    return {p.relative_to(root).as_posix():sha(p) for p in root.rglob('*') if p.is_file()}


def verify_kit(kit, info):
    files = snapshot(kit)
    require(files.pop('manifest.json')==info['manifest_sha256'],'manifest changed')
    manifest = json.loads((kit/'manifest.json').read_text())
    require(manifest['files']==files and len(files)==info['files'],'kit contents changed')
    require(manifest['tag'] is None and len(manifest['consumer_profiles'])==6,'kit profiles')
    require(files['package.lock']==info['kit_lock_sha256'],'wrong lock')


def test(folder, target, names, *args, **env):
    r = json.loads(run(folder,'blood','--frozen','--json','test','--engine','native',*args,target,**env))
    require(r['ok'] and r['picked']==r['executed']==r['passed']==len(names)
            and not any(r[k] for k in ('failed','cached','skipped','omitted','refused')),target)
    require({row['name'] for row in r['choices']}==names,'unexpected tests')
    for row in r['choices']:
        obs = row['observation']
        require(obs['engine']=='native' and obs['stop']=='Complete' and obs['ran']==1,row['name'])
    return {k:r[k] for k in ('evaluated','compiler_hash','passed','cached')}


def consumer(work, path, info, port):
    kit = work/'kit'
    # Only unpack the just-built archive. No external archives are accepted.
    with zipfile.ZipFile(path) as archive:
        archive.extractall(kit)
    verify_kit(kit,info)
    run(kit,sys.executable,'-m','unittest','discover','-s','docs/core-tickets/trial-kit')
    run(kit,sys.executable,'scripts/test-trial-history.py')
    run(kit,'blood','--frozen','check')
    result = dict(handbook=test(kit,'packages/workflow/handbook_tests.blood',{
        'flatline.workflow.one tool call for two approvals',
        'flatline.workflow.lost tool reply requires a verified receipt'}))
    run(work,'blood','new','trial','--lib')
    app = work/'trial'
    manifest = app/'package.blood'
    # Install exactly the fields the trial instructions tell an author to use.
    guide = (kit/builder['KIT']/'README.md').read_text()
    fields = guide.split('```blood\n')[1].split('```')[0]
    initial = manifest.read_text().rstrip()
    require(initial.endswith('}'),'unexpected generated package')
    manifest.write_text(initial[:-1]+fields+'}\n')
    before = snapshot(app)
    init = [sys.executable,kit/'tools/agents/install.py','init','--project',app,
            '--profile','sqlite,runner,pg','--json']
    preview = json.loads(run(work,*init,'--dry-run'))
    require(snapshot(app)==before and preview['planned_files']>0 and preview['checked'],'unsafe preview')
    installed = json.loads(run(work,*init))
    require(installed['checked'] and installed['smoke_tests']==1 and set(installed['packages'])==PROFILES
            and installed['files_changed']==preview['planned_files'],'incomplete installation')
    result['lock_sha256'] = sha(app/'package.lock')
    shutil.copyfile(SCRIPTS/'trial_consumer.blood.in',app/'recovery_tests.blood')
    run(app,'blood','--frozen','check')
    require(json.loads(run(app,'blood','--frozen','--json','lint'))['count']==0,'consumer lint')
    result['sqlite'] = test(app,'recovery_tests.blood',{'trial.consumer file SQLite retains the reviewed attempt'},
                            '--skip-tag','pg')
    with postgres(port) as url:
        result['pg'] = test(app,'recovery_tests.blood',{'trial.consumer PostgreSQL retains the reviewed attempt'},
                            '--tag','pg',FLATLINE_TRIAL_DATABASE=url)
    require(result['sqlite']==result['pg'],'different consumer sources or counts')
    verify_kit(kit,info)
    return result


def exercise(port):
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        first,second = root/'one.zip',root/'two.zip'
        info = builder['build'](first)
        require(builder['build'](second)==info and first.read_bytes()==second.read_bytes(),'unstable archive')
        print(json.dumps(info),flush=True)
        runs = []
        for path in (first,second):
            work = root/path.stem
            work.mkdir()
            runs.append(consumer(work,path,info,port))
            print(json.dumps(runs[-1]),flush=True)
        require(runs[0]==runs[1],'clean applications differ')


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pg-port',type=int,required=True,help='local disposable PostgreSQL 16 only')
    exercise(parser.parse_args().pg_port)
