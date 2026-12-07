"""Build a minimal redistributable ZIP without models, settings, or dependencies."""
import argparse
import os
from pathlib import Path
import re
import sys
import zipfile

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
from launcher import REPOSITORY, version_at, version_key

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--repo', default=os.environ.get('GITHUB_REPOSITORY'))
parser.add_argument('--tag', help='Require the release tag to match VERSION')
args = parser.parse_args()
version = version_at(root)
version_key(version)
if args.tag and args.tag != 'v' + version:
    parser.error(f'Expected release tag v{version}, got {args.tag}.')
if args.repo and (not re.fullmatch(REPOSITORY, args.repo) or args.repo.endswith('.')):
    parser.error('Expected a GitHub repository as OWNER/REPO.')
destination = root / 'dist' / f'gentool-{version}.zip'
destination.parent.mkdir(exist_ok=True)
files = ['app.py', 'pipeline.py', 'launcher.py', 'README.md', 'VERSION', 'start.sh', 'start.bat', 'CHANGELOG.md']
files += [str(p.relative_to(root)) for p in (root / 'web').glob('*') if p.is_file()]
files += [str(p.relative_to(root)) for p in (root / 'docs' / 'screenshots').glob('*.jpg') if p.is_file()]
files.append('docs/ui-style.md')
with zipfile.ZipFile(destination, 'w', zipfile.ZIP_DEFLATED) as archive:
    for name in files:
        archive.write(root / name, 'gentool/' + name.replace('\\', '/'))
    if args.repo:
        archive.writestr('gentool/RELEASE_REPO', args.repo + '\n')
print(f'{destination} ({destination.stat().st_size:,} bytes)')
