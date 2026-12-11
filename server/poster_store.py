"""Poster persistence compatible with the existing .local data layout."""
import json
import os
import pathlib
import re
import tempfile
import uuid

MODES = {"red","black","controversy","favorite","midseason-change","bgm-deviation"}
EXTENSIONS = {".png",".jpg",".jpeg",".webp",".gif",".avif"}
MIME_EXTENSIONS = {"image/png":".png","image/jpeg":".jpg","image/webp":".webp",
                   "image/gif":".gif","image/avif":".avif"}

def scope_name(value):
    value = str(value or "").strip()
    if value in (".","..") or not re.fullmatch(r"[a-zA-Z0-9._-]{1,120}",value):
        raise ValueError("海报素材作用域无效。")
    return value

def safe_mode(value):
    if value not in MODES:
        raise ValueError("海报项目榜单类型无效。")
    return value

def asset_path(root, scope, asset_id):
    scope = scope_name(scope)
    if not re.fullmatch(r"[a-fA-F0-9-]+\.(?:png|jpe?g|webp|gif|avif)",asset_id,re.I):
        raise ValueError("海报素材路径无效。")
    base = root / ".local" / "poster-assets"
    path = base / scope / asset_id
    if not path.resolve().is_relative_to(base.resolve()):
        raise ValueError("海报素材路径无效。")
    return path

def save_asset(root,scope,filename,mime,source,data):
    scope = scope_name(scope)
    mime = mime.split(";",1)[0].strip().lower()
    extension = pathlib.Path(filename).suffix.lower()
    if extension not in EXTENSIONS:
        extension = MIME_EXTENSIONS.get(mime)
    if not extension or not mime.startswith("image/"):
        raise ValueError("只支持 PNG、JPEG、WebP、GIF 或 AVIF 图片。")
    if not data:
        raise ValueError("图片文件为空。")
    asset_id = str(uuid.uuid4()) + (".jpg" if extension == ".jpeg" else extension)
    path = asset_path(root,scope,asset_id)
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_bytes(data)
    return {"assetId":asset_id,"scope":scope,"fileName":filename.strip() or asset_id,
            "source":"tmdb" if source == "tmdb" else "local","contentType":mime,
            "relativePath":path.relative_to(root).as_posix()}

def json_path(root,scope,mode=None,visuals=False):
    scope = scope_name(scope)
    directory = root / ".local" / ("poster-visuals" if visuals else "poster-projects")
    name = f"{scope}--{safe_mode(mode)}.json" if mode is not None else f"{scope}.json"
    path = directory / name
    if not path.resolve().is_relative_to(directory.resolve()):
        raise ValueError("海报存档路径无效。")
    return path

def read_json(path,default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default

def write_json(path,data):
    path.parent.mkdir(parents=True,exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w",encoding="utf-8",dir=path.parent,
                                         delete=False) as stream:
            temporary = pathlib.Path(stream.name)
            json.dump(data,stream,ensure_ascii=False,indent=2,allow_nan=False)
            stream.write("\n")
        os.replace(temporary,path)
    finally:
        if temporary:
            temporary.unlink(missing_ok=True)

def load_state(root,scope,mode):
    path = json_path(root,scope,safe_mode(mode))
    missing = object()
    state = read_json(path,missing)
    if state is not missing:
        return state
    legacy = read_json(json_path(root,scope))
    return legacy if isinstance(legacy,dict) and legacy.get("mode") == mode else None

def save_state(root,scope,mode,project):
    path = json_path(root,scope,safe_mode(mode))
    write_json(path,project)
    return {"scope":scope_name(scope),"mode":mode,"relativePath":path.relative_to(root).as_posix()}

def load_visuals(root,scope):
    value = read_json(json_path(root,scope,visuals=True),[])
    if isinstance(value,list):
        return value
    if isinstance(value,dict) and isinstance(value.get("visuals"),list):
        return value["visuals"]
    return []

def save_visuals(root,scope,visuals):
    if not isinstance(visuals,list):
        raise ValueError("视觉方案列表必须是数组。")
    path = json_path(root,scope,visuals=True)
    write_json(path,{"version":1,"visuals":visuals})
    return {"scope":scope_name(scope),"relativePath":path.relative_to(root).as_posix()}
