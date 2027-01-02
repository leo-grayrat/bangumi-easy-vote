"""API compatibility tests for the replacement backend (no real network)."""
import json
from io import BytesIO
from PIL import Image
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import patch, Mock

sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[2]/"server"))
from app import create_app
import http_client
import requests
from yuc.importer import match_title,import_events
import poster_store
import questionnaire_store
import tmdb_client
from yuc.renderer import parse_source

def png(color):
    stream = BytesIO()
    Image.new("RGB",(2,2),color).save(stream,format="PNG")
    return stream.getvalue()

class ServerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = pathlib.Path(self.tmp.name)
        self.client = create_app(self.root).test_client()

    def test_questionnaire_storage(self):
        base = "/api/questionnaire/projects/survey"
        initial = self.client.get(base).json
        self.assertIsNone(initial["project"])
        a = self.client.post(base+"/assets",data=png("red"),content_type="image/png").json["asset"]
        duplicate = self.client.post(base+"/assets",data=png("red"),content_type="application/octet-stream").json["asset"]
        self.assertEqual(a,duplicate)
        b = self.client.post(base+"/assets",data=png("blue"),content_type="image/png").json["asset"]
        project = {"id":"survey","title":"问卷","entries":[{"id":"1","visualAssetId":a["id"],"infoCardAssetId":b["id"],"selectedAssetId":a["id"]},{"id":"2","visualAssetId":a["id"]}]}
        def save(expected):
            return self.client.put(base,json={"project":project,"revision":expected})
        first = save(initial["revision"])
        self.assertEqual(first.status_code,200)
        self.assertEqual(self.client.get(base).json["project"],project)
        self.assertEqual(len(list((self.root/".local/questionnaire-assets/survey").iterdir())),2)
        with self.client.get(a["url"]+"?download=01-test.png") as download:
            self.assertIn("filename=01-test.png",download.headers["Content-Disposition"])
            self.assertEqual(download.data,png("red"))
        self.assertEqual(self.client.get(a["url"].replace("/survey/","/another/")).status_code,404)
        project["entries"].pop(0)
        second = save(first.json["revision"])
        self.assertEqual(second.status_code,200)
        self.assertEqual(self.client.get(b["url"]).status_code,200)
        # A stale page cannot undo the newer project; unreferenced assets remain
        # available to outstanding uploads until a subsequent startup.
        self.assertEqual(save(first.json["revision"]).status_code,200)  # Retry after a lost response.
        project["title"] = "stale edit"
        self.assertEqual(save(first.json["revision"]).status_code,409)
        project["title"] = "问卷"
        questionnaire_store.collect_unused_assets(self.root)
        self.assertEqual(self.client.get(b["url"]).status_code,404)
        self.assertEqual(self.client.get(a["url"]).status_code,200)
        project["entries"].clear()
        self.assertEqual(save(second.json["revision"]).status_code,200)
        self.assertEqual(self.client.get(a["url"]).status_code,200)
        questionnaire_store.collect_unused_assets(self.root)
        self.assertEqual(self.client.get(a["url"]).status_code,404)
        self.assertEqual(self.client.post(base+"/assets",data=b"x",content_type="image/png").status_code,400)
        self.assertFalse((self.root/"exports").exists())

    def test_questionnaire_orphans_and_project_ids(self):
        base = "/api/questionnaire/projects/orphan"
        a = self.client.post(base+"/assets",data=png("red"),content_type="image/png").json["asset"]
        self.assertIsNone(self.client.get(base).json["project"])
        # A damaged project is not equivalent to a missing one.
        other = "/api/questionnaire/projects/damaged"
        b = self.client.post(other+"/assets",data=png("blue"),content_type="image/png").json["asset"]
        damaged = self.root/".local/questionnaire-projects/damaged.json"
        damaged.parent.mkdir(parents=True,exist_ok=True)
        damaged.write_text("broken",encoding="utf-8")
        questionnaire_store.collect_unused_assets(self.root)
        self.assertEqual(self.client.get(a["url"]).status_code,404)
        self.assertEqual(self.client.get(b["url"]).status_code,200)
        self.assertEqual(self.client.get("/api/questionnaire/projects/Orphan").status_code,400)
        self.assertEqual(self.client.post("/api/questionnaire/projects/Orphan/assets",
                                         data=png("red"),content_type="image/png").status_code,400)
        self.assertEqual(self.client.get(a["url"].replace("/orphan/","/Orphan/")).status_code,400)
        self.assertEqual(self.client.put("/api/questionnaire/projects/Orphan",
                                         json={"project":{"id":"Orphan","entries":[]},"revision":None}).status_code,400)

    def test_global_visual_store(self):
        a = self.client.post("/api/poster/assets?filename=test.png",data=png("red"),
                             content_type="image/png").json["asset"]
        duplicate = self.client.post("/api/poster/assets?filename=other.png",data=png("red"),
                                     content_type="application/octet-stream").json["asset"]
        self.assertEqual(a["assetId"],duplicate["assetId"])
        url = "/api/poster/assets/"+a["assetId"]
        with self.client.get(url) as restored:
            self.assertEqual(restored.data,png("red"))
        self.assertEqual(len(list((self.root/".local/poster-assets").iterdir())),1)
        self.assertEqual(self.client.post("/api/poster/assets",data=b"invalid",content_type="image/png").status_code,400)
        visual = {"visualId":"shared","asset":a,"crop":{"zoom":1}}
        other = {"visualId":"other","asset":a,"crop":{"zoom":1}}
        def save(v,expected):
            return self.client.put("/api/poster/visuals/"+v["visualId"],json={"visual":v,"revision":expected})
        first = save(visual,None)
        second = save(other,None)
        self.assertEqual(first.status_code,200)
        self.assertEqual(second.status_code,200)
        for mode in ("red","black","controversy","favorite","midseason-change","bgm-deviation"):
            state_url = f"/api/poster/state?mode={mode}"
            project = {"mode":mode,"items":[{"id":mode,"visualId":"shared"}]}
            self.assertEqual(self.client.put(state_url,json={"project":project,"revision":None}).status_code,200)
            self.assertEqual(self.client.get(state_url).json["project"],project)
            self.assertEqual(self.client.put(state_url,json={"project":project,"revision":None}).status_code,200)
            self.assertEqual(self.client.put(state_url,json={"project":{**project,"title":"stale edit"},"revision":None}).status_code,409)
        visual["crop"]["zoom"] = 2
        other["crop"]["zoom"] = 3
        self.assertEqual(save(visual,first.json["revision"]).status_code,200)
        self.assertEqual(save(other,second.json["revision"]).status_code,200)
        self.assertEqual(save(visual,first.json["revision"]).status_code,200)
        self.assertEqual(self.client.get("/api/poster/visuals").json["visuals"],[visual,other])
        visual["crop"]["zoom"] = 4
        self.assertEqual(save(visual,first.json["revision"]).status_code,409)
        self.assertEqual(self.client.get("/api/poster/visuals").json["visuals"][0]["crop"]["zoom"],2)
        self.assertEqual(save({"visualId":" v ","asset":a},None).status_code,400)
        missing = {"visualId":"missing","asset":{"assetId":"0"*64+".png"}}
        self.assertEqual(save(missing,None).status_code,400)
        self.assertEqual(self.client.put("/api/poster/visuals",json={"visuals":[]}).status_code,405)
        state_url = "/api/poster/state?mode=red"
        current = self.client.get(state_url).json["revision"]
        for item in ({"visualId":"shared","crop":{"zoom":1}},{"visualId":["shared"]}):
            self.assertEqual(self.client.put(state_url,json={"project":{"mode":"red","items":[item]},"revision":current}).status_code,400)
        unused = self.client.post("/api/poster/assets",data=png("blue"),content_type="image/png").json["asset"]
        poster_store.collect_unused_assets(self.root)
        self.assertEqual(self.client.get("/api/poster/assets/"+unused["assetId"]).status_code,404)
        self.assertEqual(self.client.get(url).status_code,200)

    def test_missing_and_malformed_state(self):
        url = "/api/poster/state?mode=red"
        self.assertIsNone(self.client.get(url).json["project"])
        path = self.root / ".local" / "poster-projects" / "red.json"
        path.parent.mkdir(parents=True)
        path.write_text("{",encoding="utf-8")
        self.assertNotEqual(self.client.get(url).status_code,200)
        self.assertNotEqual(self.client.put(url,json={"project":{"mode":"red","items":[]},"revision":None}).status_code,200)
        self.assertEqual(path.read_text(encoding="utf-8"),"{")
        library = self.root / ".local" / "poster-visuals.json"
        asset = self.client.post("/api/poster/assets",data=png("red"),content_type="image/png").json["asset"]
        data = {"visual":{"visualId":"v","asset":asset},"revision":None}
        self.assertEqual(self.client.put("/api/poster/visuals/v",json=data).status_code,200)
        library.unlink()
        poster_store.collect_unused_assets(self.root)
        self.assertEqual(self.client.get("/api/poster/assets/"+asset["assetId"]).status_code,200)
        library.write_text("null",encoding="utf-8")
        self.assertNotEqual(self.client.get("/api/poster/visuals").status_code,200)
        self.assertNotEqual(self.client.put("/api/poster/visuals/v",json=data).status_code,200)
        self.assertEqual(library.read_text(encoding="utf-8"),"null")

    def test_static_allowlist(self):
        (self.root/"web").mkdir()
        (self.root/"web/index.html").write_text("ok")
        (self.root/"secret.txt").write_text("secret")
        (self.root/"docs").mkdir()
        (self.root/"docs/form-import-findings.md").write_text("findings")
        self.assertEqual(self.client.get("/form-import-findings.md").status_code,404)
        self.assertEqual(self.client.get("/").data,b"ok")
        self.assertEqual(self.client.get("/secret.txt").status_code,404)
        self.assertEqual(self.client.get("/.local/poster-projects/demo.json").status_code,404)
        self.assertEqual(self.client.post("/api/poster/assets?filename=a.png",
                         data=b"123",content_type="image/png").status_code,400)

    def test_vendor_modules_are_served_as_javascript(self):
        for name in ("decimal/decimal.mjs","ag-psd/ag-psd.mjs"):
            file = self.root/"web/src/vendor"/name
            file.parent.mkdir(parents=True,exist_ok=True)
            file.write_text("export {}",encoding="utf-8")
            with self.client.get("/src/vendor/"+name) as res:
                self.assertEqual(res.status_code,200)
                self.assertEqual(res.mimetype,"text/javascript")
        (self.root/"web/src/vendor/cropper").mkdir(parents=True,exist_ok=True)
        (self.root/"web/src/vendor/cropper/cropper.css").write_text("body {}",encoding="utf-8")
        with self.client.get("/src/vendor/cropper/cropper.css") as res:
            self.assertEqual(res.status_code,200)
            self.assertEqual(res.mimetype,"text/css")
        self.assertEqual(self.client.get("/src/vendor/idb/index.js").status_code,404)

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
        resource = Mock(profile={})
        resource.get.return_value = (source,"text/html",url)
        def render(doc,source_url,selected,resources):
            index, card = selected[0]
            self.assertEqual(index,1)
            self.assertEqual(card.title,"Card")
            self.assertIs(card.table,doc.xpath("//table")[0])
            visual = self.root/"visual.png"
            visual.write_bytes(png("red"))
            yield {"index":1,"status":"ok","contentType":"application/octet-stream","visualUrl":"https://yuc.wiki/a.png",
                   "visual_path":visual,"png":png("blue")}
        with patch("yuc.importer.Resources",return_value=resource), \
             patch("yuc.importer.render_results",side_effect=render):
            events = list(import_events(self.root,"test-project",url,[{"entryId":"missing","title":"Absent"},
                                                       {"entryId":"a","title":"Card"}]))
        self.assertEqual([e["type"] for e in events],
            ["catalog","entry-start","entry-result","entry-start","entry-result","complete"])
        results = events[-1]["result"]["results"]
        self.assertEqual([r["status"] for r in results],["not-found","ok"])
        with self.client.get(results[1]["infoCard"]["url"]) as response:
            self.assertEqual(response.data,png("blue"))
        with self.client.get(results[1]["visual"]["url"]) as response:
            self.assertEqual(response.data,png("red"))
        self.assertFalse((self.root/"exports").exists())
        self.assertEqual(len(list((self.root/".local/questionnaire-assets/test-project").iterdir())),2)
        resource.get.assert_called_once_with(url,persistent=False)
        resource.close.assert_called_once()

    def test_catalog_matching_and_filenames(self):
        def card(title):
            return ('<div><img width="180" src="/visual.gif"></div><div><table width="500">'
                    '<tr><td><p class="title_cn_r">'+title+'</p></td></tr></table></div>')
        _,catalog = parse_source("<html><body>"+card("碧蓝之海<br>第3期")+card("碧蓝航线 第2期")
                                 +card("Clevatess 第2期")+" </body></html>","https://yuc.wiki/")
        self.assertEqual(match_title(catalog,"碧蓝之海第3期").title,"碧蓝之海 第3期")
        self.assertIsNone(match_title(catalog,"碧蓝之海 第2期"))
        self.assertIsNone(match_title(catalog,"碧蓝"))
        self.assertEqual(match_title(catalog,"Clevatess").title,"Clevatess 第2期")
    def test_static_files(self):
        for name,mime in (("src/questionnaire/editor.js","text/javascript"),("css/common.css","text/css")):
            file = self.root/("web/"+name)
            file.parent.mkdir(parents=True,exist_ok=True)
            file.write_bytes(b"data")
            with self.client.get("/"+name) as res:
                self.assertEqual(res.status_code,200)
                self.assertEqual(res.mimetype,mime)
        samples = self.root/"web/samples"
        samples.mkdir(parents=True)
        for name in ("sample","sample-black","sample-controversy","sample-favorite","sample-midseason-change","sample-bgm-deviation"):
            (samples/(name+".json")).write_text("{}",encoding="utf-8")
            with self.client.get("/samples/"+name+".json") as res:
                self.assertEqual(res.status_code,200)
        self.assertEqual(self.client.get("/exports/202607/old.png").status_code,404)
        with self.assertRaises(ValueError):
            poster_store.asset_path(self.root,"../a.png")
    def test_tmdb_routes(self):
        with patch("app.tmdb.search",return_value=[{"id":42,"name":"作品"}]) as search, \
             patch("app.tmdb.artwork",return_value={"series":{"id":42},"episodes":[]}) as artwork:
            self.assertEqual(self.client.post("/api/tmdb/search",json={"query":"作品","credential":"secret"}).json,
                             {"results":[{"id":42,"name":"作品"}]})
            self.assertEqual(self.client.post("/api/tmdb/assets",json={"seriesId":42,"credential":"secret"}).json["series"]["id"],42)
            search.assert_called_once_with("作品","secret")
            artwork.assert_called_once_with(42,"secret")
        from contextlib import nullcontext
        res = requests.Response()
        res.status_code = 200
        res.headers["Content-Type"] = "image/jpeg"
        res._content = b"123"
        res._content_consumed = True
        with patch("app.http_client.send",return_value=nullcontext(res)) as send:
            result = self.client.get("/api/tmdb/image?path=/abc.jpg&size=w780")
            self.assertEqual(result.data,b"123")
            self.assertEqual(result.mimetype,"image/jpeg")
            self.assertEqual(send.call_args.args[1],"https://image.tmdb.org/t/p/w780/abc.jpg")
            self.assertEqual(self.client.get("/api/tmdb/image?path=https://evil.example/x.jpg").status_code,400)
            send.assert_called_once()
    def test_tmdb_client(self):
        from contextlib import nullcontext
        data = {"results":[{"id":123,"name":"作品","original_name":"Work",
                            "first_air_date":"2026-07-04","origin_country":["JP"]}]}
        res = Mock()
        res.status_code = 200
        res.json.return_value = data
        with patch("tmdb_client.http_client.send",return_value=nullcontext(res)) as send:
            result = tmdb_client.search("作品","Bearer token")
            self.assertEqual(result[0]["year"],"2026")
            self.assertEqual(result[0]["originalName"],"Work")
            self.assertEqual(send.call_args.kwargs["headers"]["Authorization"],"Bearer token")
            tmdb_client.search("作品","0123456789abcdef0123456789abcdef")
            self.assertEqual(send.call_args.kwargs["params"]["api_key"],"0123456789abcdef0123456789abcdef")
            self.assertNotIn("Authorization",send.call_args.kwargs["headers"])
        routes = {
            "/tv/77":{"id":77,"name":"作品","seasons":[{"season_number":1,"episode_count":3},{"season_number":2,"episode_count":3}]},
            "/tv/77/images":{"backdrops":[{"file_path":"/bg.jpg"}],"posters":[{"file_path":"/poster.jpg"}]},
        }
        for season in (1,2):
            routes[f"/tv/77/season/{season}"]={"episodes":[
                {"episode_number":i,"air_date":f"2026-0{season}-0{i}","still_path":f"/s{season}e{i}.jpg"}
                for i in (1,2,3)]}
        with patch("tmdb_client.tmdb_json",side_effect=lambda path,*args,**kwargs:routes[path]):
            result = tmdb_client.artwork(77,"token",today="2026-09-04")
            self.assertEqual(result["backdrops"][0]["filePath"],"/bg.jpg")
            self.assertEqual([(e["seasonNumber"],e["episodeNumber"]) for e in result["episodes"]],
                             [(2,3),(2,2),(2,1),(1,3),(1,2)])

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

    def test_concurrent_import_is_rejected_without_blocking_and_lock_released(self):
        data = {"projectId":"test-project","sourceUrl":"https://yuc.wiki/202607/","entries":[{"entryId":"a","title":"A"}]}
        expected = [{"type":"catalog","total":1},{"type":"complete","result":{"results":[]}}]
        with patch("app.import_events",side_effect=lambda *args:iter(expected)):
            with self.client.post("/api/yuc/import-stream",json=data,buffered=False) as active:
                self.assertEqual(active.status_code,200)
                self.assertEqual(self.client.post("/api/yuc/import-stream",json=data).status_code,409)
            with self.client.post("/api/yuc/import-stream",json=data) as response:
                self.assertEqual([json.loads(line) for line in response.data.splitlines()],expected)
        with patch("app.import_events",side_effect=RuntimeError("failed")):
            with self.client.post("/api/yuc/import-stream",json=data) as response:
                self.assertEqual(json.loads(response.data),{"type":"error","message":"failed"})
        with patch("app.import_events",side_effect=lambda *args:iter(expected)):
            with self.client.post("/api/yuc/import-stream",json=data) as response:
                self.assertEqual([json.loads(line) for line in response.data.splitlines()],expected)

    def test_poster_postprocess_storage_and_asset_retention(self):
        initial = self.client.get("/api/poster/postprocess").json
        self.assertIsNone(initial["postprocess"])
        self.assertIsNone(initial["revision"])

        bg = self.client.post("/api/poster/assets?filename=bg.png",data=png("navy"),content_type="image/png").json["asset"]
        logo = self.client.post("/api/poster/assets?filename=logo.png",data=png("green"),content_type="image/png").json["asset"]
        dec = self.client.post("/api/poster/assets?filename=prop-bl.png",data=png("purple"),content_type="image/png").json["asset"]
        tr_dec = self.client.post("/api/poster/assets?filename=prop-tr.png",data=png("yellow"),content_type="image/png").json["asset"]
        unused = self.client.post("/api/poster/assets?filename=unused.png",data=png("orange"),content_type="image/png").json["asset"]

        payload = {
            "version": 1,
            "headerBackgroundColor": "#1d3557",
            "background": {"asset": bg, "fit": "cover", "scale": 1, "x": 0, "y": 0, "opacity": 1},
            "logo": {"asset": logo, "x": 0, "y": 0, "width": 344, "opacity": 1, "clipToBrand": True},
            "decoration": {"asset": dec, "enabled": True, "scale": 1, "x": 18, "y": 1600, "opacity": 1, "shadow": True},
            "decorationTopRight": {"asset": tr_dec, "enabled": True, "scale": 1, "x": 1110, "y": 8, "opacity": 1, "shadow": True},
            "footnotes": {
                "red": {"usePreset": False, "customText": "自定义红榜脚注"},
                "favorite": {"usePreset": True, "customText": ""},
            },
        }
        saved = self.client.put("/api/poster/postprocess",json={"postprocess":payload,"revision":None})
        self.assertEqual(saved.status_code,200)
        self.assertEqual(self.client.get("/api/poster/postprocess").json["postprocess"],payload)

        # Retry with previous revision after lost response succeeds; conflicting edit returns 409.
        self.assertEqual(self.client.put("/api/poster/postprocess",json={"postprocess":payload,"revision":None}).status_code,200)
        stale = {**payload, "headerBackgroundColor": "#000000"}
        self.assertEqual(self.client.put("/api/poster/postprocess",json={"postprocess":stale,"revision":None}).status_code,409)

        # Validation rejects invalid colors, unknown modes, or missing newly referenced assets.
        bad_color = {**payload, "headerBackgroundColor": "red"}
        self.assertEqual(self.client.put("/api/poster/postprocess",json={"postprocess":bad_color,"revision":saved.json["revision"]}).status_code,400)
        bad_mode = {**payload, "footnotes": {"unknown": {"usePreset": True, "customText": ""}}}
        self.assertEqual(self.client.put("/api/poster/postprocess",json={"postprocess":bad_mode,"revision":saved.json["revision"]}).status_code,400)
        missing_asset = {**payload, "decoration": {"asset": {"assetId": "f"*64+".png"}, "enabled": True}}
        self.assertEqual(self.client.put("/api/poster/postprocess",json={"postprocess":missing_asset,"revision":saved.json["revision"]}).status_code,400)
        missing_tr_asset = {**payload, "decorationTopRight": {"asset": {"assetId": "e"*64+".png"}, "enabled": True}}
        self.assertEqual(self.client.put("/api/poster/postprocess",json={"postprocess":missing_tr_asset,"revision":saved.json["revision"]}).status_code,400)

        # Missing visual index must not cause existing ranking images to be destroyed.
        poster_store.collect_unused_assets(self.root)
        self.assertEqual(self.client.get("/api/poster/assets/"+unused["assetId"]).status_code,200)
        (self.root/".local"/"poster-visuals.json").write_text("[]",encoding="utf-8")
        # With a valid index, all four postprocess slots protect their images while unused assets are collected.
        poster_store.collect_unused_assets(self.root)
        self.assertEqual(self.client.get("/api/poster/assets/"+bg["assetId"]).status_code,200)
        self.assertEqual(self.client.get("/api/poster/assets/"+logo["assetId"]).status_code,200)
        self.assertEqual(self.client.get("/api/poster/assets/"+dec["assetId"]).status_code,200)
        self.assertEqual(self.client.get("/api/poster/assets/"+tr_dec["assetId"]).status_code,200)
        self.assertEqual(self.client.get("/api/poster/assets/"+unused["assetId"]).status_code,404)

    def test_stream_contract(self):
        request = {"projectId":"test-project","sourceUrl":"https://yuc.wiki/202607/","entries":[{"entryId":"a","title":"A"}]}
        expected = [{"type":"catalog","total":1},{"type":"complete","result":{"results":[]}}]
        with patch("app.import_events",return_value=iter(expected)):
            response = self.client.post("/api/yuc/import-stream",json=request)
            self.assertEqual([json.loads(line) for line in response.data.splitlines()],expected)

if __name__=="__main__":
    unittest.main()
