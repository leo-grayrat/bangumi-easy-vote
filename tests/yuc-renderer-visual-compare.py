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
from yuc_dependencies import stylesheet_urls, unused_optional_stylesheets

def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path)
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

old=load("old_renderer",pathlib.Path(sys.argv[1])/"scripts/yuc-renderer.py")
new=load("new_renderer",root/"scripts/yuc-renderer.py")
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
            for i,matching in enumerate(cards.values()):
                if len(matching)!=1:
                    continue
                card=matching[0]
                pair,visual,vw,tw=new.make_pair(card,i)
                jobs.append(dict(index=i,card=card,pair=pair,visual_url=visual,vw=vw,tw=tw))
            # Include every actual batch structure when deciding whether a library is needed.
            chunks=[jobs[:6]]+[jobs[i:i+24] for i in range(6,len(jobs),24)]
            samples=[new.batch_document(doc,c[0]["card"],[copy.deepcopy(j["pair"]) for j in c]) for c in chunks]
            sheets={}
            for address in stylesheet_urls(doc):
                filename,mime,final=resources.get(address)
                assert mime=="text/css",address
                sheets[address]=filename.read_bytes()
            for i,node in enumerate(doc.xpath("//style")):
                sheets[f"inline:{i}"]=(node.text or "").encode("utf8")
            skipped=unused_optional_stylesheets(sheets,samples)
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
                        title=job["card"][0].xpath('.//p[contains(@class,"title_cn_r")]')[0].text_content()
                        card=cs[module.normalize_title(title)][0]
                        pair,visual,vw,tw=module.make_pair(card,job["index"])
                        batch.append(dict(index=job["index"],card=card,pair=pair,visual_url=visual,vw=vw,tw=tw))
                    results=list(module.render_chunk(d,batch,url,resources,cfg,out))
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
