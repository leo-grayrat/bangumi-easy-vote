"""Exercise locked package extraction with real tar archives and mock downloads."""
from io import BytesIO
import hashlib
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "server"))
import setup_native as installer


def bundle(names):
    stream = BytesIO()
    with tarfile.open(fileobj=stream, mode="w") as archive:
        for name in [*names, "server/app.py", "ucrt64/bin/unrelated.exe"]:
            item = tarfile.TarInfo(name)
            data = b"native"
            item.size = len(data)
            archive.addfile(item, BytesIO(data))
    return stream.getvalue()


def response(payload):
    stream = BytesIO(payload)
    stream.headers = {}
    return stream


FILES = ["ucrt64/bin/libpango-1.0-0.dll", "ucrt64/share/licenses/pango/COPYING"]


class NativeBootstrapTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name) / "测试 源码"
        self.root.mkdir()
        self.runtime = self.root / "runtime"
        self.app = self.root / "server/app.py"
        self.app.parent.mkdir()
        self.app.write_bytes(b"current application")
        self.payload = bundle(FILES)
        self.lock = {"repository": "https://example.invalid/", "packages": [{
            "name": "pango", "version": "1", "archive": "pango.pkg.tar.zst",
            "size": len(self.payload), "sha256": hashlib.sha256(self.payload).hexdigest(),
            "source": "pango.src.tar.zst", "licenses": ["LGPL"], "homepage": "",
            "files": FILES,
        }]}

    def install(self):
        with patch.object(installer, "request", side_effect=lambda url: response(self.payload)):
            return installer.ensure_native(self.runtime, self.lock)

    def test_clean_checkout_installs_only_selected_files_and_reuses_them(self):
        self.assertTrue(self.install())
        self.assertTrue(installer.native_present(self.runtime, self.lock))
        self.assertEqual(self.app.read_bytes(), b"current application")
        self.assertFalse((self.runtime / "pango/bin/unrelated.exe").exists())
        self.assertEqual((self.runtime / "pango/share/licenses/pango/COPYING").read_bytes(), b"native")
        with patch.object(installer, "request") as request:
            self.assertFalse(installer.ensure_native(self.runtime, self.lock))
            request.assert_not_called()

    def test_missing_native_file_is_restored_without_touching_cache(self):
        self.install()
        missing = self.runtime / "pango/bin/libpango-1.0-0.dll"
        missing.unlink()
        cache = self.runtime / "uv-cache/keep"
        cache.parent.mkdir()
        cache.write_bytes(b"cached")
        self.assertTrue(self.install())
        self.assertTrue(missing.is_file())
        self.assertEqual(cache.read_bytes(), b"cached")

    def test_changed_lock_replaces_old_version(self):
        self.install()
        self.lock["packages"][0]["version"] = "2"
        self.assertTrue(self.install())
        self.assertTrue(installer.native_present(self.runtime, self.lock))

    def test_bad_download_or_incomplete_archive_preserves_existing_files(self):
        old = self.runtime / "pango/bin/keep.dll"
        old.parent.mkdir(parents=True)
        old.write_bytes(b"old native")
        with patch.object(installer, "request", side_effect=OSError("offline")), patch.object(installer.time, "sleep"):
            with self.assertRaises(OSError):
                installer.ensure_native(self.runtime, self.lock)
        with patch.object(installer, "request", side_effect=lambda url: response(b"bad")), patch.object(installer.time, "sleep"):
            with self.assertRaisesRegex(ValueError, "SHA256"):
                installer.ensure_native(self.runtime, self.lock)
        self.payload = bundle(FILES[1:])
        self.lock["packages"][0]["sha256"] = hashlib.sha256(self.payload).hexdigest()
        import subprocess
        with self.assertRaises(subprocess.CalledProcessError):
            self.install()
        self.assertEqual(old.read_bytes(), b"old native")
        self.assertFalse(installer.native_present(self.runtime, self.lock))


if __name__ == "__main__":
    unittest.main()
