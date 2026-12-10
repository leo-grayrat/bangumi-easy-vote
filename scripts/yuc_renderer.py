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
import os
import ipaddress
import socket
import logging
from contextlib import contextmanager, closing
from typing import NamedTuple
from requests.structures import CaseInsensitiveDict
from yuc_public_cache import PublicCache
from yuc_dependencies import stylesheet_urls, font_urls, select_stylesheets, media_type, css_encoding
import unicodedata
from urllib.parse import urljoin, urlsplit

import fitz
import requests
from lxml import etree, html
from tenacity import retry, retry_if_exception_type, retry_if_result, stop_after_attempt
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

# urllib3's automatic status retries drain the previous response body.
# Retry the adapter call instead, closing retryable responses without reading them.
@retry(
    stop=stop_after_attempt(2),
    retry=(retry_if_exception_type((requests.ConnectionError, requests.Timeout))
           | retry_if_result(lambda response: response.status_code in (429, 500, 502, 503, 504))),
    wait=lambda state: 0 if state.outcome.failed else .25,
    before_sleep=lambda state: None if state.outcome.failed else state.outcome.result().close(),
    retry_error_callback=lambda state: state.outcome.result(),
)
def send_resource_request(adapter, request, **kwargs):
    return adapter.send(request, **kwargs)


class Resources(URLFetcher):
    """Bounded, deduplicated per-import cache and reusable HTTP connections."""
    def __init__(self, directory, public_directory=None, source_url=None):
        super().__init__(allowed_protocols=("data",))
        self.directory = directory
        directory.mkdir()
        self.inflight = {}
        self.lock = threading.Lock()
        self.total_bytes = 0
        self.public_urls = set()
        self.visual_urls = set()
        self.source_url = source_url
        self.checked_hosts = set()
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
            # Do not inherit netrc credentials or cookies. Proxy and CA settings
            # are selected explicitly for each public resource URL below.
            session.trust_env = False
            session.headers["User-Agent"] = UA
            self.local.session = session
            with self.lock:
                self.sessions.append(session)
        return self.local.session

    def check_target(self,url):
        target = urlsplit(url)
        if target.scheme not in ("http","https") or not target.hostname or target.username or target.password:
            raise ValueError("不支持的资源地址："+url)
        # Offline fixtures may access their own loopback server only. Production
        # callers validate the YUC source hostname before starting this worker.
        source = urlsplit(self.source_url or "")
        if source.hostname == "127.0.0.1" and target.netloc == source.netloc:
            return
        key = (target.hostname,target.port or (443 if target.scheme=="https" else 80))
        if key in self.checked_hosts:
            return
        if target.hostname.lower().rstrip(".") == "localhost":
            raise ValueError("资源地址指向本机")
        for addr in socket.getaddrinfo(*key,type=socket.SOCK_STREAM):
            ip = ipaddress.ip_address(addr[4][0].split("%")[0])
            if not ip.is_global or ip.is_multicast:
                raise ValueError("资源地址指向非公网网络")
        with self.lock:
            self.checked_hosts.add(key)

    @contextmanager
    def response(self,url,cached):
        """Follow redirects without Requests' automatic intermediate-body read."""
        session = self.session()
        current = url
        for hop in range(6):
            self.check_target(current)
            headers = {}
            if cached and current == cached[2]:
                previous = CaseInsensitiveDict(cached[3])
                if previous.get("ETag"):
                    headers["If-None-Match"] = previous["ETag"]
                if previous.get("Last-Modified"):
                    headers["If-Modified-Since"] = previous["Last-Modified"]
            session.cookies.clear()
            request = session.prepare_request(requests.Request("GET",current,headers=headers))
            # Sending through the adapter avoids Session.send's redirect
            # preparation, which reads the body even with allow_redirects=False.
            proxies = requests.utils.get_environ_proxies(current)
            verify = os.environ.get("REQUESTS_CA_BUNDLE") or os.environ.get("CURL_CA_BUNDLE") or True
            response = send_resource_request(
                session.get_adapter(current), request, stream=True, timeout=(10,25),
                verify=verify, proxies=proxies)
            with response:
                if response.is_redirect:
                    current = urljoin(current,response.headers["Location"])
                    continue
                if response.status_code == 304 and (not cached or response.url != cached[2] or not headers):
                    raise ValueError("资源返回了无效的 304 响应")
                yield response
                return
        raise ValueError("资源重定向次数过多")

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
            self.check_target(url)
            public = (urlsplit(url).scheme == "https" and url in self.public_urls
                      and url not in self.visual_urls)
            cached = None
            if public:
                try:
                    cached = self.public.get(url)
                except (OSError, sqlite3.Error):
                    pass
            # Cache only direct, anonymous CSS/font responses. Older redirected
            # cache rows cannot be reused under this policy.
            if cached and (cached[2] != url or not self.cacheable_type(cached[1])):
                cached = None
            if cached and cached[4] > time.time():
                body, mime, final, _, _ = cached
                save_blocks((body,))
                origin = "fresh-cache"
            else:
                request_started = time.monotonic()
                with self.response(url,cached) as response:
                    response_time = time.time()
                    response_delay = time.monotonic() - request_started
                    if response.status_code == 304 and cached:
                        body, mime, final, old_headers, _ = cached
                        merged = CaseInsensitiveDict(old_headers)
                        merged.update(response.headers)
                        save_blocks((body,))
                        origin = "revalidated-cache"
                        store_headers = merged
                    else:
                        response.raise_for_status()
                        mime = response.headers.get("Content-Type","")
                        final = response.url
                        save_blocks(response.iter_content(chunk_size=65536))
                        store_headers = response.headers
                    if public:
                        try:
                            if (final != url or not self.cacheable_type(mime)
                                or response.request.headers.get("Authorization")
                                or response.request.headers.get("Cookie")
                                or response.headers.get("Set-Cookie")):
                                self.public.delete(url)
                            else:
                                self.public.put(url, filename.read_bytes(), mime, final, store_headers,
                                                response_time=response_time, response_delay=response_delay)
                        except (OSError, sqlite3.Error):
                            pass
            result = (filename, mime, final)
            future.set_result(result)
            return result
        except Exception as error:
            origin = "error"
            try:
                filename.unlink(missing_ok=True)
            except OSError as cleanup_error:
                # Retain the reservation if a partial file could not be removed.
                # Never leave the shared Future pending because cleanup failed.
                logging.getLogger(__name__).warning("Resource cleanup failed: %s",cleanup_error)
            else:
                with self.lock:
                    self.total_bytes -= reserved
            finally:
                future.set_exception(error)
            raise
        finally:
            with self.lock:
                self.profile["requests"].append({"url":url, "origin":origin, "bytes":reserved,
                                                  "mime":mime, "seconds":round(time.monotonic()-started,6)})

    @staticmethod
    def cacheable_type(content_type):
        mime = media_type(content_type)
        return mime == "text/css" or mime.startswith("font/") or mime in {
            "application/font-woff","application/font-woff2","application/x-font-ttf",
            "application/x-font-opentype","application/vnd.ms-fontobject"}

    def fetch(self, url, headers=None):
        if url.startswith("data:"):
            if len(url) > MAX_RESOURCE_BYTES:
                raise ValueError("内联资源过大")
            return super().fetch(url, headers)
        filename, mime, final = self.get(url)
        return URLFetcherResponse(final, filename.open("rb"), {"Content-Type": mime})

class Card(NamedTuple):
    title: str
    key: str
    table: etree._Element
    wrapper: etree._Element
    visual: etree._Element

def parse_source(source, url):
    doc = html.document_fromstring(source)
    for node in doc.xpath("//script|//noscript|//iframe|//base"):
        node.drop_tree()
    for node in doc.xpath("//link[@href]"):
        href = node.get("href","").strip()
        if "stylesheet" not in (node.get("rel") or "").lower().split() or not href:
            node.drop_tree()
        else:
            node.set("href", absolute(url, href))
    # Preserve the original document's stylesheet order when pruning body content.
    head = doc.find("head")
    if head is None:
        head = etree.Element("head")
        doc.insert(0,head)
    for node in doc.xpath("//body//style|//body//link[@href]"):
        if node.tag == "style" or "stylesheet" in (node.get("rel") or "").lower().split():
            head.append(node)
    for node in doc.xpath("//img"):
        src = node.get("data-src") or node.get("src")
        if src:
            node.set("src", absolute(url, src))
        for attr in ("loading", "srcset"):
            node.attrib.pop(attr, None)
    cards = []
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
        # Match and display the same decoded title, including HTML line breaks.
        node = copy.deepcopy(title)
        for br in node.xpath(".//br"):
            br.tail = " " + (br.tail or "")
        text = " ".join(node.text_content().split())
        if text:
            cards.append(Card(text, normalize_title(text), table, wrapper, visual))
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
    table, wrapper, visual = card.table, card.wrapper, card.visual
    # Locate the matched table in its copy, even if auxiliary tables precede it.
    indexes = []
    node = table
    while node is not wrapper:
        parent = node.getparent()
        indexes.append(parent.index(node))
        node = parent
    wrapper = copy.deepcopy(wrapper)
    visual = copy.deepcopy(visual)
    table = wrapper
    for index in reversed(indexes):
        table = table[index]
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
    original_parent = first_card.visual.getparent()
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

def render_chunk(doc, chunk, url, resources, font_config):
    started = time.monotonic()
    markup = html.tostring(batch_document(doc, chunk[0]["card"], [j["pair"] for j in chunk]),
                           encoding="unicode", doctype="<!DOCTYPE html>")
    page_css = CSS(string="@page { size: 1280px 16000px; margin: 0; }", font_config=font_config)
    resources.timing("build_document", started)
    started = time.monotonic()
    # WeasyPrint logs failed stylesheet loads (including @import) and continues.
    # Treat those as render errors rather than publish a plausible unstyled card.
    stylesheet_errors = []
    class StyleErrors(logging.Handler):
        def emit(self,record):
            message = record.getMessage()
            if record.levelno >= logging.ERROR and "stylesheet" in message.casefold():
                stylesheet_errors.append(message)
    logger = logging.getLogger("weasyprint")
    handler = StyleErrors()
    logger.addHandler(handler)
    try:
        rendered = HTML(string=markup, base_url=url, url_fetcher=resources,
                        media_type="screen").render(stylesheets=[page_css],
                        font_config=font_config, presentational_hints=True)
    finally:
        logger.removeHandler(handler)
    if stylesheet_errors:
        raise ValueError("样式表加载失败："+stylesheet_errors[0])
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
                png = pix.tobytes("png")
                resources.timing("png", started)
                filename, mime, final = resources.get(job["visual_url"])
                yield {"index":job["index"], "status":"ok", "contentType":media_type(mime),
                       "visualUrl":final, "width":pix.width, "height":pix.height,
                       "png":png, "visual_path":filename}
            except Exception as error:
                yield {"index": job["index"], "status": "error", "message": str(error)}

def publish(output, result):
    # The result becomes visible only after both image files have been closed.
    filename = output / f'{result["index"]}.json'
    temporary = filename.with_suffix(".tmp")
    temporary.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    temporary.replace(filename)

def make_chunks(jobs):
    """Keep the original parent chain and requested result order."""
    chunks = []
    for job in jobs:
        parent = job["card"].visual.getparent()
        if not chunks or chunks[-1][0]["card"].visual.getparent() is not parent or len(chunks[-1]) >= (
                FIRST_CHUNK_SIZE if len(chunks) == 1 else CHUNK_SIZE):
            chunks.append([])
        chunks[-1].append(job)
    return chunks

def render_results(doc, url, selected, resources):
    """Yield exactly one result per selected (index, Card), in requested order."""
    started = time.monotonic()
    jobs = []
    for index, card in selected:
        job = {"index":index, "card":card}
        try:
            pair, visual_url, vw, tw = make_pair(card, index)
            job.update(pair=pair, visual_url=visual_url, vw=vw, tw=tw)
        except Exception as error:
            job["error"] = str(error)
        jobs.append(job)
    valid = [job for job in jobs if "error" not in job]
    resources.visual_urls = {job["visual_url"] for job in valid}
    resources.timing("prepare_cards", started)

    def failure(job, message):
        return {"index":job["index"],"status":"error","message":message}

    def download(address):
        try:
            return resources.get(address)
        except Exception:
            return None

    def submit_visuals(pool, chunk):
        return [pool.submit(download, address)
                for address in dict.fromkeys(j["visual_url"] for j in chunk if "error" not in j)]

    if not valid:
        for job in jobs:
            yield failure(job, job["error"])
        return

    started = time.monotonic()
    font_config = FontConfiguration()
    resources.timing("font_config", started)
    chunks = make_chunks(jobs)
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        started = time.monotonic()
        skipped = select_stylesheets(doc,[j["pair"] for j in valid])
        resources.profile["skipped_stylesheets"] = sorted(skipped)
        addresses = stylesheet_urls(doc)
        resources.mark_public(addresses)
        sheets, missing = [], []
        for address,result in zip(addresses,pool.map(download,addresses)):
            if result and media_type(result[1]) == "text/css":
                filename,mime,final = result
                sheets.append((filename.read_bytes(),final,css_encoding(mime)))
            else:
                missing.append(address)
        if missing:
            for job in jobs:
                yield failure(job,job.get("error","必需样式表加载失败："+", ".join(missing)))
            return
        for node in doc.xpath("//style"):
            sheets.append(((node.text or "").encode("utf-8"),url,"utf-8"))
        dependencies = font_urls(sheets)
        resources.mark_public(dependencies)
        font_futures = [pool.submit(download,address) for address in dependencies]
        visual_futures = submit_visuals(pool,chunks[0])
        resources.timing("discover_styles_fonts",started)
        for i,chunk in enumerate(chunks):
            started = time.monotonic()
            for future in visual_futures:
                future.result()
            if i == 0:
                for future in font_futures:
                    future.result()
            resources.timing("prefetch_wait",started)
            ready = []
            for job in chunk:
                if "error" not in job:
                    try:
                        resources.get(job["visual_url"])
                        ready.append(job)
                    except Exception as error:
                        job["error"] = f"视觉图下载失败：{error}"
            rendered = render_chunk(doc,ready,url,resources,font_config) if ready else iter(())
            render_failure = None
            try:
                for job in chunk:
                    if "error" in job:
                        yield failure(job,job["error"])
                    elif render_failure is not None:
                        yield failure(job,render_failure)
                    else:
                        try:
                            result = next(rendered)
                        except StopIteration:
                            render_failure = "未生成资料卡。"
                        except Exception as error:
                            render_failure = str(error)
                        yield failure(job,render_failure) if render_failure is not None else result
            finally:
                if hasattr(rendered,"close"):
                    rendered.close()
            visual_futures = submit_visuals(pool,chunks[i+1]) if i+1 < len(chunks) else []

def run(request):
    """Legacy CLI adapter during migration; file protocol is isolated here."""
    url = request["sourceUrl"]
    output = pathlib.Path(request["outputDirectory"])
    with closing(Resources(output / "resources", request.get("publicCacheDirectory"), url)) as resources:
        started = time.monotonic()
        doc, cards = parse_source(request["sourceHtml"],url)
        resources.timing("parse_source",started)
        selected = []
        for item in request["jobs"]:
            matching = [card for card in cards if card.key == normalize_title(item["title"])]
            if len(matching) != 1:
                publish(output,{"index":item["index"],"status":"error","message":"无法唯一定位原站资料卡"})
            else:
                selected.append((item["index"],matching[0]))
        try:
            for result in render_results(doc,url,selected,resources):
                if result["status"] == "ok":
                    key = result["index"]
                    (output / f"{key}.png").write_bytes(result.pop("png"))
                    shutil.copyfile(result.pop("visual_path"),output / f"{key}.visual")
                publish(output,result)
        finally:
            (output / "profile.json").write_text(json.dumps(resources.profile,ensure_ascii=False),encoding="utf-8")
