"""FL-18. Run from an isolated checkout with a disposable local PG16 server."""
import argparse, json, os, re, runpy, sqlite3, subprocess, tempfile
from pathlib import Path
from contextlib import closing, nullcontext

def probe(root, candidate, port):
    ops=runpy.run_path(str(root/'scripts/definition-protocol.py'))
    sql, demo, snapshot=ops['sql'],ops['demo'],ops['snapshot']
    old='4c5a2927b2de9b14029e5c6b6f0c42b783ab9fe4'
    for engine in ('sqlite','pg'):
        source=subprocess.check_output(['git','show',f'{old}:stores/{engine}/schema.blood'],cwd=root,text=True)
        ddl=source.split('SCHEMA_DDL: str = """')[1].split('"""')[0]
        field='BIGINT' if engine=='pg' else 'INTEGER'
        for case,pattern,replacement in [
            ('control',None,None),
            ('missing_column',r'    progress_json TEXT NOT NULL DEFAULT [^,]+,',''),
            ('missing_dedupe_unique','dedupe_key TEXT UNIQUE','dedupe_key TEXT'),
            ('missing_intent_pk',r'(idempotency_key TEXT[^,]*?) PRIMARY KEY',r'\1'),
            ('missing_child_pair',r',\s*PRIMARY KEY \(barrier_id, child_workflow_id\)',''),
            ('missing_audit_pair',r',\s*PRIMARY KEY \(workflow_id, seq\)',''),
            ('wrong_attempt_type','    attempt '+field+' NOT NULL','    attempt TEXT NOT NULL'),
        ]:
            if pattern:
                mutated,n=re.subn(pattern,replacement,ddl)
                assert n==1,(case,n)
            else:
                mutated=ddl
            with tempfile.TemporaryDirectory() as tmp:
                handle=nullcontext(Path(tmp)/'db') if engine=='sqlite' else ops['postgres'](port)
                with handle as db:
                    init=mutated+"\nINSERT INTO schema_meta(key,value) VALUES ('schema_version','1');"
                    if engine=='sqlite':
                        with closing(sqlite3.connect(db)) as conn:
                            conn.executescript(init)
                    else:
                        sql(db,init)
                    snap=snapshot(db)
                    status=[]
                    for upgrading in (True,False,False):
                        try:
                            with demo(candidate,db,upgrade=upgrading) as p:
                                ops['request'](p,'/intents/unknown-outcomes')
                                status.append('serving')
                        except RuntimeError as exc:
                            if 'exited before listening' not in str(exc): raise
                            status.append('refused')
                            break
                    rows=sql(db,'SELECT key,value FROM schema_meta ORDER BY key')
                    if isinstance(rows,str):
                        rows=[row.split('|') for row in rows.strip().splitlines()]
                    print(json.dumps(dict(engine=engine,case=case,opens=status,markers=dict(rows),unchanged=snap==snapshot(db))),flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('candidate',type=Path)
    parser.add_argument('--pg-port',type=int,required=True)
    args=parser.parse_args()
    probe(Path.cwd(),args.candidate.resolve(),args.pg_port)

