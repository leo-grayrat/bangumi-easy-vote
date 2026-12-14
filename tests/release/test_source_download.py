"""Regression tests for release source downloads."""
import hashlib
import importlib.util
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "release_sources", Path(__file__).resolve().parents[2] / "scripts/release/collect_sources.py"
)
sources = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sources)


def response(data, length=None):
    stream = io.BytesIO(data)
    stream.headers = {} if length is None else {"Content-Length": str(length)}
    return stream


class DownloadTests(unittest.TestCase):
    def test_truncated_response_is_retried(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "source.tar.zst"
            with patch.object(sources, "request", side_effect=[
                response(b"abc", 6), response(b"abcdef", 6)
            ]) as request, patch.object(sources.time, "sleep"):
                result = sources.download("https://example.invalid/source", path)
            self.assertEqual(request.call_count, 2)
            self.assertEqual(path.read_bytes(), b"abcdef")
            self.assertEqual(result["sha256"], hashlib.sha256(b"abcdef").hexdigest())

    def test_repeated_truncation_leaves_no_archive(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "source.tar.zst"
            with patch.object(sources, "request", side_effect=[
                response(b"abc", 6) for _ in range(3)
            ]) as request, patch.object(sources.time, "sleep"):
                with self.assertRaisesRegex(ValueError, "Incomplete download"):
                    sources.download("https://example.invalid/source", path)
            self.assertEqual(request.call_count, 3)
            self.assertFalse(path.exists())

    def test_response_without_content_length(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "source.tar.zst"
            with patch.object(sources, "request", return_value=response(b"abcdef")):
                sources.download("https://example.invalid/source", path)
            self.assertEqual(path.read_bytes(), b"abcdef")


if __name__ == "__main__":
    unittest.main()
