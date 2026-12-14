"""Small shared helpers for local file persistence."""
import hashlib
import json
import os
import pathlib
import re
import tempfile

class RevisionConflict(ValueError):
    """A different page has already saved a newer version."""

def revision(value):
    if value is None:
        return None
    return hashlib.sha256(json.dumps(value,sort_keys=True,ensure_ascii=False,
                                     separators=(",",":"),allow_nan=False).encode("utf-8")).hexdigest()

def safe_name(value):
    value = str(value or "").strip()
    if value in (".", "..") or not re.fullmatch(r"[a-zA-Z0-9._-]{1,120}", value):
        raise ValueError("本地项目标识无效。")
    return value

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

def write_bytes(path,data):
    path.parent.mkdir(parents=True,exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as stream:
            temporary = pathlib.Path(stream.name)
            stream.write(data)
        os.replace(temporary,path)
    finally:
        if temporary:
            temporary.unlink(missing_ok=True)
