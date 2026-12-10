"""Exercise actual Hishel adapter against the existing YUC cache contract.

Loopback HTTP is intentional for protocol fixtures. Production HTTPS and MIME
admission, credential isolation, 24h cap, and disk capacity are separate policy.
"""
import contextlib
import pathlib
import tempfile
import threading
import unittest
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import requests
from hishel import SqliteStorage, CacheOptions
from hishel.requests import CacheAdapter

PAYLOAD = b"p{color:red}"
CASES = {
    "/fresh": {"Cache-Control":"max-age=3600","ETag":'"fresh"'},
    "/age": {"Cache-Control":"max-age=30","Age":"45","ETag":'"age"'},
    "/no-cache": {"Cache-Control":"no-cache, max-age=3600","ETag":'"nocache"'},
    "/modified": {"Cache-Control":"max-age=0","Last-Modified":"Wed, 09 Dec 2026 00:00:00 GMT"},
    "/no-store": {"Cache-Control":"no-store","ETag":'"nostore"'},
    "/private": {"Cache-Control":"private, max-age=3600","ETag":'"private"'},
    "/partial": {"Cache-Control":"max-age=3600"},
    "/etag": {"Cache-Control":"max-age=0","ETag":'"etag"'},
}
counts = Counter()
conditionals = {}

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass

    def do_GET(self):
        counts[self.path] += 1
        headers = CASES[self.path]
        conditionals[self.path] = {k.lower():v for k,v in self.headers.items()}
        unchanged = ((headers.get("ETag") and self.headers.get("If-None-Match")==headers["ETag"])
                     or (headers.get("Last-Modified") and
                         self.headers.get("If-Modified-Since")==headers["Last-Modified"]))
        self.send_response(304 if unchanged else 200)
        for name,value in headers.items():
            self.send_header(name,value)
        if not unchanged:
            self.send_header("Content-Type","text/css")
            self.send_header("Content-Length",str(len(PAYLOAD)))
        self.end_headers()
        if not unchanged:
            self.wfile.write(PAYLOAD)

class HishelProtocolTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1",0),Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever,daemon=True)
        cls.thread.start()
        cls.url = "http://127.0.0.1:"+str(cls.server.server_port)

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def test_persistent_protocol(self):
        for path,expected_count,validator in [
            ("/fresh",1,None),("/etag",2,"If-None-Match"),
            ("/age",2,"If-None-Match"),("/no-cache",2,"If-None-Match"),
            ("/modified",2,"If-Modified-Since"),("/no-store",2,None),("/private",2,None)]:
            with self.subTest(path=path),tempfile.TemporaryDirectory() as directory:
                for _ in range(2):
                    with requests.Session() as session:
                        session.trust_env = False
                        adapter = CacheAdapter(rfc=CacheOptions(shared=True), storage=SqliteStorage(database_path=str(pathlib.Path(directory)/'cache.db'), default_ttl=86400, max_size=64*1024*1024, max_stream_size=16*1024*1024))
                        session.mount("http://",adapter)
                        req = session.prepare_request(requests.Request("GET",self.url+path))
                        with adapter.send(req,stream=True,timeout=(3,3)) as response:
                            response.raise_for_status()
                            self.assertEqual(response.status_code,200)
                            self.assertEqual(b"".join(response.iter_content(4)),PAYLOAD)
                print(path, "requests",counts[path], "conditional",conditionals[path],flush=True)
                self.assertEqual(counts[path],expected_count)
                if validator:
                    self.assertIn(validator.lower(),conditionals[path])

    def test_incomplete_stream_is_not_cached(self):
        with tempfile.TemporaryDirectory() as directory:
            storage = SqliteStorage(database_path=str(pathlib.Path(directory)/"partial.db"),
                                    max_stream_size=16*1024*1024)
            adapter = CacheAdapter(rfc=True,storage=storage)
            with requests.Session() as session:
                session.trust_env = False
                session.mount("http://",adapter)
                req = session.prepare_request(requests.Request("GET",self.url+"/partial"))
                with adapter.send(req,stream=True,timeout=(3,3)) as response:
                    self.assertEqual(next(response.iter_content(4)),PAYLOAD[:4])
                with adapter.send(req,stream=True,timeout=(3,3)) as response:
                    self.assertEqual(b"".join(response.iter_content(4)),PAYLOAD)
            self.assertEqual(counts["/partial"],2)

if __name__ == "__main__":
    unittest.main(verbosity=2)
