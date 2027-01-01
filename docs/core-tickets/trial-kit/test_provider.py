"""Exercise the provider in fresh processes without touching an application."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class Provider(unittest.TestCase):
    def invoke(self, *args, code=0):
        run = subprocess.run([sys.executable,Path(__file__).with_name('provider.py'),self.directory,*args],
                             capture_output=True,text=True,timeout=15)
        self.assertEqual(run.returncode,code,run.stderr)
        return json.loads(run.stdout) if run.stdout else None

    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.directory = Path(root.name)/'ledger'
        self.invoke('init')

    def test_lost_reply_and_conflict(self):
        for kind in ('fulfil','publish'):
            request = ('issue',kind,'sample')
            self.assertIsNone(self.invoke(*request,'old','1','12','--lose-reply',code=75))
            first = self.invoke('ledger')
            self.assertEqual(first,self.invoke('ledger'))
            self.assertEqual(first['requests'][-1]['lost'],1)
            reply = self.invoke(*request,'other','2','12')
            self.assertEqual(reply,dict(result='duplicate',receipt=first['effects'][-1]['receipt']))
            self.assertIsNone(self.invoke(*request,'new','3','13',code=2)['receipt'])
            self.assertEqual(first['effects'],self.invoke('ledger')['effects'])
        saved = self.invoke('ledger')
        self.assertEqual((len(saved['effects']),len(saved['requests'])),(2,6))
        self.invoke('init',code=1)
        self.assertEqual(saved,self.invoke('ledger'))

    def test_racing_requests(self):
        with ThreadPoolExecutor(max_workers=4) as pool:
            replies=list(pool.map(lambda i:self.invoke('issue','publish','draft',str(i),'1','7'),range(8)))
        self.assertEqual([r['result'] for r in replies].count('accepted'),1)
        self.assertEqual({r['receipt'] for r in replies},{1})
        saved=self.invoke('ledger')
        self.assertEqual((len(saved['effects']),len(saved['requests'])),(1,8))


if __name__=='__main__':
    unittest.main()
