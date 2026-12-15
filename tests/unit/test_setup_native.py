"""Test installation from a verified release without modifying source or caches."""
from io import BytesIO
import hashlib
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "server"))
import setup_native as installer


def bundle(files=installer.REQUIRED_FILES):
    stream = BytesIO()
    with zipfile.ZipFile(stream, "w") as archive:
        for name in files:
            archive.writestr("runtime/" + name, b"native")
        archive.writestr("server/app.py", b"old application")
        archive.writestr("runtime/uv-cache/old", b"old cache")
        archive.writestr("runtime/pango/share/licenses/example", b"license")
    return stream.getvalue()


class NativeBootstrapTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.runtime = self.root / "runtime"
        self.app = self.root / "server/app.py"
        self.app.parent.mkdir()
        self.app.write_bytes(b"current application")

    def install(self, payload):
        with patch.object(installer, "NATIVE_SHA256", hashlib.sha256(payload).hexdigest()), \
             patch.object(installer.urllib.request, "urlopen", return_value=BytesIO(payload)):
            return installer.ensure_native(self.runtime)

    def test_clean_checkout_installs_only_native_files_and_reuses_them(self):
        self.assertTrue(self.install(bundle()))
        self.assertTrue(installer.native_present(self.runtime))
        self.assertEqual(self.app.read_bytes(), b"current application")
        self.assertFalse((self.runtime / "uv-cache").exists())
        self.assertEqual((self.runtime / "pango/share/licenses/example").read_bytes(), b"license")
        with patch.object(installer.urllib.request, "urlopen") as request:
            self.assertFalse(installer.ensure_native(self.runtime))
            request.assert_not_called()

    def test_missing_native_file_is_restored_without_touching_cache(self):
        self.install(bundle())
        missing = self.runtime / installer.REQUIRED_FILES[0]
        missing.unlink()
        cache = self.runtime / "uv-cache/keep"
        cache.parent.mkdir()
        cache.write_bytes(b"cached")
        self.assertTrue(self.install(bundle()))
        self.assertTrue(missing.is_file())
        self.assertEqual(cache.read_bytes(), b"cached")

    def test_bad_download_or_incomplete_archive_preserves_existing_files(self):
        old = self.runtime / "pango/bin/keep.dll"
        old.parent.mkdir(parents=True)
        old.write_bytes(b"old native")
        with patch.object(installer.urllib.request, "urlopen", side_effect=OSError("offline")):
            with self.assertRaises(OSError):
                installer.ensure_native(self.runtime)
        with patch.object(installer.urllib.request, "urlopen", return_value=BytesIO(b"bad")):
            with self.assertRaisesRegex(ValueError, "SHA256"):
                installer.ensure_native(self.runtime)
        with self.assertRaisesRegex(ValueError, "missing native runtime"):
            self.install(bundle(installer.REQUIRED_FILES[1:]))
        self.assertEqual(old.read_bytes(), b"old native")
        self.assertFalse(installer.native_present(self.runtime))


if __name__ == "__main__":
    unittest.main()
