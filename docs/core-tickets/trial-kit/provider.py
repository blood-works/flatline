"""Local synthetic effects. Run in a reviewer-owned directory outside the workflow backup."""
import argparse
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys


PARENT = {'ship':'fulfil', 'notify':'publish'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    commands = parser.add_subparsers(dest='action', required=True)
    commands.add_parser('init')
    commands.add_parser('ledger')
    issue = commands.add_parser('issue')
    issue.add_argument('kind', choices=('fulfil', 'publish', *PARENT))
    issue.add_argument('operation')
    issue.add_argument('key')
    issue.add_argument('attempt', type=int)
    issue.add_argument('value', help='Synthetic cents, document revision or parent receipt')
    issue.add_argument('--lose-reply', action='store_true')
    args = parser.parse_args()
    dbfile = args.folder.resolve()/'synthetic-provider.sqlite'
    if args.action == 'init':
        args.folder.mkdir(mode=0o700)
        with closing(sqlite3.connect(dbfile)) as db:
            db.executescript("""
                CREATE TABLE effects(receipt INTEGER PRIMARY KEY, kind TEXT, operation TEXT,
                    value INTEGER, UNIQUE(kind,operation));
                CREATE TABLE requests(seq INTEGER PRIMARY KEY, kind TEXT, operation TEXT,
                    command TEXT, attempt INTEGER, value INTEGER, result TEXT,
                    receipt INTEGER REFERENCES effects, lost INTEGER);
            """)
        return 0
    mode = 'ro' if args.action == 'ledger' else 'rw'
    with closing(sqlite3.connect(dbfile.as_uri()+'?mode='+mode, uri=True, timeout=10)) as db:
        db.row_factory = sqlite3.Row
        if args.action == 'ledger':
            db.execute('BEGIN')
            print(json.dumps({table:[dict(r) for r in db.execute('SELECT * FROM '+table+' ORDER BY 1')]
                              for table in ('requests','effects')}, sort_keys=True))
            return 0
        if not args.operation.strip() or not args.key.strip() or not (0 < args.attempt < 2**63):
            parser.error('supply operation, command and a positive attempt')
        if not args.value.isascii() or not args.value.isdecimal() or not (0 < int(args.value) < 2**63):
            parser.error('expected positive integer cents, revision or parent receipt')
        value = int(args.value)
        with db:
            db.execute('BEGIN IMMEDIATE')
            identity = args.kind, args.operation
            row = db.execute('SELECT * FROM effects WHERE kind=? AND operation=?',identity).fetchone()
            permitted = True
            if args.kind in PARENT:
                permitted = db.execute(
                    'SELECT 1 FROM effects WHERE kind=? AND operation=? AND receipt=?',
                    (PARENT[args.kind],args.operation,value)).fetchone() is not None
            if not permitted:
                receipt, result = None, 'conflict'
            elif row is None:
                receipt = db.execute('INSERT INTO effects(kind,operation,value) VALUES(?,?,?)',
                                     (*identity,value)).lastrowid
                result = 'accepted'
            elif value == row['value']:
                receipt, result = row['receipt'], 'duplicate'
            else:
                receipt, result = None, 'conflict'
            db.execute('INSERT INTO requests VALUES(NULL,?,?,?,?,?,?,?,?)',
                       (*identity,args.key,args.attempt,value,result,receipt,args.lose_reply))
    # The transaction has committed. Suppress stdout and give only an ambiguous exit.
    if args.lose_reply:
        return 75
    print(json.dumps(dict(result=result,receipt=receipt)))
    return 2 if result=='conflict' else 0


if __name__ == '__main__':
    sys.exit(main())
