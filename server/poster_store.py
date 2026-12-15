"""Six independent ranking states, one shared visual library, and shared post-processing config."""
import hashlib
import re
import threading
import logging
from image_format import image_extension
from local_store import read_json, write_json, write_bytes, revision, RevisionConflict, safe_name

MODES = {"red","black","controversy","favorite","midseason-change","bgm-deviation"}
POSTPROCESS_SLOTS = ("background","logo","decoration")
MIME_TYPES = {".png":"image/png",".jpg":"image/jpeg",".webp":"image/webp",
              ".gif":"image/gif",".avif":"image/avif"}
WRITE_LOCK = threading.Lock()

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
    extension = image_extension(data,MIME_TYPES)
    mime = MIME_TYPES[extension]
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

def valid_visual_id(value):
    if not isinstance(value,str) or value != value.strip() or safe_name(value) != value:
        raise ValueError("视觉方案标识无效。")
    return value

def save_state(root,mode,project,expected_revision):
    if project.get("mode") != mode or not isinstance(project.get("items"),list):
        raise ValueError("海报榜单数据无效。")
    with WRITE_LOCK:
        if revision(load_state(root,mode)) not in (expected_revision,revision(project)):
            raise RevisionConflict("榜单已在其他页面修改，请保留当前编辑内容后刷新。")
        visuals = {v["visualId"] for v in load_visuals(root)}
        for item in project["items"]:
            if not isinstance(item,dict) or any(key in item for key in ("imageAsset","imageName","imageUrl","crop","brightness")):
                raise ValueError("海报条目应仅引用视觉方案。")
            visual_id = item.get("visualId","")
            if not isinstance(visual_id,str) or (visual_id and valid_visual_id(visual_id) not in visuals):
                raise ValueError("海报引用的视觉方案无效或不存在。")
        write_json(state_path(root,mode),project)
        return revision(project)

def load_visuals(root):
    path = root / ".local" / "poster-visuals.json"
    if not path.exists():
        return []
    value = read_json(path)
    if not isinstance(value,list):
        raise ValueError("视觉方案库格式无效。")
    seen = set()
    for visual in value:
        validate_visual(root,visual)
        if visual["visualId"] in seen:
            raise ValueError("视觉方案标识重复。")
        seen.add(visual["visualId"])
    return value

def validate_visual(root,visual):
    if not isinstance(visual,dict):
        raise ValueError("视觉方案无效。")
    valid_visual_id(visual.get("visualId"))
    asset = visual.get("asset")
    if not isinstance(asset,dict) or not isinstance(asset.get("assetId"),str):
        raise ValueError("视觉方案素材无效。")
    return asset_path(root,asset["assetId"])

def save_visual(root,visual_id,visual,expected_revision):
    if not isinstance(visual,dict) or visual.get("visualId") != valid_visual_id(visual_id):
        raise ValueError("视觉方案标识无效。")
    path = validate_visual(root,visual)
    with WRITE_LOCK:
        visuals = load_visuals(root)
        index = next((i for i,v in enumerate(visuals) if v["visualId"] == visual_id),None)
        previous = visuals[index] if index is not None else None
        if revision(previous) not in (expected_revision,revision(visual)):
            raise RevisionConflict("视觉方案已在其他页面修改，请保留当前编辑内容后刷新。")
        if (previous is None or previous["asset"]["assetId"] != visual["asset"]["assetId"]) and not path.is_file():
            raise ValueError("视觉方案素材不存在。")
        if index is None:
            visuals.append(visual)
        else:
            visuals[index] = visual
        write_json(root / ".local" / "poster-visuals.json",visuals)
        return revision(visual)

def postprocess_path(root):
    return root / ".local" / "poster-postprocess.json"

def validate_postprocess(root,state):
    if not isinstance(state,dict):
        raise ValueError("海报后处理配置无效。")
    header_color = state.get("headerBackgroundColor","#000000")
    if not isinstance(header_color,str) or not re.fullmatch(r"#[0-9a-fA-F]{6}",header_color):
        raise ValueError("标题栏背景色格式无效。")
    paths = {}
    for slot in POSTPROCESS_SLOTS:
        layer = state.get(slot)
        if layer is None:
            continue
        if not isinstance(layer,dict):
            raise ValueError("海报后处理图层配置无效。")
        asset = layer.get("asset")
        if asset is not None:
            if not isinstance(asset,dict) or not isinstance(asset.get("assetId"),str):
                raise ValueError("海报后处理素材引用无效。")
            paths[asset["assetId"]] = asset_path(root,asset["assetId"])
    footnotes = state.get("footnotes",{})
    if not isinstance(footnotes,dict):
        raise ValueError("海报后处理脚注配置无效。")
    for mode,entry in footnotes.items():
        safe_mode(mode)
        if not isinstance(entry,dict) or not isinstance(entry.get("usePreset",True),bool) or not isinstance(entry.get("customText",""),str):
            raise ValueError("海报后处理脚注内容无效。")
    return paths

def postprocess_asset_ids(state):
    if not isinstance(state,dict):
        return set()
    used = set()
    for slot in POSTPROCESS_SLOTS:
        layer = state.get(slot)
        asset = layer.get("asset") if isinstance(layer,dict) else None
        if isinstance(asset,dict) and isinstance(asset.get("assetId"),str):
            used.add(asset["assetId"])
    return used

def load_postprocess(root):
    path = postprocess_path(root)
    if not path.exists():
        return None
    state = read_json(path)
    validate_postprocess(root,state)
    return state

def save_postprocess(root,state,expected_revision):
    paths = validate_postprocess(root,state)
    with WRITE_LOCK:
        previous = load_postprocess(root)
        if revision(previous) not in (expected_revision,revision(state)):
            raise RevisionConflict("海报后处理配置已在其他页面修改，请保留当前编辑内容后刷新。")
        previous_assets = postprocess_asset_ids(previous)
        for asset_id,path in paths.items():
            if asset_id not in previous_assets and not path.is_file():
                raise ValueError("海报后处理素材不存在。")
        write_json(postprocess_path(root),state)
        return revision(state)

def collect_unused_assets(root):
    directory = root / ".local" / "poster-assets"
    has_visuals = (root / ".local" / "poster-visuals.json").is_file()
    has_postprocess = postprocess_path(root).is_file()
    if not directory.is_dir() or (not has_visuals and not has_postprocess):
        return
    try:
        used = {v["asset"]["assetId"] for v in load_visuals(root)} if has_visuals else set()
        if has_postprocess:
            used.update(postprocess_asset_ids(load_postprocess(root)))
        for asset in directory.iterdir():
            if asset.is_symlink() or not asset.is_file():
                continue
            try:
                asset_path(root,asset.name)
            except ValueError:
                continue
            if asset.name not in used:
                asset.unlink()
    except (ValueError,OSError):
        logging.getLogger(__name__).warning("跳过无法安全清理的海报素材目录",exc_info=True)
