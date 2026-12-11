"""Render real cards through the in-process YUC implementation using local fixtures."""
import base64
import collections
import contextlib
import io
import pathlib
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from PIL import Image
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]/"scripts"))
from yuc_renderer import Resources,parse_source,render_results

GIF = base64.b64decode("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")
CSS = (b"table{border-collapse:collapse} td{vertical-align:middle}"
       b".title_cn_r{font-size:24px;color:white;background:#12ab56}"
       b".special .title_cn_r{background:#ab1256}.staff_r,.cast_r{font-size:16px;line-height:18px;vertical-align:top}"
       b".link_a_r{width:100px}")

def card(title,visual="/visual.gif",platform=""):
    return (f'<div style="float:left"><img width="180px" data-src="{visual}"></div>'
            '<div><table width="500px"><tr><td colspan="2" rowspan="2">'
            f'<p class="title_cn_r">{title}</p></td><td>type</td></tr><tr><td>tag</td></tr>'
            '<tr><td class="staff_r" rowspan="2">STAFF<br>A<br>B</td><td class="cast_r" rowspan="2">'
            f'CAST<br>C<br>D</td><td class="link_a_r">PV</td></tr><tr><td class="link_b_r">{platform}</td></tr></table></div>')

@contextlib.contextmanager
def fixture(fail_css=False):
    counts = collections.Counter()
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*args):
            pass
        def do_GET(self):
            counts[self.path] += 1
            if self.path == "/style.css":
                status,mime,body = (503,"text/plain",b"unavailable") if fail_css else (200,"text/css",CSS)
            elif self.path == "/redirect":
                self.send_response(302)
                self.send_header("Location","/visual.gif")
                self.end_headers()
                return
            else:
                status,mime,body = 200,"image/gif",GIF
            self.send_response(status)
            self.send_header("Content-Type",mime)
            self.send_header("Content-Length",str(len(body)))
            self.end_headers()
            self.wfile.write(body)
    server = ThreadingHTTPServer(("127.0.0.1",0),Handler)
    thread = threading.Thread(target=server.serve_forever,daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}/",counts
    finally:
        server.shutdown()
        server.server_close()
        thread.join()

class IntegrationTests(unittest.TestCase):
    def test_real_cards_preserve_style_and_only_fetch_selected_resources(self):
        with fixture() as (url,counts),tempfile.TemporaryDirectory() as temp:
            source = ('<html><head><link rel="stylesheet" href="/style.css">'
                      '<link rel="stylesheet" href="/print.css" media="print"></head><body><article>'
                      '<div>'+card("动画甲")+card("未选择","/unselected.gif")+'</div>'
                      '<div class="special">'+card("动画乙",platform="Platform")+'</div></article></body></html>')
            doc,cards = parse_source(source,url)
            with contextlib.closing(Resources(pathlib.Path(temp)/"resources",source_url=url)) as resources:
                results = list(render_results(doc,url,[(0,cards[0]),(1,cards[2])],resources))
                for result,color in zip(results,[(18,171,86),(171,18,86)]):
                    self.assertEqual(result["status"],"ok",result)
                    self.assertEqual(result["visual_path"].read_bytes(),GIF)
                    image = Image.open(io.BytesIO(result["png"])).convert("RGB")
                    self.assertLessEqual(abs(image.width-2267),1)
                    colors = image.crop((600,0,image.width,image.height)).getcolors(image.width*image.height)
                    self.assertGreater(sum(n for n,p in colors if max(abs(a-b) for a,b in zip(p,color))<=1),100)
            self.assertEqual(counts["/visual.gif"],1)
            self.assertEqual(counts["/style.css"],1)
            self.assertEqual(counts["/print.css"],0)
            self.assertEqual(counts["/unselected.gif"],0)

    def test_first_group_returned_before_later_group_and_redirect(self):
        with fixture() as (url,counts),tempfile.TemporaryDirectory() as temp:
            source = "<html><body><article>"+"".join(card(str(i),"/redirect" if i==6 else "/visual.gif") for i in range(7))+"</article></body></html>"
            doc,cards = parse_source(source,url)
            with contextlib.closing(Resources(pathlib.Path(temp)/"resources",source_url=url)) as resources:
                with contextlib.closing(render_results(doc,url,list(enumerate(cards)),resources)) as results:
                    self.assertEqual(next(results)["status"],"ok")
                    self.assertEqual(counts["/redirect"],0)
                    remaining = list(results)
                    self.assertEqual(len(remaining),6)
                    self.assertTrue(all(item["status"]=="ok" for item in remaining),remaining[-1])
                    self.assertEqual(remaining[-1]["visualUrl"],url+"visual.gif")

    def test_failed_stylesheet_does_not_export_unstyled_card(self):
        with fixture(fail_css=True) as (url,counts),tempfile.TemporaryDirectory() as temp:
            doc,cards = parse_source('<html><head><link rel="stylesheet" href="/style.css"></head><body>'+card("Card")+'</body></html>',url)
            with contextlib.closing(Resources(pathlib.Path(temp)/"resources",source_url=url)) as resources:
                result = list(render_results(doc,url,list(enumerate(cards)),resources))[0]
                self.assertEqual(result["status"],"error")
                self.assertIn("必需样式表加载失败",result["message"])
            self.assertEqual(counts["/style.css"],2)
            self.assertEqual(counts["/visual.gif"],0)

if __name__=="__main__":
    unittest.main()
