"""Render selected YUC cards with the source HTML/CSS, without a browser.

Protocol: one JSON request on stdin; one atomically published JSON result per entry in the output directory.
Only the two outer layout compatibility changes are applied to source cards.
"""
import concurrent.futures
import copy
import json
import pathlib
import re
import sys
import hashlib
import shutil
import threading
import time
import sqlite3
from requests.structures import CaseInsensitiveDict
from yuc_public_cache import PublicCache
from yuc_dependencies import stylesheet_urls, font_urls, unused_optional_stylesheets
import unicodedata
from urllib.parse import urljoin, urlsplit

import fitz
import requests
from lxml import etree, html
from weasyprint import CSS, HTML
from weasyprint.urls import URLFetcher, URLFetcherResponse
from weasyprint.text.fonts import FontConfiguration

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140 Safari/537.36"
SCALE = 10 / 3
FIRST_CHUNK_SIZE = 6
CHUNK_SIZE = 24
MAX_RESOURCE_BYTES = 16 * 1024 * 1024
MAX_CACHE_BYTES = 256 * 1024 * 1024

def normalize_title(value):
    return re.sub(r"[\s《》「」『』]", "", unicodedata.normalize("NFKC", value).lower())

def absolute(base, href):
    return urljoin(base, href.replace("\\", "/"))

def pixel_width(value):
    match = re.fullmatch(r"\s*(\d+(?:\.\d+)?)(?:px)?\s*", value or "")
    if not match or not 0 < float(match.group(1)) <= 2000:
        raise ValueError(f"不支持的原站宽度：{value}")
    return float(match.group(1))

class Resources(URLFetcher):
    """Bounded, deduplicated per-import cache and reusable HTTP connections."""
    def __init__(self, directory, public_directory=None):
        super().__init__(allowed_protocols=("data",))
        self.directory = directory
        directory.mkdir()
        self.inflight = {}
        self.lock = threading.Lock()
        self.total_bytes = 0
        self.public_urls = set()
        self.local = threading.local()
        self.sessions = []
        self.profile = {"requests": [], "phases": {}}
        try:
            self.public = PublicCache(public_directory)
        except (OSError, sqlite3.Error):
            self.public = PublicCache(None)

    def mark_public(self, urls):
        with self.lock:
            self.public_urls.update(urls)

    def session(self):
        if not hasattr(self.local, "session"):
            session = requests.Session()
            session.headers["User-Agent"] = UA
            self.local.session = session
            with self.lock:
                self.sessions.append(session)
        return self.local.session

    def close(self):
        for session in self.sessions:
            session.close()

    def timing(self, name, started):
        with self.lock:
            phases = self.profile["phases"]
            phases[name] = round(phases.get(name, 0) + time.monotonic() - started, 6)

    def get(self, url):
        with self.lock:
            future = self.inflight.get(url)
            if future is None:
                future = concurrent.futures.Future()
                self.inflight[url] = future
                owner = True
            else:
                owner = False
        if not owner:
            return future.result()
        started = time.monotonic()
        filename = self.directory / hashlib.sha256(url.encode("utf-8")).hexdigest()
        reserved = 0
        origin = "network"
        mime = ""
        def save_blocks(blocks):
            nonlocal reserved
            with filename.open("wb") as stream:
                for block in blocks:
                    if not block:
                        continue
                    with self.lock:
                        if reserved + len(block) > MAX_RESOURCE_BYTES:
                            raise ValueError("单个资源超过 16 MiB")
                        if self.total_bytes + len(block) > MAX_CACHE_BYTES:
                            raise ValueError("导入资源超过 256 MiB")
                        self.total_bytes += len(block)
                        reserved += len(block)
                    stream.write(block)
            if not reserved:
                raise ValueError("资源内容为空")
        try:
            if urlsplit(url).scheme not in ("http", "https"):
                raise ValueError(f"不支持的资源地址：{url}")
            public = url in self.public_urls
            cached = None
            if public:
                try:
                    cached = self.public.get(url)
                except (OSError, sqlite3.Error):
                    pass
            if cached and cached[4] > time.time():
                body, mime, final, _, _ = cached
                save_blocks((body,))
                origin = "fresh-cache"
            else:
                session = self.session()
                session.cookies.clear()
                headers = {}
                if cached:
                    previous = CaseInsensitiveDict(cached[3])
                    if previous.get("ETag"):
                        headers["If-None-Match"] = previous["ETag"]
                    if previous.get("Last-Modified"):
                        headers["If-Modified-Since"] = previous["Last-Modified"]
                # Keep the original proxy/environment behavior and no Referer.
                with session.get(url, headers=headers, timeout=(10,25), stream=True) as response:
                    if response.status_code == 304 and cached:
                        body, mime, final, old_headers, _ = cached
                        merged = CaseInsensitiveDict(old_headers)
                        merged.update(response.headers)
                        save_blocks((body,))
                        origin = "revalidated-cache"
                        store_headers = merged
                    else:
                        response.raise_for_status()
                        mime = response.headers.get("Content-Type","").split(";")[0]
                        final = response.url
                        save_blocks(response.iter_content(chunk_size=65536))
                        store_headers = response.headers
                    if public:
                        try:
                            if (response.request.headers.get("Authorization")
                                or response.request.headers.get("Cookie")
                                or any(h.headers.get("Set-Cookie") for h in response.history)):
                                self.public.delete(url)
                            else:
                                self.public.put(url, filename.read_bytes(), mime, final, store_headers)
                        except (OSError, sqlite3.Error):
                            pass
            result = (filename, mime, final)
            future.set_result(result)
            return result
        except Exception as error:
            filename.unlink(missing_ok=True)
            with self.lock:
                self.total_bytes -= reserved
            origin = "error"
            future.set_exception(error)
            raise
        finally:
            with self.lock:
                self.profile["requests"].append({"url":url, "origin":origin, "bytes":reserved,
                                                  "mime":mime, "seconds":round(time.monotonic()-started,6)})

    def fetch(self, url, headers=None):
        if url.startswith("data:"):
            if len(url) > MAX_RESOURCE_BYTES:
                raise ValueError("内联资源过大")
            return super().fetch(url, headers)
        filename, mime, final = self.get(url)
        return URLFetcherResponse(final, filename.open("rb"), {"Content-Type": mime})

def parse_source(source, url):
    doc = html.document_fromstring(source)
    for node in doc.xpath("//script|//noscript|//iframe|//base"):
        node.drop_tree()
    for node in doc.xpath("//link[@href]"):
        if "stylesheet" not in (node.get("rel") or "").lower().split():
            node.drop_tree()
        else:
            node.set("href", absolute(url, node.get("href")))
    for node in doc.xpath("//img"):
        src = node.get("data-src") or node.get("src")
        if src:
            node.set("src", absolute(url, src))
        for attr in ("loading", "srcset"):
            node.attrib.pop(attr, None)
    cards = {}
    for title in doc.xpath('//p[contains(@class,"title_cn_r")]'):
        if not re.search(r"(?:^|\s)title_cn_r\d*(?:\s|$)", title.get("class", "")):
            continue
        tables = title.xpath("ancestor::table[1]")
        if not tables:
            continue
        table = tables[0]
        wrapper = table.getparent()
        if "table-container" in (wrapper.get("class") or "").split():
            wrapper = wrapper.getparent()
        visual = wrapper.getprevious()
        while visual is not None and not isinstance(visual.tag, str):
            visual = visual.getprevious()
        if visual is None or not visual.xpath(".//img[@src]"):
            continue
        cards.setdefault(normalize_title(title.text_content()), []).append((table, wrapper, visual))
    return doc, cards

def merge_empty_platform_row(table):
    rows = table.xpath("./tr|./tbody/tr")
    if len(rows) != 4:
        return False
    cells = rows[-1].xpath("./td|./th")
    spans = rows[-2].xpath('./td[@rowspan="2"]')
    if (len(cells) != 1 or cells[0].get("class") != "link_b_r"
            or cells[0].text_content().strip()
            or any(isinstance(e.tag, str) for e in cells[0])
            or len(spans) != 2
            or not all((e.get("class") or "").startswith(("staff_r", "cast_r")) for e in spans)):
        return False
    for cell in spans:
        cell.attrib.pop("rowspan", None)
    rows[-1].getparent().remove(rows[-1])
    return True

def make_pair(card, key):
    _, wrapper, visual = card
    wrapper = copy.deepcopy(wrapper)
    visual = copy.deepcopy(visual)
    table = wrapper.xpath(".//table")[0]
    img = visual.xpath(".//img[@src]")[0]
    vw, tw = pixel_width(img.get("width")), pixel_width(table.get("width"))
    merge_empty_platform_row(table)
    table.set("data-yuc-table", str(key))
    visual.set("data-yuc-visual", str(key))
    group = etree.Element("div", style=f"display:table;table-layout:fixed;border-collapse:separate;"
                          f"border-spacing:0;width:{vw+tw}px;clear:both;margin:0 0 32px 0;"
                          "padding:0;break-inside:avoid")
    for child, width in ((visual, vw), (wrapper, tw)):
        child.tail = None
        child.set("style", (child.get("style") or "") +
                  f";float:none;display:table-cell;vertical-align:top;width:{width}px;"
                  f"min-width:{width}px;max-width:{width}px;margin:0;padding:0")
        group.append(child)
    return group, img.get("src"), vw, tw

def batch_document(doc, first_card, pairs):
    # Retain the source ancestor chain, so inherited styles and selectors still work.
    original_parent = first_card[2].getparent()
    indexes = []
    cur = original_parent
    while cur is not doc:
        parent = cur.getparent()
        indexes.append(parent.index(cur))
        cur = parent
    result = copy.deepcopy(doc)
    parent = result
    for index in reversed(indexes):
        parent = parent[index]
    for child in list(parent):
        parent.remove(child)
    parent.text = None
    for pair in pairs:
        parent.append(pair)
    cur = parent
    while cur.tag != "body":
        p = cur.getparent()
        for child in list(p):
            if child is not cur:
                p.remove(child)
        p.text = None
        cur.tail = None
        cur = p
    return result

def box_rect(box):
    x, y = box.border_box_x(), box.border_box_y()
    return x, y, x + box.border_width(), y + box.border_height()

def element_attr(box, name):
    element = getattr(box, "element", None)
    return element.get(name) if element is not None else None

def render_chunk(doc, chunk, url, resources, font_config, output):
    started = time.monotonic()
    markup = html.tostring(batch_document(doc, chunk[0]["card"], [j["pair"] for j in chunk]),
                           encoding="unicode", doctype="<!DOCTYPE html>")
    page_css = CSS(string="@page { size: 1280px 16000px; margin: 0; }", font_config=font_config)
    resources.timing("build_document", started)
    started = time.monotonic()
    rendered = HTML(string=markup, base_url=url, url_fetcher=resources,
                    media_type="screen").render(stylesheets=[page_css],
                    font_config=font_config, presentational_hints=True)
    resources.timing("layout", started)
    started = time.monotonic()
    pdf_bytes = rendered.write_pdf()
    resources.timing("pdf", started)
    with fitz.open(stream=pdf_bytes, filetype="pdf") as pdf:
        # Interpret each PDF page only once. All card clips reuse its display list.
        display_lists = [page.get_displaylist(annots=False) for page in pdf]
        page_boxes = [list(p._page_box.descendants()) for p in rendered.pages]
        for job in chunk:
            key = str(job["index"])
            try:
                candidates = []
                for pn, boxes in enumerate(page_boxes):
                    tables = [b for b in boxes if type(b).__name__ == "TableBox" and element_attr(b, "data-yuc-table") == key]
                    visuals = [b for b in boxes if type(b).__name__ in ("BlockBox", "TableCellBox") and element_attr(b, "data-yuc-visual") == key]
                    images = [b for v in visuals for b in v.descendants() if type(b).__name__.endswith("ReplacedBox") and b.border_width() > 0 and b.border_height() > 0]
                    if tables and images:
                        candidates.append((pn, tables[0], images[0]))
                if len(candidates) != 1:
                    raise ValueError("资料卡未完整排版在同一页")
                pn, table, image = candidates[0]
                tx, ty, tr, tb = box_rect(table)
                vx, vy, vr, vb = box_rect(image)
                if abs(tx - vr) > 1 or abs(ty - vy) > 2 or abs(vr-vx-job["vw"]) > 1 or abs(tr-tx-job["tw"]) > 1:
                    raise ValueError("视觉图与表格未正确并排")
                # Use actual painted text boxes as well as the card's two rectangles.
                rects = [(tx, ty, tr, tb), (vx, vy, vr, vb)]
                rects += [box_rect(b) for b in table.descendants()
                          if type(b).__name__ in ("TextBox", "LineBox", "TableCellBox")
                          and b.border_width() > 0 and b.border_height() > 0]
                # Reject abnormal geometry instead of clipping useful text or a neighbouring card.
                if any(x < vx-2 or right > tr+2 or y < min(ty,vy)-5 or bottom > max(tb,vb)+1000
                       for x,y,right,bottom in rects):
                    raise ValueError("资料卡内容超出预期布局")
                clip = fitz.Rect(min(r[0] for r in rects)*.75, min(r[1] for r in rects)*.75,
                                 max(r[2] for r in rects)*.75, max(r[3] for r in rects)*.75)
                if clip.is_empty or clip.height > 1500 or not pdf[pn].rect.contains(clip):
                    raise ValueError("资料卡裁切区域无效")
                started = time.monotonic()
                pix = display_lists[pn].get_pixmap(matrix=fitz.Matrix(SCALE/.75, SCALE/.75), clip=clip, alpha=False)
                pix.save(output / f"{key}.png")
                resources.timing("png", started)
                filename, mime, _ = resources.get(job["visual_url"])
                shutil.copyfile(filename, output / f"{key}.visual")
                yield {"index": job["index"], "status": "ok", "contentType": mime, "width": pix.width, "height": pix.height}
            except Exception as error:
                yield {"index": job["index"], "status": "error", "message": str(error)}

def publish(output, result):
    # The result becomes visible only after both image files have been closed.
    filename = output / f'{result["index"]}.json'
    temporary = filename.with_suffix(".tmp")
    temporary.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    temporary.replace(filename)

def run(request):
    url = request["sourceUrl"]
    output = pathlib.Path(request["outputDirectory"])
    started = time.monotonic()
    doc, cards = parse_source(request["sourceHtml"], url)
    resources = Resources(output / "resources", request.get("publicCacheDirectory"))
    resources.timing("parse_source", started)
    started = time.monotonic()
    jobs = []
    for item in request["jobs"]:
        index = item["index"]
        try:
            matching = cards.get(normalize_title(item["title"]), [])
            if len(matching) != 1:
                raise ValueError("无法唯一定位原站资料卡")
            card = matching[0]
            pair, visual_url, vw, tw = make_pair(card, index)
            jobs.append({"index": index, "card": card, "pair": pair, "visual_url": visual_url, "vw": vw, "tw": tw})
        except Exception as error:
            publish(output, {"index": index, "status": "error", "message": str(error)})

    resources.timing("prepare_cards", started)

    def download(address):
        try:
            return resources.get(address)
        except Exception:
            return None

    def submit_visuals(pool, chunk):
        return [pool.submit(download, address)
                for address in dict.fromkeys(job["visual_url"] for job in chunk)]

    started = time.monotonic()
    font_config = FontConfiguration()
    resources.timing("font_config", started)
    try:
        if not jobs:
            return
        chunks = [jobs[:FIRST_CHUNK_SIZE]]
        chunks.extend(jobs[offset:offset+CHUNK_SIZE]
                      for offset in range(FIRST_CHUNK_SIZE, len(jobs), CHUNK_SIZE))
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            # Request public CSS and the first visuals concurrently. Dependencies
            # discovered during rendering still use the same fetcher/cache.
            addresses = stylesheet_urls(doc)
            resources.mark_public(addresses)
            started = time.monotonic()
            style_futures = [pool.submit(download, address) for address in addresses]
            visual_futures = submit_visuals(pool, chunks[0])
            sheets = {}
            bases = {}
            complete_styles = True
            for address, future in zip(addresses, style_futures):
                result = future.result()
                if result and result[1] == "text/css":
                    filename, _, final = result
                    sheets[address] = filename.read_bytes()
                    bases[address] = final
                else:
                    complete_styles = False
            for i,node in enumerate(doc.xpath("//style")):
                key = f"inline:{i}"
                sheets[key] = (node.text or "").encode("utf-8")
                bases[key] = url
            # Check the real batch trees, including their ancestors and sibling
            # positions. Do not drop a library when any stylesheet was unavailable.
            samples = [batch_document(doc, chunk[0]["card"], [copy.deepcopy(j["pair"]) for j in chunk])
                       for chunk in chunks]
            skipped = unused_optional_stylesheets(sheets,samples) if complete_styles else set()
            for node in doc.xpath("//link[@href]"):
                if node.get("href") in skipped:
                    node.drop_tree()
            resources.profile["skipped_stylesheets"] = sorted(skipped)
            active_sheets = [(body,bases[key]) for key,body in sheets.items() if key not in skipped]
            dependencies = list(dict.fromkeys(address for sample in samples
                for address in font_urls(active_sheets,sample)))
            resources.mark_public(dependencies)
            font_futures = [pool.submit(download, address) for address in dependencies]
            resources.timing("discover_styles_fonts", started)
            for i, chunk in enumerate(chunks):
                started = time.monotonic()
                for future in visual_futures:
                    future.result()
                if i == 0:
                    for future in font_futures:
                        future.result()
                resources.timing("prefetch_wait", started)
                # Overlap the next group's downloads with this group's rendering.
                visual_futures = submit_visuals(pool, chunks[i+1]) if i+1 < len(chunks) else []
                ready = []
                for job in chunk:
                    try:
                        resources.get(job["visual_url"])
                        ready.append(job)
                    except Exception as error:
                        publish(output, {"index": job["index"], "status":"error",
                                         "message":f"视觉图下载失败：{error}"})
                completed = set()
                if ready:
                    try:
                        for result in render_chunk(doc,ready,url,resources,font_config,output):
                            publish(output,result)
                            completed.add(result["index"])
                    except Exception as error:
                        for job in ready:
                            if job["index"] not in completed:
                                publish(output, {"index":job["index"],"status":"error","message":str(error)})
    finally:
        resources.close()
        (output / "profile.json").write_text(json.dumps(resources.profile,ensure_ascii=False),encoding="utf-8")

if __name__ == "__main__":
    try:
        request = json.loads(sys.stdin.buffer.read().decode("utf-8"))
        run(request)
    except Exception as error:
        sys.stderr.buffer.write(str(error).encode("utf-8"))
        sys.exit(1)
