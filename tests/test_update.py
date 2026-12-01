import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import launcher


def package(extra_name=None):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w') as archive:
        for name in launcher.REQUIRED:
            contents = {'VERSION': '0.2.0', 'app.py': "print('updated entry point')"}.get(name, '')
            archive.writestr('gentool/' + name, contents)
        if extra_name:
            archive.writestr(extra_name, 'unexpected')
    return buffer.getvalue()


def mock_release(data):
    return json.dumps({
        'tag_name': 'v0.2.0',
        'assets': [{'name': 'gentool-0.2.0.zip', 'digest': 'sha256:' + hashlib.sha256(data).hexdigest()}],
    }).encode()


class UpdateTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        (self.root / 'VERSION').write_text('0.1.0')
        (self.root / 'RELEASE_REPO').write_text('example/gentool')
        (self.root / 'launcher.py').write_bytes(Path(launcher.__file__).read_bytes())
        (self.root / 'app.py').write_text("print('original entry point')")
        (self.root / 'user-workflow.json').write_text('preserve this')

    def test_check_install_restart_and_up_to_date(self):
        bundle = package()
        metadata = mock_release(bundle)
        with patch.object(launcher, 'fetch', return_value=metadata) as fetch:
            launcher.update(self.root, check=True)
            self.assertEqual(fetch.call_count, 1)
            self.assertEqual(launcher.active_release(self.root), self.root)
        with patch.object(launcher, 'fetch', side_effect=[metadata, bundle]) as fetch:
            launcher.update(self.root)
            self.assertEqual(fetch.call_args.args[0],
                             'https://github.com/example/gentool/releases/download/v0.2.0/gentool-0.2.0.zip')
        self.assertEqual(launcher.version_at(launcher.active_release(self.root)), '0.2.0')
        self.assertEqual((self.root / 'user-workflow.json').read_text(), 'preserve this')
        result = subprocess.check_output([sys.executable, str(self.root / 'launcher.py')], text=True)
        self.assertEqual(result.strip(), 'updated entry point')
        with patch.object(launcher, 'fetch', return_value=metadata) as fetch:
            launcher.update(self.root)
            self.assertEqual(fetch.call_count, 1)

    def test_failed_updates_leave_original_active(self):
        bundle = package()
        tampered = package('gentool/../outside.txt')
        for metadata, payload, error in (
            (mock_release(bundle), bundle + b'corrupt', 'checksum'),
            (mock_release(tampered), tampered, 'archive path'),
        ):
            with self.subTest(error=error), patch.object(launcher, 'fetch', side_effect=[metadata, payload]):
                with self.assertRaisesRegex(ValueError, error):
                    launcher.update(self.root)
                self.assertEqual(launcher.active_release(self.root), self.root)
                self.assertFalse((self.root / 'outside.txt').exists())
