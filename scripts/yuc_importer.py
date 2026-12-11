"""YUC import: parse the source once and render selected cards in process."""
import pathlib
import re
import shutil
import tempfile
from urllib.parse import quote, urlsplit

from contextlib import closing
import json
import os
import sys
import time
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

def match_title(catalog, title):
    key = normalize_title(title)
    if not key:
        return None
    exact = [entry for entry in catalog if entry.key == key]
    if exact:
        return exact[0] if len(exact) == 1 else None
    partial = [entry for entry in catalog if key in entry.key or entry.key in key]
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
        with closing(Resources(pathlib.Path(work) / "resources",
                               root / ".local" / "yuc-public-resources",source_url)) as resources:
            source_file, _, final_url = resources.get(source_url,persistent=False)
            validate_source(final_url)
            started = time.monotonic()
            doc, catalog = parse_source(source_file.read_text(encoding="utf-8"),final_url)
            resources.timing("parse_source",started)
            prepared = [(item,match_title(catalog,item["title"])) for item in entries]
            selected = [(i,match) for i,(_,match) in enumerate(prepared) if match]
            yield {"type":"catalog","total":len(entries),"catalogSize":len(catalog),"matchedCount":len(selected)}
            results = []
            failure = None
            with closing(render_results(doc,final_url,selected,resources)) as rendered:
                try:
                    for index,(item,match) in enumerate(prepared):
                        title = match.title if match else None
                        event = {"index":index+1,"total":len(entries)}
                        yield {"type":"entry-start","entryId":item["entryId"],"title":item["title"],
                               "matchedTitle":title,**event}
                        result = {"entryId":item["entryId"],"requestedTitle":item["title"]}
                        if not match:
                            result["status"] = "not-found"
                        else:
                            try:
                                if failure is not None:
                                    raise ValueError(failure)
                                try:
                                    value = next(rendered)
                                except StopIteration:
                                    failure = "未生成资料卡。"
                                    raise ValueError(failure) from None
                                except Exception as error:
                                    failure = str(error)
                                    raise
                                if value["index"] != index:
                                    failure = "资料卡返回顺序无效。"
                                    raise ValueError(failure)
                                if value["status"] != "ok":
                                    raise ValueError(value["message"])
                                name = basename(index,title)
                                visual = name + "-视觉图" + image_extension(value["contentType"],value["visualUrl"])
                                card = name + "-资料卡.png"
                                shutil.copyfile(value["visual_path"],output / visual)
                                (output / card).write_bytes(value["png"])
                                def asset(name):
                                    return {"filename":name,"url":f"/exports/{quote(season)}/{quote(name)}"}
                                result.update(status="ok",matchedTitle=title,visual=asset(visual),infoCard=asset(card))
                            except Exception as error:
                                result.update(status="error",matchedTitle=title,message=str(error))
                        results.append(result)
                        yield {"type":"entry-result","result":result,**event}
                finally:
                    if os.environ.get("BANGUMI_VOTE_YUC_PROFILE") == "1":
                        print("YUC_PROFILE "+json.dumps(resources.profile,ensure_ascii=False),file=sys.stderr)
            yield {"type":"complete","result":{"catalogSize":len(catalog),
                   "outputDirectory":str(output),"results":results,"season":season}}

if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Export YUC visual images and cards")
    parser.add_argument("source_url")
    parser.add_argument("titles",nargs="+")
    args = parser.parse_args()
    entries = [{"entryId":f"cli-{i+1}","title":title} for i,title in enumerate(args.titles)]
    for event in import_events(pathlib.Path.cwd(),args.source_url,entries):
        if event["type"]=="complete":
            result = event["result"]
            print(json.dumps(result,ensure_ascii=False,indent=2))
            sys.exit(int(any(row["status"]!="ok" for row in result["results"])))
