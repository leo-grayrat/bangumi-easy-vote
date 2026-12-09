"""Focused tests for optional CSS and platform row transformations."""
import importlib.util
import pathlib
import sys
import unittest
from lxml import html

sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]/"scripts"))
from yuc_dependencies import select_stylesheets, font_urls
spec=importlib.util.spec_from_file_location("renderer",pathlib.Path(__file__).resolve().parents[1]/"scripts/yuc-renderer.py")
renderer=importlib.util.module_from_spec(spec)
spec.loader.exec_module(renderer)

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
        card=cards["card"][0]
        pair,*_=renderer.make_pair(card,0)
        actual=renderer.batch_document(doc,card,[pair])
        self.assertEqual([n.text for n in actual.xpath("//style")],
                         ["p{color:red}","p{color:blue}","p{color:green}"])
    def test_fonts(self):
        self.assertEqual(font_urls([(b'@font-face{font-family:Test;src:url(a.woff2)}',
                                     "https://yuc.wiki/css/main.css","utf-8")]),
                         ["https://yuc.wiki/css/a.woff2"])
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
