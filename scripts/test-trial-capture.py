"""Constructed author records for the offline evidence inventory."""
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
import zipfile

from trial_capture import digest, inventory

HERE = Path(__file__).resolve().parent
sample = runpy.run_path(str(HERE/'test-review-trials.py'))


class Capture(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.archive = self.root/'kit.zip'
        lock = self.root/'package.lock'
        lock.write_bytes(b'fixture kit lock')
        with zipfile.ZipFile(self.archive,'x') as kit:
            kit.write(lock,'package.lock')
            kit.writestr('manifest.json',json.dumps(dict(flatline='0.1.1',blood='0.0.28',tag=None,
                         files={'package.lock':digest(lock)})))
            kit.writestr('docs/core-tickets/trial-kit/trial-record.md','blank')
        self.sha = digest(self.archive)

    def fixture(self,kind,store,scenario):
        case = sample['case'](self.root,kind,store,scenario)
        folder = case/'candidate'
        for name in ('application.log','database.log','trial-record.md','package.lock'):
            (folder/name).write_text('synthetic attachment '+name)
        with zipfile.ZipFile(folder/'source.zip','x') as source:
            source.writestr('example/lib.blood','namespace example')
        sample['save'](folder/'schedule.json',dict(seed=31,workers=['fixture'],scenario=scenario))
        observations = json.loads((folder/'journal.json').read_text())
        commands = [dict(operation=row['operation'],phase=row['phase'],command='fixture '+row['phase'],
                         exit_code=2 if row.get('decision')=='Refused' else 0) for row in observations]
        for name, records in [('observations',observations),('commands',commands),('audit',[dict(event='test')])]:
            (folder/(name+'.jsonl')).write_text(''.join(json.dumps(row)+'\n' for row in records))
        sample['change'](case/'candidate.jsonl',lambda lines: lines[0].update(
                         lock_sha256=digest(folder/'package.lock')))
        sample['save'](folder/'run.json',dict(application=kind,revision='candidate-build',
            author='fixture',provider_owner='fixture',project='trial',host='test',
            compiler_sha256='a'*64,kit_sha256=self.sha,kit_tag=None,database_version='fixture',
            durability='fixture',lease_policy='fixture',workers=1,queue_size=1,seed=31,
            started='2027-01-01T09:00:00+00:00',first_transition='2027-01-01T09:03:00+00:00',
            missing_instructions=[],workarounds=[],interventions=[]))
        return case

    def test_clean_and_lost_cli(self):
        for case in (self.fixture('fulfil','sqlite','clean'),self.fixture('publish','pg','lost-reply')):
            args = [sys.executable,HERE/'trial_capture.py',case,self.archive,self.sha]
            result = json.loads(subprocess.check_output(args,text=True))
            self.assertTrue(result['human_review_required'])
            self.assertFalse(result['independent_signoff'])
            self.assertEqual(result['setup_seconds'],180)
            self.assertEqual('candidate/parked.json' in result['files'],case.name=='lost-reply')
            for name in result['files']:
                path = case/name
                original = path.read_bytes()
                path.unlink()
                with self.subTest(name=name),self.assertRaises(ValueError):
                    inventory(case,self.archive,self.sha)
                path.write_bytes(original)
            self.assertEqual(result,inventory(case,self.archive,self.sha))

    def test_unusable_or_incomplete_attachments(self):
        case = self.fixture('publish','pg','lost-reply')
        folder = case/'candidate'
        commands = list(map(json.loads,(folder/'commands.jsonl').read_text().splitlines()))
        def lines(records):
            return ''.join(json.dumps(row)+'\n' for row in records)
        (folder/'commands.jsonl').write_text(lines([dict(command='fixture setup',exit_code=0),*commands]))
        self.assertFalse(inventory(case,self.archive,self.sha)['independent_signoff'])
        for name, contents in [
            ('source.zip','plain text'),('audit.jsonl','null'),('observations.jsonl','{}'),
            ('schedule.json','{"seed":32}'),('commands.jsonl','plain text'),
            ('commands.jsonl',lines(commands[:1]+commands[2:])),
            ('commands.jsonl',lines([dict(commands[0],exit_code=True),*commands[1:]])),
            ('commands.jsonl',lines([dict(commands[0],command=' '),*commands[1:]])),
            ('commands.jsonl',lines([dict(commands[0],operation='other'),*commands[1:]])),
            ('final.json','null'),('parked.json','{}'),('journal.json','[]'),
            ('journal.json',json.dumps(json.loads((folder/'journal.json').read_text())[1:]))]:
            path = folder/name
            original = path.read_bytes()
            path.write_text(contents)
            with self.subTest(name=name,contents=contents[:30]), self.assertRaises(ValueError):
                inventory(case,self.archive,self.sha)
            path.write_bytes(original)
        with zipfile.ZipFile(folder/'source.zip','w') as source:
            source.writestr('vendor/flatline/lib.blood','namespace fake')
            source.writestr('package.blood','Package {}')
        with self.assertRaises(ValueError):
            inventory(case,self.archive,self.sha)

    def test_wrong_identity_or_incomplete_setup(self):
        case = self.fixture('publish','sqlite','lost-reply')
        def reject():
            with self.assertRaises(ValueError):
                inventory(case,self.archive,self.sha)
        path = case/'candidate/run.json'
        original = json.loads(path.read_text())
        for key, value in [('author',''),('first_transition',original['started'].replace('09','08')),
                          ('kit_tag','unauthorised'),('kit_sha256','b'*64),('seed',True),
                          ('interventions',None),('revision','other'),('workers',False)]:
            sample['save'](path,dict(original,**{key:value}))
            reject()
        sample['save'](path,original)
        for name in ('candidate/package.lock','candidate/trial-record.md'):
            path = case/name
            content = path.read_bytes()
            path.write_text('blank')
            reject()
            path.write_bytes(content)
        with self.assertRaises(ValueError):
            inventory(case,self.archive,'b'*64)


if __name__=='__main__':
    unittest.main()
