"""Compare the same cached live source and card pixels before/after optimization."""
import copy
import importlib.util
import pathlib
import sys
import tempfile
import time
import concurrent.futures
import json
from PIL import Image, ImageChops
import requests
from weasyprint.text.fonts import FontConfiguration

root=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/"scripts"))
from yuc_dependencies import select_stylesheets

def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path)
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

old=load("old_renderer",pathlib.Path(sys.argv[1])/"scripts/yuc-renderer.py")
import yuc_renderer as new
with tempfile.TemporaryDirectory() as tmp:
    tmp=pathlib.Path(tmp)
    resources=new.Resources(tmp/"resources")
    try:
        for season in ("202607","202610"):
            url=f"https://yuc.wiki/{season}/"
            response=requests.get(url,headers={"User-Agent":new.UA},timeout=30)
            response.raise_for_status()
            doc,cards=new.parse_source(response.text,url)
            jobs=[]
            for i,card in enumerate(cards):
                if sum(other.key == card.key for other in cards) != 1:
                    continue
                pair,visual,vw,tw=new.make_pair(card,i)
                jobs.append(dict(index=i,card=card,pair=pair,visual_url=visual,vw=vw,tw=tw))
            chunks=[jobs[:6]]+[jobs[i:i+24] for i in range(6,len(jobs),24)]
            skipped=select_stylesheets(doc,[j["pair"] for j in jobs])
            print("STYLE_SKIP",json.dumps({"season":season,"urls":sorted(skipped)}),flush=True)
            with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
                list(pool.map(resources.get,dict.fromkeys(j["visual_url"] for j in jobs)))
            old_out=tmp/("before-"+season);old_out.mkdir()
            new_out=tmp/("after-"+season);new_out.mkdir()
            times={}
            for label,module,out in (("before",old,old_out),("after",new,new_out)):
                # Fresh document for each renderer; share only resource bytes.
                d,cs=module.parse_source(response.text,url)
                if label=="after":
                    for node in d.xpath("//link[@href]"):
                        if node.get("href") in skipped:
                            node.drop_tree()
                cfg=FontConfiguration()
                start=time.perf_counter()
                for chunk in chunks:
                    batch=[]
                    for job in chunk:
                        title=job["card"].title
                        card=(cs[module.normalize_title(title)][0] if label=="before"
                              else next(c for c in cs if c.key==job["card"].key))
                        pair,visual,vw,tw=module.make_pair(card,job["index"])
                        batch.append(dict(index=job["index"],card=card,pair=pair,visual_url=visual,vw=vw,tw=tw))
                    if label=="before":
                        results=list(module.render_chunk(d,batch,url,resources,cfg,out))
                    else:
                        results=[]
                        for item in module.render_chunk(d,batch,url,resources,cfg):
                            if item["status"]=="ok":
                                (out / f'{item["index"]}.png').write_bytes(item.pop("png"))
                                item.pop("visual_path")
                            results.append(item)
                    assert all(x["status"]=="ok" for x in results),results
                times[label]=time.perf_counter()-start
            different=[]
            for job in jobs:
                name=str(job["index"])+".png"
                with Image.open(old_out/name) as a,Image.open(new_out/name) as b:
                    if a.size!=b.size or ImageChops.difference(a.convert("RGB"),b.convert("RGB")).getbbox():
                        different.append(job["index"])
            print("VISUAL_COMPARE",json.dumps({"season":season,"cards":len(jobs),"seconds":times,"different":different}),flush=True)
            assert not different,"Pixel differences: "+str(different)
    finally:
        resources.close()
