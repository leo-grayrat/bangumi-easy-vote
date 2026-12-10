"""YUC import: parse the source once and render selected cards in process."""
import json
import pathlib
import re
import shutil
import tempfile
from urllib.parse import quote, urlsplit

import requests
from yuc_renderer import Resources, normalize_title, parse_source, render_results

def validate_source(value):
    try:
        url = urlsplit(str(value or ""))
        if (url.scheme not in ("http", "https") or url.hostname != "yuc.wiki"
                or url.username or url.password or url.port not in (None, 80, 443)):
            raise ValueError()
    except ValueError:
        raise ValueError("只支持 yuc.wiki 的 HTTP 或 HTTPS 地址。") from None
    return url

def catalog_for(cards):
    entries = []
    for key, group in cards.items():
        for card in group:
            titles = card[0].xpath(".//p[contains(@class,'title_cn_r')]")
            title = next(p for p in titles if re.search(r"(?:^|\s)title_cn_r\d*(?:\s|$)", p.get("class","")))
            # HTML line breaks represent spacing in the displayed title.
            from copy import deepcopy
            node = deepcopy(title)
            for br in node.xpath(".//br"):
                br.tail = " " + (br.tail or "")
            text = " ".join(node.text_content().split())
            if text:
                entries.append((key, text, card))
    return entries

def match_title(catalog, title):
    key = normalize_title(title)
    if not key:
        return None
    exact = [entry for entry in catalog if entry[0] == key]
    if exact:
        return exact[0] if len(exact) == 1 else None
    partial = [entry for entry in catalog if key in entry[0] or entry[0] in key]
    return partial[0] if len(partial) == 1 else None

def normalize_entries(body):
    entries = body.get("entries")
    if not isinstance(entries, list) or not entries:
        raise ValueError("当前项目没有可匹配的动画。")
    result = []
    for item in entries:
        if not isinstance(item, dict):
            raise ValueError("动画条目缺少标题或标识。")
        entry = {"entryId":str(item.get("entryId") or "").strip(),
                 "title":str(item.get("title") or "").strip()}
        if not all(entry.values()):
            raise ValueError("动画条目缺少标题或标识。")
        result.append(entry)
    return result

def basename(index, title):
    safe = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "-", title).rstrip(". ").strip()
    return f"{index+1:02d}-{safe or '未命名动画'}"

def image_extension(content_type, url):
    for mime, extension in (("png",".png"),("webp",".webp"),("gif",".gif"),
                            ("jpeg",".jpg"),("jpg",".jpg")):
        if mime in content_type.lower():
            return extension
    suffix = pathlib.PurePosixPath(urlsplit(url).path).suffix.lower()
    return suffix if suffix in {".png",".webp",".gif",".jpg",".jpeg"} else ".jpg"

def import_events(root, source_url, entries):
    url = validate_source(source_url)
    season_match = re.search(r"/(20\d{4})(?:/|$)", url.path)
    season = season_match[1] if season_match else "yuc-export"
    output = root / "exports" / season
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="bangumi-yuc-") as work:
        work = pathlib.Path(work)
        # Reuse the bounded downloader for the source itself, never its persistent cache.
        source_resources = Resources(work / "source", source_url=source_url)
        try:
            source_file, _, final_url = source_resources.get(source_url)
            validate_source(final_url)
            source = source_file.read_bytes()
            doc, cards = parse_source(source, final_url)
        finally:
            source_resources.close()
        catalog = catalog_for(cards)
        prepared = [(item, match_title(catalog, item["title"])) for item in entries]
        jobs = [{"index":i,"title":match[1]} for i,(_,match) in enumerate(prepared) if match]
        yield {"type":"catalog","total":len(entries),"catalogSize":len(catalog),"matchedCount":len(jobs)}
        worker = {"sourceUrl":final_url, "outputDirectory":str(work), "jobs":jobs,
                  "publicCacheDirectory":str(root / ".local" / "yuc-public-resources")}
        rendered = render_results(worker, parsed=(doc,cards)) if jobs else iter(())
        pending = {}
        results = []
        failure = None
        try:
            for index,(item,match) in enumerate(prepared):
                title = match[1] if match else None
                event = {"index":index+1,"total":len(entries)}
                yield {"type":"entry-start","entryId":item["entryId"],"title":item["title"],
                       "matchedTitle":title,**event}
                result = {"entryId":item["entryId"],"requestedTitle":item["title"]}
                if not match:
                    result["status"] = "not-found"
                else:
                    try:
                        while index not in pending and failure is None:
                            try:
                                value = next(rendered)
                                pending[value["index"]] = value
                            except StopIteration:
                                failure = "未生成资料卡。"
                            except Exception as error:
                                failure = str(error)
                        value = pending.pop(index,None)
                        if not value or value["status"] != "ok":
                            raise ValueError(value.get("message") if value else failure)
                        name = basename(index,title)
                        visual = name + "-视觉图" + image_extension(value["contentType"],value["visualUrl"])
                        card = name + "-资料卡.png"
                        shutil.copyfile(work / f"{index}.visual", output / visual)
                        shutil.copyfile(work / f"{index}.png", output / card)
                        def asset(name):
                            return {"filename":name,"url":f"/exports/{quote(season)}/{quote(name)}"}
                        result.update(status="ok",matchedTitle=title,visual=asset(visual),infoCard=asset(card))
                    except Exception as error:
                        result.update(status="error",matchedTitle=title,message=str(error))
                results.append(result)
                yield {"type":"entry-result","result":result,**event}
        finally:
            if hasattr(rendered,"close"):
                rendered.close()
        yield {"type":"complete","result":{"catalogSize":len(catalog),
               "outputDirectory":str(output),"results":results,"season":season}}
