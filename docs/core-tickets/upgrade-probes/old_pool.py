"""C096. A live 0.1.0 process after a deliberately unsupported shared upgrade."""
import argparse
from contextlib import nullcontext
import json
from pathlib import Path
import subprocess
import tempfile

from reservations import copy_database, demo, ops, request, sql


def paused(port):
    return request(port, '/queues/payments')['paused']


def probe(writer, candidate, original, target, isolated):
    active = target if isolated else original
    with demo(writer, original) as worker:
        request(worker, '/queues/payments/pause', {})
        assert paused(worker)
        copy_database(original, target)
        backup = ops['snapshot'](target)
        # Negative control only. An actual offline activation requires all
        # legacy workers to be stopped and isolated before the upgrade.
        with demo(candidate, active, upgrade=True) as p:
            assert paused(p)
            before = ops['snapshot'](active)
            request(worker, '/queues/payments/resume', {})
            assert not paused(worker)
            new_value = paused(p)
            assert new_value == isolated
            after = ops['snapshot'](active)
            assert (before == after) == isolated
        if not isolated:
            assert ops['snapshot'](target) == backup
    for _ in range(2):
        with demo(candidate, active) as p:
            assert paused(p) == new_value
        assert ops['snapshot'](active) == after
    return dict(target='restored_copy' if isolated else 'same_journal', original_paused=False,
                upgraded_paused=new_value, upgraded_unchanged=before == after, stable_reopens=2)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('writer', type=Path)
    parser.add_argument('candidate', type=Path)
    parser.add_argument('--pg-port', type=int)
    args = parser.parse_args()
    if not __debug__:
        raise SystemExit('Enable Python assertions')
    binaries = [args.writer.resolve(), args.candidate.resolve()]
    assert [subprocess.check_output([b,'--version'],text=True).strip() for b in binaries] == ['0.1.0','0.1.1']
    for backend in (['sqlite', 'pg'] if args.pg_port else ['sqlite']):
        with tempfile.TemporaryDirectory() as tmp:
            def database(name):
                return nullcontext(Path(tmp)/name) if backend == 'sqlite' else ops['postgres'](args.pg_port)
            for isolated in (False, True):
                with database('source') as source, database('copy') as target:
                    if backend == 'pg':
                        assert sql(source, 'SHOW server_version').startswith('16.')
                    result = probe(*binaries, source, target, isolated)
                print(json.dumps(dict(engine=backend, **result)), flush=True)
