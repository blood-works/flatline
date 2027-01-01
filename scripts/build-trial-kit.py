"""Build an unsigned, offline trial archive. Never tag, publish or contact a service."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
INSTALL = runpy.run_path(str(ROOT/'tools/agents/install.py'))
KIT = Path('docs/core-tickets/trial-kit')
FILES = ('README.md','provider.py','review.py','test_provider.py','test_review.py','trial-record.md')


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def prepare(folder):
    version, blood = INSTALL['VERSION'], INSTALL['BLOOD']
    (folder/'version').write_text(version+'\n')
    # Use the same packaged sources, skills, licences and offline init path as the CLI.
    subprocess.run([sys.executable,'-B',ROOT/'apps/dev-cli/scripts/package.py',folder],check=True)
    kit = folder/'kit'
    packages = sorted(p.parent.relative_to(kit).as_posix()
                      for p in (kit/'packages').rglob('package.blood'))
    if packages != sorted('packages/'+p for p in INSTALL['FOLDERS'].values()):
        raise ValueError('incomplete developer package')
    for package in packages:
        if f'version: "{version}"' not in (kit/package/'package.blood').read_text():
            raise ValueError(f'version mismatch in {package}')
    workspace = (ROOT/'workspace.blood').read_text()
    if f'toolchain: "{blood}"' not in workspace:
        raise ValueError('workspace and installer use different Blood versions')
    workspace, n = re.subn(r'members:\s*\[[^\]]+\]', 'members: '+json.dumps(packages),workspace)
    if n != 1:
        raise ValueError('unexpected workspace member list')
    (kit/'workspace.blood').write_text(workspace)
    # Restore test-only dependencies for the handbook. Init strips them in consumers.
    for name in ('package.blood','handbook_tests.blood'):
        shutil.copyfile(ROOT/'packages/workflow'/name,kit/'packages/workflow'/name)
    INSTALL['check_version'](kit)
    INSTALL['run'](kit,'blood','pkg','lock','--offline')
    original = INSTALL['locked']((ROOT/'package.lock').read_text())
    reduced = INSTALL['locked']((kit/'package.lock').read_text())
    if not reduced or not reduced.items() <= original.items():
        raise ValueError('trial dependency differs from the source lock')
    for rel in [*(KIT/f for f in FILES),Path('scripts/trial_history.py'),
                Path('scripts/test-trial-history.py'),Path('scripts/trial_capture.py'),Path('docs/handbook.md'),
                Path('docs/p0-operators.md'),Path('docs/p0-versions.md')]:
        (kit/rel.parent).mkdir(parents=True,exist_ok=True)
        shutil.copyfile(ROOT/rel,kit/rel)
    (kit/'README.md').write_text(
        '# Flatline recovery trial\n\n'
        'Start with the [offline instructions](docs/core-tickets/trial-kit/README.md). '
        'This development kit is unsigned and untagged. Use disposable synthetic data only.\n')
    return dict(flatline=version,blood=blood,source_lock_sha256=sha(ROOT/'package.lock'),
                consumer_profiles=packages,tag=None)


def build(dest):
    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp)
        meta = prepare(folder)
        root = folder/'kit'
        files = {}
        for path in sorted(root.rglob('*')):
            if path.is_symlink():
                raise ValueError('linked file in kit')
            if path.is_file():
                files[path.relative_to(root).as_posix()] = sha(path)
        meta['files'] = files
        (root/'manifest.json').write_text(json.dumps(meta,indent=2,sort_keys=True)+'\n')
        with zipfile.ZipFile(dest,'x',compression=zipfile.ZIP_STORED) as archive:
            for name in [*files,'manifest.json']:
                info = zipfile.ZipInfo(name)
                info.create_system = 3
                info.external_attr = 0o100644 << 16
                archive.writestr(info,(root/name).read_bytes())
        return dict(sha256=sha(dest),manifest_sha256=sha(root/'manifest.json'),
                    files=len(files),source_lock_sha256=meta['source_lock_sha256'],
                    kit_lock_sha256=files['package.lock'],flatline=meta['flatline'],blood=meta['blood'])


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output',type=Path,help='new ZIP file in a local scratch directory')
    print(json.dumps(build(parser.parse_args().output),sort_keys=True))
