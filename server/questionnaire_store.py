"""Questionnaire JSON and immutable image files. No browser-side asset database."""
import hashlib
import re
import threading
import logging
from image_format import image_extension, EXTENSIONS as IMAGE_EXTENSIONS
from local_store import safe_name, read_json, write_json, write_bytes, revision, RevisionConflict

EXTENSIONS = set(IMAGE_EXTENSIONS.values())
WRITE_LOCK = threading.Lock()

def valid_project_id(value):
    name = safe_name(value)
    if value != name or name != name.lower():
        raise ValueError("问卷项目标识必须使用小写字符。")
    return name

def project_path(root,project_id):
    return root / ".local" / "questionnaire-projects" / (valid_project_id(project_id)+".json")

def asset_path(root,project_id,asset_id):
    if not re.fullmatch(r"[a-f0-9]{64}\.[a-z]+",asset_id) or "."+asset_id.rsplit(".",1)[1] not in EXTENSIONS:
        raise ValueError("图片标识无效。")
    base = root / ".local" / "questionnaire-assets" / valid_project_id(project_id)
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
    result = set()
    for entry in project["entries"]:
        if not isinstance(entry,dict):
            raise ValueError("问卷条目无效。")
        for field in ("visualAssetId","infoCardAssetId","selectedAssetId"):
            value = entry.get(field,"")
            if not isinstance(value,str):
                raise ValueError("图片引用无效。")
            if value:
                result.add(value)
    return result

def save_project(root,project_id,project,expected_revision):
    if project.get("id") != project_id or not isinstance(project.get("entries"),list):
        raise ValueError("问卷标识或条目无效。")
    with WRITE_LOCK:
        old = load_project(root,project_id)
        if revision(old) not in (expected_revision,revision(project)):
            raise RevisionConflict("问卷已在其他页面修改，请保留需要的编辑内容后刷新页面。")
        for asset_id in references(project):
            if not asset_path(root,project_id,asset_id).is_file():
                raise ValueError("问卷引用了不存在的图片。")
        write_json(project_path(root,project_id),project)
        return revision(project)

def collect_unused_assets(root):
    """Run only before serving requests; never reclaim an in-flight upload."""
    directory = root / ".local" / "questionnaire-assets"
    if not directory.is_dir():
        return
    for folder in directory.iterdir():
        if not folder.is_dir() or folder.is_symlink():
            continue
        try:
            project = load_project(root,folder.name)
            used = references(project)
            for asset in folder.iterdir():
                if asset.is_symlink() or not asset.is_file():
                    continue
                try:
                    asset_path(root,folder.name,asset.name)
                except ValueError:
                    continue
                if asset.name not in used:
                    asset.unlink()
        except (ValueError,OSError):
            logging.getLogger(__name__).warning("跳过无法安全清理的问卷素材目录：%s",folder,exc_info=True)

def save_asset(root,project_id,content_type,data):
    extension = image_extension(data)
    asset_id = hashlib.sha256(data).hexdigest()+extension
    path = asset_path(root,project_id,asset_id)
    if not path.is_file():
        write_bytes(path,data)
    return {"id":asset_id,"filename":asset_id,
            "url":f"/api/questionnaire/projects/{valid_project_id(project_id)}/assets/{asset_id}",
            "relativePath":path.relative_to(root).as_posix()}
