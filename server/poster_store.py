"""Six independent ranking states and one shared visual library."""
import hashlib
import re
from local_store import read_json, write_json, write_bytes

MODES = {"red","black","controversy","favorite","midseason-change","bgm-deviation"}
MIME_EXTENSIONS = {"image/png":".png","image/jpeg":".jpg","image/webp":".webp",
                   "image/gif":".gif","image/avif":".avif"}

def safe_mode(value):
    if value not in MODES:
        raise ValueError("海报项目榜单类型无效。")
    return value

def asset_path(root,asset_id):
    if not re.fullmatch(r"[a-f0-9]{64}\.(?:png|jpg|webp|gif|avif)",asset_id):
        raise ValueError("海报素材路径无效。")
    base = root / ".local" / "poster-assets"
    path = base / asset_id
    if not path.resolve().is_relative_to(base.resolve()):
        raise ValueError("海报素材路径无效。")
    return path

def save_asset(root,filename,mime,source,data):
    mime = mime.split(";",1)[0].strip().lower()
    extension = MIME_EXTENSIONS.get(mime)
    if not extension or not data:
        raise ValueError("请选择非空的 PNG、JPEG、WebP、GIF 或 AVIF 图片。")
    asset_id = hashlib.sha256(data).hexdigest()+extension
    path = asset_path(root,asset_id)
    if not path.is_file():
        write_bytes(path,data)
    return {"assetId":asset_id,"fileName":filename.strip() or asset_id,
            "source":"tmdb" if source == "tmdb" else "local","contentType":mime}

def state_path(root,mode):
    return root / ".local" / "poster-projects" / (safe_mode(mode)+".json")

def load_state(root,mode):
    path = state_path(root,mode)
    if not path.exists():
        return None
    state = read_json(path)
    if not isinstance(state,dict) or state.get("mode") != mode or not isinstance(state.get("items"),list):
        raise ValueError("海报存档格式无效。")
    return state

def save_state(root,mode,project):
    if project.get("mode") != mode or not isinstance(project.get("items"),list):
        raise ValueError("海报榜单数据无效。")
    load_state(root,mode)
    visuals = {v["visualId"] for v in load_visuals(root)}
    for item in project["items"]:
        if not isinstance(item,dict) or any(key in item for key in ("imageAsset","imageName","imageUrl","crop","brightness")):
            raise ValueError("海报条目应仅引用视觉方案。")
        if item.get("visualId") and item["visualId"] not in visuals:
            raise ValueError("海报引用的视觉方案不存在。")
    path = state_path(root,mode)
    write_json(path,project)
    return {"mode":mode,"relativePath":path.relative_to(root).as_posix()}

def load_visuals(root):
    path = root / ".local" / "poster-visuals.json"
    if not path.exists():
        return []
    value = read_json(path)
    if not isinstance(value,list):
        raise ValueError("视觉方案库格式无效。")
    validate_visuals(root,value)
    return value

def validate_visuals(root,visuals):
    if not isinstance(visuals,list):
        raise ValueError("视觉方案列表必须是数组。")
    seen = set()
    for visual in visuals:
        if not isinstance(visual,dict) or not isinstance(visual.get("visualId"),str) or not visual["visualId"] or visual["visualId"] in seen:
            raise ValueError("视觉方案标识无效。")
        asset = visual.get("asset")
        if not isinstance(asset,dict) or not isinstance(asset.get("assetId"),str):
            raise ValueError("视觉方案素材无效。")
        asset_path(root,asset["assetId"])
        seen.add(visual["visualId"])

def save_visuals(root,visuals):
    validate_visuals(root,visuals)
    path = root / ".local" / "poster-visuals.json"
    # The editor has no delete operation; reject stale or incomplete indexes.
    ids = {v["visualId"] for v in visuals}
    if not {v["visualId"] for v in load_visuals(root)} <= ids:
        raise ValueError("不能丢弃已有视觉方案。")
    write_json(path,visuals)
    return {"relativePath":path.relative_to(root).as_posix()}
