"""Inventory one author's candidate run before handoff. Never certify a trial."""
import argparse
from datetime import datetime
import hashlib
import json
from pathlib import Path, PurePosixPath
import runpy
import zipfile

from trial_history import canonical, distinct, manifest, record, rows

KIT = Path(__file__).resolve().parents[1]/'docs/core-tickets/trial-kit'
PHASES = runpy.run_path(str(KIT/'review.py'))['PHASES']


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(path):
    require(path.is_file() and not path.is_symlink() and path.stat().st_size,
            f'missing, linked or empty attachment {path.name}')
    result = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            result.update(block)
    return result.hexdigest()


def read(path):
    obj = json.loads(path.read_text(encoding='utf8'),object_pairs_hook=distinct)
    canonical(obj)
    return obj


def observations(path):
    with path.open(encoding='utf8') as stream:
        for number, line in enumerate(stream,1):
            try:
                entry = record(line)
                require(entry,'empty observation')
                yield entry
            except ValueError as error:
                raise ValueError(f'{path.name} line {number}: {error}') from error


def check_attachments(folder, plan, scenario, seed):
    try:
        with zipfile.ZipFile(folder/'source.zip') as source:
            def application_file(item):
                path = PurePosixPath(item.filename)
                return (not item.is_dir() and item.file_size and 'vendor' not in path.parts
                        and path.suffix=='.blood' and path.name not in ('package.blood','workspace.blood'))
            require(any(application_file(item) for item in source.infolist()),'missing application source')
    except zipfile.BadZipFile as error:
        raise ValueError('unreadable source.zip') from error
    schedule = read(folder/'schedule.json')
    require(isinstance(schedule,dict) and type(schedule.get('seed')) is int and
            schedule['seed']==seed,'wrong schedule seed')
    for name in ('audit.jsonl','observations.jsonl'):
        require(sum(1 for _ in observations(folder/name))>0,f'empty {name}')
    for name in (('parked.json','final.json') if scenario=='lost-reply' else ('final.json',)):
        ledger = read(folder/name)
        require(isinstance(ledger,dict) and all(isinstance(ledger.get(key),list) and ledger[key]
                for key in ('requests','effects')),f'incomplete provider export {name}')

    phases = PHASES if scenario=='lost-reply' else ('finish',)
    expected = {item.get('operation'):list(phases) for item in plan}
    require(len(expected)==len(plan) and all(isinstance(op,str) and op.strip() for op in expected),
            'invalid or repeated operation in plan')
    journal = read(folder/'journal.json')
    require(isinstance(journal,list),'expected journal array')
    for name, entries in [('journal.json',journal),('commands.jsonl',observations(folder/'commands.jsonl'))]:
        actual = {op:[] for op in expected}
        for row in entries:
            if name=='commands.jsonl':
                require(isinstance(row.get('command'),str) and row['command'].strip() and
                        type(row.get('exit_code')) is int,'missing command or exit code')
                if 'phase' not in row:
                    continue  # Preserve extra setup and diagnostic invocations.
            require(isinstance(row,dict) and row.get('operation') in actual,f'unplanned operation in {name}')
            actual[row['operation']].append(row.get('phase'))
        require(actual==expected,f'incomplete or out-of-order checkpoints in {name}')


def inventory(folder, archive, expected_sha256):
    kind, store, scenario = folder.resolve().parts[-3:]
    require(kind in ('fulfil','publish') and store in ('sqlite','pg') and
            scenario in ('clean','lost-reply'),'expected kind/store/scenario directory')
    require(digest(archive)==expected_sha256,'kit archive mismatch')
    require(not (folder/'candidate').is_symlink(),'linked candidate directory')
    attachments = ['run.json','source.zip','package.lock','trial-record.md','application.log',
                   'database.log','audit.jsonl','observations.jsonl','commands.jsonl',
                   'schedule.json','final.json','journal.json']
    if scenario=='lost-reply':
        attachments.append('parked.json')
    files = ['plan.json','expected.jsonl','candidate.jsonl',*('candidate/'+f for f in attachments)]
    hashes = {name:digest(folder/name) for name in files}
    with zipfile.ZipFile(archive) as kit:
        meta = json.loads(kit.read('manifest.json'),object_pairs_hook=distinct)
        lock = hashlib.sha256(kit.read('package.lock')).hexdigest()
        require(meta['files']['package.lock']==lock,'kit lock differs from manifest')
        require(kit.read('docs/core-tickets/trial-kit/trial-record.md') !=
                (folder/'candidate/trial-record.md').read_bytes(),'unchanged record template')
    run = read(folder/'candidate/run.json')
    require(run['kit_sha256']==expected_sha256 and run['kit_tag']==meta['tag'],'wrong kit record')
    for key in ('author','provider_owner','project','host','database_version','durability',
                'lease_policy','compiler_sha256'):
        require(isinstance(run[key],str) and run[key].strip(),f'missing {key}')
    require(len(run['compiler_sha256'])==64 and not set(run['compiler_sha256'])-set('0123456789abcdef'),
            'invalid compiler digest')
    for key in ('workers','queue_size'):
        require(type(run[key]) is int and run[key]>0,f'invalid {key}')
    for key in ('missing_instructions','workarounds','interventions'):
        require(isinstance(run[key],list) and all(isinstance(v,str) and v.strip() for v in run[key]),
                f'invalid {key}')
    start, first = (datetime.fromisoformat(run[key]) for key in ('started','first_transition'))
    require(start.tzinfo and first.tzinfo and first>=start,'invalid setup interval')
    plan = read(folder/'plan.json')
    require(isinstance(plan,list) and plan and all(item['kind']==kind and type(item['value']) is int
            and item['value']==(1200 if kind=='fulfil' else 7) for item in plan),'wrong input plan')
    check_attachments(folder/'candidate',plan,scenario,run['seed'])
    for role in ('expected','candidate'):
        with (folder/(role+'.jsonl')).open(encoding='utf8') as stream:
            head = manifest(stream,role)
            require(head['store']==store and head['scenario']==scenario and head['seed']==run['seed']
                    and type(run['seed']) is int and head['application']==run['application'],
                    f'{role} scenario mismatch')
            require(sum(1 for _ in rows(stream))==head['steps'],f'incomplete {role} history')
    require(head['revision']==run['revision'] and head['lock_sha256']==hashes['candidate/package.lock']
            and all(head[key]==meta[key] for key in ('flatline','blood')),'candidate build mismatch')
    return dict(case='/'.join((kind,store,scenario)),kit_sha256=expected_sha256,kit_tag=meta['tag'],
                kit_lock_sha256=lock,setup_seconds=(first-start).total_seconds(),files=hashes,
                human_review_required=True,independent_signoff=False)


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('case',type=Path)
    parser.add_argument('archive',type=Path)
    parser.add_argument('sha256')
    args = parser.parse_args()
    try:
        print(canonical(inventory(args.case,args.archive,args.sha256)))
    except (ValueError,KeyError,TypeError,AttributeError,OSError,zipfile.BadZipFile) as error:
        parser.error(str(error))
