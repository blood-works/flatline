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
    env = {k:v for k,v in os.environ.items() if not k.startswith(('FLATLINE_TRIAL_', 'PG')) and k not in
           ('FLATLINE_PG_URL','DATABASE_URL','FLATLINE_SQLITE_PATH','BLOOD_TEST_VM')}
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


def recovery(work, store, database):
    """Run each checkpoint in a new process. Withhold the ledger until both refusals."""
    provider = work/'kit'/builder['KIT']/'provider.py'
    ledger = work/(store+'-ledger')
    run(work,sys.executable,provider,ledger,'init')
    env = dict(FLATLINE_TRIAL_DATABASE=database)
    if store=='pg':
        selection, label = '--tag','PostgreSQL'
    else:
        selection, label = '--skip-tag','file SQLite'
    name = f'trial.consumer {label} retains the reviewed attempt'
    reports = {}
    for phase in ('dispatch','restart','duplicate','confirm','reopen','inspect'):
        args = dict(env,FLATLINE_TRIAL_PHASE=phase)
        if phase=='dispatch':
            args.update(FLATLINE_TRIAL_PYTHON=sys.executable,FLATLINE_TRIAL_PROVIDER=str(provider),
                        FLATLINE_TRIAL_LEDGER=str(ledger))
        reports[phase] = test(work/'trial','recovery_tests.blood',{name},selection,'pg',**args)
        observed = json.loads(run(work,sys.executable,provider,ledger,'ledger'))
        require(len(observed['requests'])==len(observed['effects'])==1,
                f'{store} {phase}: expected one provider request and effect')
        request = observed['requests'][0]
        if phase=='dispatch':
            effect = dict(kind='publish',operation='record-31',value=7,receipt=1)
            expected = dict(effects=[effect],requests=[dict(effect,seq=1,command=request['command'],
                            attempt=1,result='accepted',lost=1)])
        require(json.dumps(observed,sort_keys=True)==json.dumps(expected,sort_keys=True),
                f'{store} {phase}: changed provider evidence')
        if phase=='duplicate':
            env.update(FLATLINE_TRIAL_COMMAND=request['command'],FLATLINE_TRIAL_RECEIPT=str(request['receipt']))
    first = reports['dispatch']
    require(all(r==first for r in reports.values()),'checkpoint source or verdict changed')
    return dict(evaluated=first['evaluated'],compiler_hash=first['compiler_hash'],
                passed=sum(r['passed'] for r in reports.values()),cached=sum(r['cached'] for r in reports.values()),
                phases=list(reports),ledger=observed)


def consumer(work, path, info, port):
    kit = work/'kit'
    # Only unpack the just-built archive. No external archives are accepted.
    with zipfile.ZipFile(path) as archive:
        archive.extractall(kit)
    verify_kit(kit,info)
    run(kit,sys.executable,'-m','unittest','discover','-s','docs/core-tickets/trial-kit')
    run(kit,sys.executable,'scripts/test-trial-history.py')
    run(kit,sys.executable,'scripts/trial_capture.py','--help')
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
    require(result['lock_sha256']==info['kit_lock_sha256'],'fresh project lock differs from kit')
    shutil.copyfile(SCRIPTS/'trial_consumer.blood.in',app/'recovery_tests.blood')
    run(app,'blood','--frozen','check')
    require(json.loads(run(app,'blood','--frozen','--json','lint'))['count']==0,'consumer lint')
    result['sqlite'] = recovery(work,'sqlite',str(work/'trial.db'))
    with postgres(port) as url:
        result['pg'] = recovery(work,'pg',url)
    require(result['sqlite']==result['pg'],'different consumer sources or counts')
    verify_kit(kit,info)
    return result


def exercise(port):
    run(SCRIPTS,sys.executable,'test-trial-capture.py')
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
