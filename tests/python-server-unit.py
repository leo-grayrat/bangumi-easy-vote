"""API compatibility tests for the replacement backend (no real network)."""
import json
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import patch, Mock

sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]/"scripts"))
from server import create_app
import http_client
import requests
from yuc_importer import match_title,import_events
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
        _,catalog = parse_source(source,"https://yuc.wiki/202607/")
        self.assertEqual(len(catalog),1)
        self.assertEqual(match_title(catalog,"A&B第二季").title,"A & B 第二季")

    def test_import_passes_matched_node_and_preserves_events(self):
        source = self.root / "source.html"
        source.write_text("<html><body><article><div><img src='/a.png' width='180'></div>"
                          "<div><table width='500'><tr><td><p class='title_cn_r'>Card</p>"
                          "</td></tr></table></div></article></body></html>",encoding="utf-8")
        url = "https://yuc.wiki/202607/"
        resource = Mock()
        resource.get.return_value = (source,"text/html",url)
        def render(doc,source_url,selected,resources):
            index, card = selected[0]
            self.assertEqual(index,1)
            self.assertEqual(card.title,"Card")
            self.assertIs(card.table,doc.xpath("//table")[0])
            visual = self.root/"visual.png"
            visual.write_bytes(b"visual")
            yield {"index":1,"status":"ok","contentType":"image/png","visualUrl":"https://yuc.wiki/a.png",
                   "visual_path":visual,"png":b"card"}
        with patch("yuc_importer.Resources",return_value=resource), \
             patch("yuc_importer.render_results",side_effect=render):
            events = list(import_events(self.root,url,[{"entryId":"missing","title":"Absent"},
                                                       {"entryId":"a","title":"Card"}]))
        self.assertEqual([e["type"] for e in events],
            ["catalog","entry-start","entry-result","entry-start","entry-result","complete"])
        results = events[-1]["result"]["results"]
        self.assertEqual([r["status"] for r in results],["not-found","ok"])
        self.assertEqual(self.client.get(results[1]["infoCard"]["url"]).data,b"card")
        self.assertEqual(self.client.get(results[1]["visual"]["url"]).data,b"visual")
        resource.close.assert_called_once()

    def test_shared_upstream_client(self):
        with http_client.session() as session:
            self.assertFalse(session.trust_env)
            adapter = Mock()
            adapter.send.return_value = Mock(spec=requests.Response)
            with patch.object(session,"get_adapter",return_value=adapter), \
                 patch.dict("os.environ",{"REQUESTS_CA_BUNDLE":"/test-ca.pem"}), \
                 patch("requests.utils.get_environ_proxies",return_value={"https":"http://proxy:8080"}):
                session.cookies.set("old","secret")
                http_client.send(session,"https://example.com",headers={"Authorization":"Bearer token"})
            prepared = adapter.send.call_args.args[0]
            kwargs = adapter.send.call_args.kwargs
            self.assertNotIn("Cookie",prepared.headers)
            self.assertEqual(prepared.headers["Authorization"],"Bearer token")
            self.assertTrue(kwargs["stream"])
            self.assertEqual(kwargs["timeout"],(10,25))
            self.assertEqual(kwargs["verify"],"/test-ca.pem")
            self.assertEqual(kwargs["proxies"],{"https":"http://proxy:8080"})
        response = Mock()
        response.iter_content.return_value = iter([b"123",b"456"])
        with self.assertRaises(ValueError):
            list(http_client.bounded_blocks(response,5))

    def test_stream_contract(self):
        request = {"sourceUrl":"https://yuc.wiki/202607/","entries":[{"entryId":"a","title":"A"}]}
        expected = [{"type":"catalog","total":1},{"type":"complete","result":{"results":[]}}]
        with patch("server.import_events",return_value=iter(expected)):
            response = self.client.post("/api/yuc/import-stream",json=request)
            self.assertEqual([json.loads(line) for line in response.data.splitlines()],expected)

if __name__=="__main__":
    unittest.main()
