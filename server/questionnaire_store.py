"""Questionnaire JSON and immutable image files. No browser-side asset database."""
import hashlib
import re
from local_store import safe_name, read_json, write_json, write_bytes

IMAGE_TYPES = {"image/png":".png","image/jpeg":".jpg","image/jpg":".jpg","image/webp":".webp",
               "image/gif":".gif","image/avif":".avif","image/bmp":".bmp",
               "image/x-icon":".ico","image/vnd.microsoft.icon":".ico"}
EXTENSIONS = set(IMAGE_TYPES.values())

def project_path(root,project_id):
    return root / ".local" / "questionnaire-projects" / (safe_name(project_id)+".json")

def asset_path(root,project_id,asset_id):
    if not re.fullmatch(r"[a-f0-9]{64}\.[a-z]+",asset_id) or "."+asset_id.rsplit(".",1)[1] not in EXTENSIONS:
        raise ValueError("图片标识无效。")
    base = root / ".local" / "questionnaire-assets" / safe_name(project_id)
    path = base / asset_id
    if not path.resolve().is_relative_to(base.resolve()):
        raise ValueError("图片路径无效。")
    return path

def load_project(root,project_id):
    path = project_path(root,project_id)
    if not path.exists():
        return None
    value = read_json(path)
    if not isinstance(value,dict) or value.get("id") != project_id or not isinstance(value.get("entries"),list):
        raise ValueError("问卷存档格式无效。")
    return value

def references(project):
    if not project:
        return set()
    return {entry[field] for entry in project["entries"]
            for field in ("visualAssetId","infoCardAssetId") if entry.get(field)}

def save_project(root,project_id,project):
    if project.get("id") != project_id or not isinstance(project.get("entries"),list):
        raise ValueError("问卷标识或条目无效。")
    old = load_project(root,project_id)
    current = references(project)
    for asset_id in current:
        if not asset_path(root,project_id,asset_id).is_file():
            raise ValueError("问卷引用了不存在的图片。")
    write_json(project_path(root,project_id),project)
    for asset_id in references(old)-current:
        asset_path(root,project_id,asset_id).unlink(missing_ok=True)

def save_asset(root,project_id,content_type,data):
    extension = IMAGE_TYPES.get(content_type.split(";",1)[0].strip().lower())
    if not extension or not data:
        raise ValueError("请选择受支持的非空图片文件。")
    asset_id = hashlib.sha256(data).hexdigest()+extension
    path = asset_path(root,project_id,asset_id)
    if not path.is_file():
        write_bytes(path,data)
    return {"id":asset_id,"filename":asset_id,
            "url":f"/api/questionnaire/projects/{safe_name(project_id)}/assets/{asset_id}",
            "relativePath":path.relative_to(root).as_posix()}
