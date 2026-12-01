"""Launch GenTool or install a verified GitHub release for the next launch."""
import argparse
from contextlib import contextmanager
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import runpy
import shutil
import sys
import tempfile
import urllib.error
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent
LIMIT = 16 * 1024 * 1024
VERSION = r'(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}'
REPOSITORY = r'[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_][A-Za-z0-9_.-]*'
REQUIRED = {'VERSION', 'app.py', 'web/index.html', 'web/app.js', 'web/style.css'}


def version_key(version):
    if not re.fullmatch(VERSION, version):
        raise ValueError(f'Expected a stable version like 0.2.0, got {version!r}.')
    return tuple(map(int, version.split('.')))


def version_at(folder):
    return (folder / 'VERSION').read_text(encoding='utf-8').strip()


def active_release(root):
    pointer = root / '.updates' / 'current'
    if not pointer.exists():
        return root
    name = pointer.read_text(encoding='utf-8').strip()
    if not re.fullmatch(r'release-[a-z0-9_]+', name):
        raise ValueError('Invalid update pointer.')
    release = pointer.parent / name
    # Extracting a newer ZIP over the original folder should also work.
    return release if version_key(version_at(release)) > version_key(version_at(root)) else root


def fetch(url, limit):
    request = urllib.request.Request(url, headers={'User-Agent': 'GenTool updater'})
    with urllib.request.urlopen(request, timeout=30) as response:
        result = response.read(limit + 1)
    if len(result) > limit:
        raise ValueError('Release response exceeded the size limit.')
    return result


def extract_release(data, destination):
    # Copy ordinary files into a fresh directory without applying ZIP metadata.
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        if len(entries) > 256 or sum(e.file_size for e in entries) > LIMIT:
            raise ValueError('Unpacked release exceeds the size limit.')
        seen = set()
        for entry in entries:
            parts = entry.filename.removesuffix('/').split('/')
            if parts[0] != 'gentool' or any(
                not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]*', part)
                or part.endswith('.')
                or re.fullmatch(r'(?i:con|prn|aux|nul|com[1-9]|lpt[1-9])', part.split('.')[0])
                for part in parts
            ):
                raise ValueError(f'Unexpected archive path: {entry.filename!r}')
            if entry.is_dir():
                continue
            relative = PurePosixPath(*parts[1:]).as_posix()
            if relative == '.' or relative.casefold() in seen:
                raise ValueError(f'Invalid or duplicate release file: {entry.filename!r}')
            seen.add(relative.casefold())
            target = destination.joinpath(*parts[1:])
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(entry) as source, target.open('xb') as output:
                shutil.copyfileobj(source, output)
        if not all((destination / name).is_file() for name in REQUIRED):
            raise ValueError('Release is missing GenTool app files.')


@contextmanager
def update_lock(folder):
    with (folder / 'lock').open('a+b') as lock:
        if os.name == 'nt':
            import msvcrt
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def update(root, repo=None, *, check=False):
    if repo is None:
        repo_file = root / 'RELEASE_REPO'
        if not repo_file.exists():
            raise ValueError('This build has no release repository. Use an official release ZIP or pass --repo OWNER/REPO.')
        repo = repo_file.read_text(encoding='utf-8').strip()
    if not re.fullmatch(REPOSITORY, repo) or repo.endswith('.'):
        raise ValueError('Enter a GitHub repository as OWNER/REPO.')
    current = version_at(active_release(root))
    try:
        release = json.loads(fetch(f'https://api.github.com/repos/{repo}/releases/latest', LIMIT))
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            raise ValueError(f'No public stable release found for {repo}.') from exc
        raise
    tag = release['tag_name']
    if not tag.startswith('v') or release.get('draft') or release.get('prerelease'):
        raise ValueError('Expected a stable GenTool release tagged vMAJOR.MINOR.PATCH.')
    latest = tag[1:]
    if version_key(latest) <= version_key(current):
        print(f'GenTool {current} is up to date.')
        return
    name = f'gentool-{latest}.zip'
    asset = next((asset for asset in release['assets'] if asset['name'] == name), None)
    digest = (asset.get('digest') or '') if asset else ''
    if not re.fullmatch(r'sha256:[a-f0-9]{64}', digest):
        raise ValueError(f'The {name} release asset is missing a GitHub SHA-256 checksum.')
    if check:
        print(f'GenTool {latest} is available. Run the launcher with --update to install it.')
        return
    data = fetch(f'https://github.com/{repo}/releases/download/{tag}/{name}', LIMIT)
    if 'sha256:' + hashlib.sha256(data).hexdigest() != digest:
        raise ValueError('Downloaded ZIP did not match the release checksum.')

    folder = root / '.updates'
    folder.mkdir(exist_ok=True)
    with update_lock(folder):
        if version_key(latest) <= version_key(version_at(active_release(root))):
            print('GenTool already has this release or a newer one.')
            return
        staged = Path(tempfile.mkdtemp(prefix='release-', dir=folder))
        try:
            extract_release(data, staged)
            if version_at(staged) != latest:
                raise ValueError('The packaged version does not match the release tag.')
            pointer = folder / 'current.tmp'
            pointer.write_text(staged.name + '\n', encoding='utf-8')
            pointer.replace(folder / 'current')
        except Exception:
            shutil.rmtree(staged)
            raise
    print(f'GenTool {latest} installed. Start GenTool normally, or restart it if it is running.')


def main():
    args = sys.argv[1:]
    if args and args[0] in ('--update', '--check-update'):
        parser = argparse.ArgumentParser(description=__doc__)
        action = parser.add_mutually_exclusive_group(required=True)
        action.add_argument('--update', action='store_true')
        action.add_argument('--check-update', action='store_true')
        parser.add_argument('--repo', help='Public GitHub OWNER/REPO for a locally built ZIP')
        options = parser.parse_args(args)
        update(ROOT, options.repo, check=options.check_update)
        return
    release = active_release(ROOT)
    sys.path.insert(0, str(release))
    runpy.run_path(str(release / 'app.py'), run_name='__main__')


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, zipfile.BadZipFile) as exc:
        sys.exit(f'GenTool: {exc}')
