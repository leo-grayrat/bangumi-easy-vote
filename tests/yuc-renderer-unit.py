"""Focused tests for optional CSS and platform row transformations."""
import pathlib
import sys
import unittest
import tempfile
from unittest.mock import Mock, patch
from lxml import html

sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]/"scripts"))
from yuc_dependencies import select_stylesheets, font_urls, stylesheet_urls
import yuc_renderer as renderer
import http_client

class RendererTests(unittest.TestCase):
    def test_optional_css(self):
        icon="https://yuc.wiki/lib/font-awesome/css/font-awesome.min.css"
        fancy="https://yuc.wiki/lib/fancybox/source/jquery.fancybox.min.css"
        main="https://yuc.wiki/css/main.css"
        def build(extra="",card="<p class='title_cn_r'>Card</p>"):
            doc=html.document_fromstring("<html><head>"+ "".join(
                "<link rel='stylesheet' href='"+x+"'>" for x in (icon,fancy,main))
                +extra+"</head><body><div>"+card+"</div></body></html>")
            return doc,[doc.xpath("//body/div")[0]]
        doc,pairs=build()
        self.assertEqual(select_stylesheets(doc,pairs),{icon,fancy})
        self.assertEqual(doc.xpath("//link/@href"),[main])
        for extra,card in [
            ("<link rel='stylesheet' href='https://yuc.wiki/new.css'>","<p>Card</p>"),
            ("<style>.x{font-family: FontAwesome}</style>","<p>Card</p>"),
            ("","<p class='fa fa-clock'>Card</p>"),
            ("","<a data-fancybox='group'>Card</a>"),
            ("","<svg></svg>"),
        ]:
            doc,pairs=build(extra,card)
            self.assertEqual(select_stylesheets(doc,pairs),set())
            self.assertIn(icon,doc.xpath("//link/@href"))
    def test_body_styles(self):
        doc,cards=renderer.parse_source("<html><head><style>p{color:red}</style></head>"
            "<body><article><style>p{color:blue}</style><div><img width='180' src='/a.png'></div>"
            "<div><table width='500'><tr><td><p class='title_cn_r'>Card</p></td></tr></table></div>"
            "<style>p{color:green}</style></article></body></html>","https://yuc.wiki/")
        card=cards[0]
        pair,*_=renderer.make_pair(card,0)
        actual=renderer.batch_document(doc,card,[pair])
        self.assertEqual([n.text for n in actual.xpath("//style")],
                         ["p{color:red}","p{color:blue}","p{color:green}"])
    def test_fonts(self):
        self.assertEqual(font_urls([(b'@font-face{font-family:Test;src:url(a.woff2)}',
                                     "https://yuc.wiki/css/main.css","utf-8")]),
                         ["https://yuc.wiki/css/a.woff2"])
    def test_screen_styles(self):
        doc=html.document_fromstring("<html><head>"
            "<link rel='stylesheet' href='/print.css' media='print'>"
            "<link rel='stylesheet' href='/screen.css' media='screen, print'>"
            "<link rel='stylesheet' href='/all.css'>"
            "<link rel='stylesheet' href='/not-css' type='text/plain'>"
            "</head><body></body></html>")
        self.assertEqual(stylesheet_urls(doc),["/screen.css","/all.css"])
    def test_empty_stylesheet(self):
        doc,_=renderer.parse_source("<html><head><link rel='stylesheet' href=''>"
            "<link rel='stylesheet' href='  '><link rel='stylesheet' href='/main.css'>"
            "</head><body></body></html>","https://yuc.wiki/202607/")
        self.assertEqual(stylesheet_urls(doc),["https://yuc.wiki/main.css"])
    def test_print_font_not_prefetched(self):
        sheet=b"@media print{@font-face{font-family:Print;src:url(print.woff2)}} @media screen{@font-face{font-family:Screen;src:url(screen.woff2)}} @font-face{font-family:All;src:url(all.woff2)}"
        self.assertEqual(font_urls([(sheet,"https://yuc.wiki/css/main.css","utf-8")]),
                         ["https://yuc.wiki/css/screen.woff2","https://yuc.wiki/css/all.woff2"])
    def test_matched_table_in_copy(self):
        doc,cards=renderer.parse_source("<html><body><article>"
            "<div><img width='180' src='/a.png'></div><div>"
            "<table><tr><td>auxiliary</td></tr></table>"
            "<table width='500'><tr><td><p class='title_cn_r'>Card</p></td></tr></table>"
            "</div></article></body></html>","https://yuc.wiki/")
        pair,_,vw,tw=renderer.make_pair(cards[0],7)
        self.assertEqual((vw,tw),(180,500))
        self.assertEqual(pair.xpath(".//table[@data-yuc-table='7']")[0].get("width"),"500")
        self.assertIsNone(pair.xpath(".//table")[0].get("data-yuc-table"))
    def test_parent_chunks(self):
        card="<div><img width='180' src='/a.png'></div><div><table width='500'><tr><td><p class='title_cn_r'>{}</p></td></tr></table></div>"
        doc,cards=renderer.parse_source("<html><body><article><div class='regular'>"+card.format("A")+card.format("B")
            +"</div><div class='special'>"+card.format("C")+"</div></article></body></html>","https://yuc.wiki/")
        jobs=[{"index":i,"card":cards[j]} for i,j in enumerate((0,1,2,0))]
        chunks=renderer.make_chunks(jobs)
        self.assertEqual([[j["index"] for j in c] for c in chunks],[[0,1],[2],[3]])
        pair,*_=renderer.make_pair(chunks[1][0]["card"],2)
        self.assertTrue(renderer.batch_document(doc,chunks[1][0]["card"],[pair]).xpath("//div[@class='special']//p"))
    def test_resource_retry_policy(self):
        def response(status):
            result = Mock(spec=renderer.requests.Response)
            result.status_code = status
            return result

        for first in (response(429), response(503), renderer.requests.ConnectionError("reset"),
                      renderer.requests.Timeout("timeout")):
            with self.subTest(first=first):
                success = response(200)
                adapter = Mock()
                adapter.send.side_effect = [first, success]
                self.assertIs(http_client.send_resource_request(adapter, "request", stream=True), success)
                self.assertEqual(adapter.send.call_count, 2)
                if not isinstance(first, BaseException):
                    first.close.assert_called_once_with()
                success.close.assert_not_called()
                self.assertTrue(all(call.kwargs["stream"] for call in adapter.send.call_args_list))

        first, last = response(500), response(503)
        adapter = Mock()
        adapter.send.side_effect = [first, last]
        with self.assertRaises(http_client.RetryableStatus):
            http_client.send_resource_request(adapter, "request")
        first.close.assert_called_once_with()
        last.close.assert_called_once_with()
        self.assertEqual(adapter.send.call_count, 2)

        adapter = Mock()
        adapter.send.return_value = response(404)
        self.assertIs(http_client.send_resource_request(adapter, "request"), adapter.send.return_value)
        adapter.send.assert_called_once()

        error = renderer.requests.Timeout("final timeout")
        adapter = Mock()
        adapter.send.side_effect = [renderer.requests.ConnectionError("reset"), error]
        with self.assertRaises(renderer.requests.Timeout) as caught:
            http_client.send_resource_request(adapter, "request")
        self.assertIs(caught.exception, error)
        self.assertEqual(adapter.send.call_count, 2)

    def test_public_assets_reused_across_imports(self):
        from contextlib import nullcontext
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            stylesheet = "https://example.com/main.css"
            visual = "https://example.com/visual.png"
            for index in range(2):
                resources = renderer.Resources(root / str(index),root / "cache")
                resources.mark_public([stylesheet,visual])
                resources.visual_urls.add(visual)
                def response(url):
                    res = renderer.requests.Response()
                    res.status_code = 200
                    res.url = url
                    res.request = renderer.requests.Request("GET",url).prepare()
                    res.headers["Content-Type"] = "text/css" if url == stylesheet else "image/png"
                    res.headers["Cache-Control"] = "max-age=3600"
                    res._content = b"resource"
                    res._content_consumed = True
                    return nullcontext(res)
                try:
                    with patch.object(resources,"check_target"), patch.object(resources,"response",side_effect=response) as fetch:
                        self.assertEqual(resources.get(stylesheet)[0].read_bytes(),b"resource")
                        self.assertEqual(resources.get(visual)[0].read_bytes(),b"resource")
                        self.assertEqual(fetch.call_count,2 if index == 0 else 1)
                        if index:
                            fetch.assert_called_once_with(visual)
                finally:
                    resources.close()

    def test_cleanup_failure_settles_download(self):
        with tempfile.TemporaryDirectory() as tmp:
            resources=renderer.Resources(pathlib.Path(tmp)/"resources")
            url="https://example.com/main.css"
            try:
                with patch.object(resources,"check_target",side_effect=ValueError("original failure")), \
                     patch.object(pathlib.Path,"unlink",side_effect=PermissionError("locked")):
                    with self.assertRaisesRegex(ValueError,"original failure"):
                        resources.get(url)
                    self.assertTrue(resources.inflight[url].done())
                    with self.assertRaisesRegex(ValueError,"original failure"):
                        resources.get(url)
            finally:
                resources.close()
    def test_platform_row(self):
        for content in ("<!-- empty -->","Platform"):
            table=html.fromstring("<table><tr><td>title</td></tr><tr><td>type</td></tr>"
                "<tr><td class='staff_r' rowspan='2'>staff</td><td class='cast_r' rowspan='2'>cast</td><td>PV</td></tr>"
                "<tr><td class='link_b_r'>"+content+"</td></tr></table>")
            empty=content.startswith("<!--")
            self.assertEqual(renderer.merge_empty_platform_row(table),empty)
            self.assertEqual(len(table.xpath("./tr")),3 if empty else 4)
            self.assertEqual(len(table.xpath(".//td[@rowspan='2']")),0 if empty else 2)
            if not empty:
                self.assertEqual(table.xpath(".//td[@class='link_b_r']")[0].text_content(),"Platform")

if __name__=="__main__":
    unittest.main()
