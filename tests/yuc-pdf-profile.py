"""Measure PDF production with identical live YUC input and cached assets."""
import cProfile
import hashlib
import importlib.util
import io
import json
import pathlib
import pstats
import statistics
import sys
import tempfile
import time
import copy
import concurrent.futures

import fitz
import requests
import tinycss2
from lxml import html
from weasyprint import HTML, CSS, __version__
from weasyprint.text.fonts import FontConfiguration

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "scripts"))
spec = importlib.util.spec_from_file_location("renderer", pathlib.Path(__file__).resolve().parents[1] / "scripts/yuc-renderer.py")
renderer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(renderer)

def emit(name, obj):
    print(name, json.dumps(obj, ensure_ascii=True), flush=True)

def digest(pdf_bytes):
    with fitz.open(stream=pdf_bytes,filetype="pdf") as doc:
        # Hash actual raster bytes, independent of PDF metadata/compression.
        h = hashlib.sha256()
        text = []
        fonts = set()
        for page in doc:
            text.append(page.get_text())
            fonts.update((f[3],f[1]) for f in page.get_fonts())
            # Only the area occupied by content, not the full tall page.
            boxes = [b[:4] for b in page.get_text("blocks")]
            boxes += [x["bbox"] for x in page.get_image_info()]
            if boxes:
                rect = fitz.Rect(boxes[0])
                for b in boxes[1:]:
                    rect |= fitz.Rect(b)
                rect = fitz.Rect(0,0,min(page.rect.width,rect.x1+10),min(page.rect.height,rect.y1+10))
                pix=page.get_pixmap(matrix=fitz.Matrix(2,2),clip=rect,alpha=False)
                h.update(pix.samples)
        return {"pixels":h.hexdigest(),"text":hashlib.sha256("".join(text).encode()).hexdigest(),"fonts":sorted(fonts)}

def compare_pixels(a,b):
    with fitz.open(stream=a,filetype="pdf") as x,fitz.open(stream=b,filetype="pdf") as y:
        if len(x)!=len(y):
            return None
        diff=0
        count=0
        for p,q in zip(x,y):
            if p.rect!=q.rect:
                return None
            # Render only the card region at final output scale.
            boxes=[z[:4] for z in p.get_text("blocks")]+[z["bbox"] for z in p.get_image_info()]
            if not boxes:
                continue
            rect=fitz.Rect(boxes[0])
            for box in boxes[1:]:
                rect|=fitz.Rect(box)
            rect=fitz.Rect(0,0,min(p.rect.width,rect.x1+10),min(p.rect.height,rect.y1+10))
            m=fitz.Matrix(renderer.SCALE/.75,renderer.SCALE/.75)
            ap=p.get_pixmap(matrix=m,clip=rect,alpha=False)
            bp=q.get_pixmap(matrix=m,clip=rect,alpha=False)
            if (ap.width,ap.height)!=(bp.width,bp.height):
                return None
            import numpy as np
            aa=np.frombuffer(ap.samples,dtype=np.uint8)
            bb=np.frombuffer(bp.samples,dtype=np.uint8)
            diff+=int(np.abs(aa.astype(np.int16)-bb.astype(np.int16)).sum())
            count+=aa.size
        return round(diff/max(1,count),7)

def build(doc,jobs,resources,url,drop_icons=False):
    copy_doc=renderer.batch_document(doc,jobs[0]["card"],[copy.deepcopy(j["pair"]) for j in jobs])
    if drop_icons:
        # Experiment only: exclude the two stylesheets already established to
        # have no matching selectors. Never change card markup.
        for n in copy_doc.xpath("//link[@href]"):
            address=n.get("href","").lower()
            if "font-awesome" in address or "fancybox" in address:
                n.drop_tree()
    cfg=FontConfiguration()
    markup=html.tostring(copy_doc,encoding="unicode",doctype="<!DOCTYPE html>")
    start=time.perf_counter()
    d=HTML(string=markup,base_url=url,url_fetcher=resources,media_type="screen").render(
        stylesheets=[CSS(string="@page {size:1280px 16000px;margin:0}",font_config=cfg)],
        font_config=cfg,presentational_hints=True)
    return d,time.perf_counter()-start

def timed_write(doc, options, profile=False):
    start=time.perf_counter()
    if profile:
        pr=cProfile.Profile()
        pr.enable()
    data=doc.write_pdf(**options)
    if profile:
        pr.disable()
    seconds=time.perf_counter()-start
    if profile:
        stream=io.StringIO()
        pstats.Stats(pr,stream=stream).sort_stats("cumulative").print_stats(32)
        print("CPROFILE_START",flush=True)
        print(stream.getvalue(),flush=True)
        print("CPROFILE_END",flush=True)
    return data,seconds

def main():
    emit("ENV",{"weasyprint":__version__,"platform":sys.platform,"python":sys.version})
    url="https://yuc.wiki/202607/"
    response=requests.get(url,headers={"User-Agent":renderer.UA},timeout=30)
    response.raise_for_status()
    doc,cards=renderer.parse_source(response.text,url)
    with tempfile.TemporaryDirectory() as tmp:
        resources=renderer.Resources(pathlib.Path(tmp)/"assets")
        jobs=[]
        for i,matching in enumerate(cards.values()):
            if len(matching)!=1:
                continue
            card=matching[0]
            pair,visual_url,vw,tw=renderer.make_pair(card,i)
            jobs.append({"index":i,"card":card,"pair":pair,"visual_url":visual_url,"vw":vw,"tw":tw})
            if len(jobs)==6:
                break
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(resources.get,[j["visual_url"] for j in jobs]))
        # Warm network resources once; subsequent measurements reuse exact bytes.
        warm,_=build(doc,jobs,resources,url)
        warm.write_pdf()
        for n in (1,6):
            chunk=jobs[:n]
            d,layout=build(doc,chunk,resources,url)
            base,sec=timed_write(d,{},profile=n==1)
            baseline=digest(base)
            emit("PDF_BASE",{"n":n,"layout":layout,"pdf":sec,"bytes":len(base),**baseline})
            for name,opts in [
                ("full_fonts",{"full_fonts":True}),
                ("uncompressed",{"uncompressed_pdf":True}),
                ("full_uncompressed",{"full_fonts":True,"uncompressed_pdf":True}),
                ("no_image_optimization",{"optimize_images":False}),
            ]:
                samples=[]
                out=None
                for _ in range(2):
                    d,_=build(doc,chunk,resources,url)
                    out,t=timed_write(d,opts)
                    samples.append(t)
                emit("PDF_CASE",{"n":n,"name":name,"seconds":statistics.median(samples),"trials":samples,
                                 "bytes":len(out),"mae":compare_pixels(base,out),
                                 "same_text":digest(out)["text"]==baseline["text"]})
            d,layout=build(doc,chunk,resources,url,True)
            out,t=timed_write(d,{})
            emit("PDF_CASE",{"n":n,"name":"no_icons","seconds":t,"layout":layout,"bytes":len(out),
                             "mae":compare_pixels(base,out),"same_text":digest(out)["text"]==baseline["text"]})
            d,_=build(doc,chunk,resources,url)
            out,t=timed_write(d,{})
            emit("PDF_CASE",{"n":n,"name":"baseline_repeat","seconds":t,"bytes":len(out),
                             "mae":compare_pixels(base,out),"same_text":digest(out)["text"]==baseline["text"]})
        resources.close()

if __name__=="__main__":
    main()
