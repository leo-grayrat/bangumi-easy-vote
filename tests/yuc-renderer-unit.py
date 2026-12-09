"""Focused tests for optional CSS and platform row transformations."""
import importlib.util
import pathlib
import sys
import unittest
from lxml import html

sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]/"scripts"))
from yuc_dependencies import unused_optional_stylesheets
spec=importlib.util.spec_from_file_location("renderer",pathlib.Path(__file__).resolve().parents[1]/"scripts/yuc-renderer.py")
renderer=importlib.util.module_from_spec(spec)
spec.loader.exec_module(renderer)

class RendererTests(unittest.TestCase):
    def test_optional_css(self):
        url="https://yuc.wiki/lib/font-awesome/css/font-awesome.min.css"
        sheet=b"@font-face{font-family:Icon;src:url(icon.woff2)}.fa:before{font-family:Icon;content:'A'}"
        doc=html.fromstring("<html><body><p class='title_cn_r'>Card</p></body></html>")
        main="https://yuc.wiki/css/main.css"
        self.assertEqual(unused_optional_stylesheets({url:sheet,main:b".not-here{font-family:Icon}"},[doc]),{url})
        self.assertEqual(unused_optional_stylesheets({url:sheet,main:b".title_cn_r{font-family:Icon}"},[doc]),set())
        self.assertEqual(unused_optional_stylesheets({url:sheet,main:b"@import 'other.css';"},[doc]),set())
        doc2=html.fromstring("<html><body><p class='fa'>Card</p></body></html>")
        self.assertEqual(unused_optional_stylesheets({url:sheet},[doc,doc2]),set())
        self.assertEqual(unused_optional_stylesheets({url:b"@page{margin:0}"},[doc]),set())
        self.assertEqual(unused_optional_stylesheets({url:b"p{color:red}"},[doc]),set())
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
