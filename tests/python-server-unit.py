"""API compatibility tests for the replacement backend (no real network)."""
import json
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]/"scripts"))
from server import create_app
from yuc_importer import catalog_for,match_title
from yuc_renderer import parse_source

class ServerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = pathlib.Path(self.tmp.name)
        self.client = create_app(self.root).test_client()

    def test_storage_compatibility(self):
        response = self.client.post("/api/poster/assets?scope=project-demo&filename=test.png",
                                    data=b"1234",content_type="image/png")
        self.assertEqual(response.status_code,201)
        asset = response.json["asset"]
        asset_url = "/api/poster/assets/project-demo/"+asset["assetId"]
        self.assertEqual(self.client.get(asset_url).data,b"1234")
        self.assertEqual(self.client.delete(asset_url).json,{"deleted":True})
        self.assertEqual(self.client.get(asset_url).status_code,404)
        for mode in ("red","black","controversy","favorite","midseason-change","bgm-deviation"):
            url = f"/api/poster/state?scope=project-demo&mode={mode}"
            self.assertEqual(self.client.put(url,json={"project":{"mode":mode}}).status_code,200)
            self.assertEqual(self.client.get(url).json["project"]["mode"],mode)
        url = "/api/poster/visuals?scope=project-demo"
        self.assertEqual(self.client.put(url,json={"visuals":[{"title":"测试"}]}).status_code,200)
        self.assertEqual(self.client.get(url).json["visuals"],[{"title":"测试"}])

    def test_missing_and_malformed_state(self):
        url = "/api/poster/state?scope=demo&mode=red"
        self.assertIsNone(self.client.get(url).json["project"])
        path = self.root / ".local" / "poster-projects" / "demo--red.json"
        path.parent.mkdir(parents=True)
        path.write_text("{",encoding="utf-8")
        self.assertNotEqual(self.client.get(url).status_code,200)

    def test_static_allowlist(self):
        (self.root/"index.html").write_text("ok")
        (self.root/"secret.txt").write_text("secret")
        self.assertEqual(self.client.get("/").data,b"ok")
        self.assertEqual(self.client.get("/secret.txt").status_code,404)
        self.assertEqual(self.client.get("/.local/poster-projects/demo.json").status_code,404)
        self.assertEqual(self.client.post("/api/poster/assets?scope=..&filename=a.png",
                         data=b"123",content_type="image/png").status_code,400)

    def test_catalog_match(self):
        source = "<html><body><article><div><img src='/a.png' width='180'></div><div><table width='500'><tr><td><p class='title_cn_r'>A &amp; B<br>第二季</p></td></tr></table></div></article></body></html>"
        _,cards = parse_source(source,"https://yuc.wiki/202607/")
        catalog = catalog_for(cards)
        self.assertEqual(len(catalog),1)
        self.assertEqual(match_title(catalog,"A&B第二季")[1],"A & B 第二季")

    def test_stream_contract(self):
        request = {"sourceUrl":"https://yuc.wiki/202607/","entries":[{"entryId":"a","title":"A"}]}
        expected = [{"type":"catalog","total":1},{"type":"complete","result":{"results":[]}}]
        with patch("server.import_events",return_value=iter(expected)):
            response = self.client.post("/api/yuc/import-stream",json=request)
            self.assertEqual([json.loads(line) for line in response.data.splitlines()],expected)

if __name__=="__main__":
    unittest.main()
