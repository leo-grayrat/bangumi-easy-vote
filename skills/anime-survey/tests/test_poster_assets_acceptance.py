"""Double-blind acceptance & regression tests for seasonal poster asset workflow (Issue #75).

Designed strictly from Issue #75 and original-vision.md (Part 5) against the unmodified
master baseline. Does not hardcode private script filenames, subcommand names, or flag
names; instead discovers newly added poster asset scripts under skills/anime-survey/scripts/
and introspects their CLI schemas and offline behavior dynamically.
"""

from __future__ import annotations

import argparse
import contextlib
import io
import json
import re
import runpy
import sys
import tempfile
import unittest
import urllib.parse
import urllib.request
from dataclasses import dataclass
from importlib import util as importlib_util
from pathlib import Path
from typing import Any
from unittest.mock import patch

from PIL import Image, ImageChops, ImageDraw

SKILL_DIR = Path(__file__).resolve().parents[1]
SCRIPTS_DIR = SKILL_DIR / "scripts"
EXAMPLES_DIR = SKILL_DIR / "examples"

BASELINE_SCRIPTS = {
    "bangumi.py",
    "comment_stats.py",
    "distribution.py",
    "rankings.mjs",
    "survey_stats.py",
    "fetch_bangumi.py",
    "parse_anime_names.py",
}
BASELINE_EXAMPLES = {
    "poster-red.json",
    "ranking-config.json",
    "survey.json",
}

_MODULE_CACHE: dict[Path, Any] = {}
_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
_CJK_RE = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]")


class _CapturedParser(Exception):
    def __init__(self, parser: argparse.ArgumentParser) -> None:
        super().__init__("captured parser")
        self.parser = parser


@dataclass
class CommandSpec:
    script: Path
    module: Any
    subcommand: str | None
    parser: argparse.ArgumentParser
    help_text: str
    actions: list[argparse.Action]

    @property
    def label(self) -> str:
        return f"{self.script.name} {self.subcommand}" if self.subcommand else self.script.name


@dataclass
class RunResult:
    returncode: int
    stdout: str
    stderr: str
    drawn_calls: list[tuple[str, Any]]


def discover_asset_scripts() -> list[Path]:
    """Discover newly added Python scripts for poster asset workflow."""
    found: list[Path] = []
    seen: set[Path] = set()

    if SCRIPTS_DIR.is_dir():
        for path in sorted(SCRIPTS_DIR.glob("*.py")):
            if path.name in BASELINE_SCRIPTS or path.name.startswith("_"):
                continue
            resolved = path.resolve()
            if resolved not in seen:
                seen.add(resolved)
                found.append(resolved)

    for doc_path in (SKILL_DIR / "SKILL.md", SCRIPTS_DIR / "README.md"):
        if not doc_path.is_file():
            continue
        text = doc_path.read_text(encoding="utf-8")
        for match in re.finditer(r"scripts/([A-Za-z0-9_-]+\.py)", text):
            name = match.group(1)
            if name in BASELINE_SCRIPTS:
                continue
            candidate = (SCRIPTS_DIR / name).resolve()
            if candidate.is_file() and candidate not in seen:
                seen.add(candidate)
                found.append(candidate)

    return found


def load_script_module(script_path: Path) -> Any:
    resolved = script_path.resolve()
    if resolved in _MODULE_CACHE:
        return _MODULE_CACHE[resolved]
    scripts_str = str(SCRIPTS_DIR.resolve())
    if scripts_str not in sys.path:
        sys.path.insert(0, scripts_str)
    spec = importlib_util.spec_from_file_location(f"_poster_asset_mod_{resolved.stem}", resolved)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"无法加载脚本模块: {resolved}")
    module = importlib_util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    _MODULE_CACHE[resolved] = module
    return module


def _capture_root_parser(script_path: Path, module: Any) -> argparse.ArgumentParser | None:
    for fn_name in ("build_parser", "create_parser", "make_parser", "get_parser", "arg_parser"):
        fn = getattr(module, fn_name, None)
        if callable(fn):
            try:
                parser = fn()
                if isinstance(parser, argparse.ArgumentParser):
                    return parser
            except TypeError:
                pass

    orig_parse_args = argparse.ArgumentParser.parse_args

    def _spy_parse_args(self: argparse.ArgumentParser, args=None, namespace=None):
        raise _CapturedParser(self)

    with (
        patch.object(argparse.ArgumentParser, "parse_args", _spy_parse_args),
        patch.object(sys, "argv", [str(script_path), "--help"]),
        contextlib.redirect_stdout(io.StringIO()),
        contextlib.redirect_stderr(io.StringIO()),
    ):
        main_fn = getattr(module, "main", None)
        try:
            if callable(main_fn):
                try:
                    main_fn(["--help"])
                except TypeError:
                    main_fn()
            else:
                runpy.run_path(str(script_path), run_name="__main__")
        except _CapturedParser as cap:
            return cap.parser
        except SystemExit:
            pass
    return None


def extract_command_specs(scripts: list[Path]) -> list[CommandSpec]:
    specs: list[CommandSpec] = []
    for script in scripts:
        module = load_script_module(script)
        root = _capture_root_parser(script, module)
        if root is None:
            continue
        subparsers_actions = [
            a for a in root._actions if isinstance(a, argparse._SubParsersAction)
        ]
        if subparsers_actions:
            seen_parsers: set[int] = set()
            for sp_action in subparsers_actions:
                for name, subparser in sp_action.choices.items():
                    if id(subparser) in seen_parsers:
                        continue
                    seen_parsers.add(id(subparser))
                    specs.append(
                        CommandSpec(
                            script=script,
                            module=module,
                            subcommand=name,
                            parser=subparser,
                            help_text=subparser.format_help(),
                            actions=list(subparser._actions),
                        )
                    )
        else:
            specs.append(
                CommandSpec(
                    script=script,
                    module=module,
                    subcommand=None,
                    parser=root,
                    help_text=root.format_help(),
                    actions=list(root._actions),
                )
            )
    return specs


def _action_blob(action: argparse.Action) -> str:
    parts = list(action.option_strings)
    if action.dest:
        parts.append(action.dest)
    if action.metavar:
        parts.append(str(action.metavar))
    if action.help and action.help is not argparse.SUPPRESS:
        parts.append(str(action.help))
    return " ".join(parts).lower()


def find_command(
    specs: list[CommandSpec],
    positive: tuple[str, ...],
    negative: tuple[str, ...] = (),
    option_hints: tuple[str, ...] = (),
) -> CommandSpec | None:
    best: tuple[int, CommandSpec] | None = None
    for spec in specs:
        name = (spec.subcommand or spec.script.stem).lower()
        help_l = spec.help_text.lower()
        score = 0
        for kw in positive:
            kw_l = kw.lower()
            if name == kw_l:
                score += 20
            elif kw_l in name:
                score += 12
            elif kw_l in help_l:
                score += 4
        for kw in option_hints:
            if kw.lower() in help_l:
                score += 3
        for kw in negative:
            kw_l = kw.lower()
            if kw_l in name:
                score -= 15
            elif kw_l in help_l:
                score -= 2
        if score > 0 and (best is None or score > best[0]):
            best = (score, spec)
    return best[1] if best else None


def find_action(
    spec: CommandSpec,
    keywords: tuple[str, ...],
    *,
    flag_only: bool = False,
    positional_only: bool = False,
    exclude: tuple[str, ...] = (),
) -> argparse.Action | None:
    best: tuple[int, argparse.Action] | None = None
    for action in spec.actions:
        if isinstance(action, (argparse._HelpAction, argparse._VersionAction)):
            continue
        is_opt = bool(action.option_strings)
        if flag_only and not is_opt:
            continue
        if positional_only and is_opt:
            continue
        blob = _action_blob(action)
        if any(ex.lower() in blob for ex in exclude):
            continue
        opts_l = " ".join(action.option_strings).lower()
        dest_l = (action.dest or "").lower()
        score = 0
        for kw in keywords:
            kw_l = kw.lower()
            if any(o.lstrip("-").lower() == kw_l for o in action.option_strings) or dest_l == kw_l:
                score += 20
            elif kw_l in opts_l or kw_l in dest_l:
                score += 10
            elif kw_l in blob:
                score += 3
        if score > 0 and (best is None or score > best[0]):
            best = (score, action)
    return best[1] if best else None


def prefer_long_flag(action: argparse.Action) -> str:
    longs = [o for o in action.option_strings if o.startswith("--")]
    return longs[0] if longs else action.option_strings[0]


def is_store_true(action: argparse.Action) -> bool:
    return isinstance(action, argparse._StoreTrueAction) or action.nargs == 0 and action.const is True


def is_store_false(action: argparse.Action) -> bool:
    return isinstance(action, argparse._StoreFalseAction) or action.nargs == 0 and action.const is False


def is_multi_value(action: argparse.Action) -> bool:
    return action.nargs in ("+", "*") or isinstance(action, argparse._AppendAction)


def append_action_args(argv: list[str], action: argparse.Action, values: list[str] | str) -> None:
    vals = [values] if isinstance(values, str) else list(values)
    if not action.option_strings:
        argv.extend(vals)
        return
    flag = prefer_long_flag(action)
    if isinstance(action, argparse._AppendAction):
        for v in vals:
            argv.extend([flag, v])
    elif action.nargs in ("+", "*"):
        argv.append(flag)
        argv.extend(vals)
    elif action.nargs == 0:
        argv.append(flag)
    else:
        argv.extend([flag, vals[0]])


def run_command_spec(
    spec: CommandSpec,
    args: list[str],
    *,
    mock_urlopen=None,
    spy_draw: bool = False,
) -> RunResult:
    full_argv = [str(spec.script)]
    if spec.subcommand:
        full_argv.append(spec.subcommand)
    full_argv.extend(args)

    out_buf = io.StringIO()
    err_buf = io.StringIO()
    drawn_calls: list[tuple[str, Any]] = []
    returncode = 0

    with contextlib.ExitStack() as stack:
        stack.enter_context(patch.object(sys, "argv", full_argv))
        stack.enter_context(contextlib.redirect_stdout(out_buf))
        stack.enter_context(contextlib.redirect_stderr(err_buf))

        if mock_urlopen is not None:
            stack.enter_context(patch.object(urllib.request, "urlopen", side_effect=mock_urlopen))
            stack.enter_context(
                patch.object(
                    urllib.request.OpenerDirector,
                    "open",
                    side_effect=lambda _self, req, *a, **kw: mock_urlopen(req, *a, **kw),
                )
            )
            if hasattr(spec.module, "urlopen"):
                stack.enter_context(patch.object(spec.module, "urlopen", side_effect=mock_urlopen))
            if "requests" in sys.modules:
                req_mod = sys.modules["requests"]
                if hasattr(req_mod, "sessions"):
                    stack.enter_context(
                        patch.object(
                            req_mod.sessions.Session,
                            "request",
                            side_effect=lambda _self, method, url, *a, **kw: _wrap_requests_response(
                                mock_urlopen(url)
                            ),
                        )
                    )

        if spy_draw:
            orig_text = ImageDraw.ImageDraw.text
            orig_ml = ImageDraw.ImageDraw.multiline_text

            def _spied_text(self, xy, text, *a, **kw):
                font = kw.get("font")
                if font is None and len(a) >= 2:
                    font = a[1]
                drawn_calls.append((str(text), font or self.getfont()))
                return orig_text(self, xy, text, *a, **kw)

            def _spied_ml(self, xy, text, *a, **kw):
                font = kw.get("font")
                if font is None and len(a) >= 2:
                    font = a[1]
                drawn_calls.append((str(text), font or self.getfont()))
                return orig_ml(self, xy, text, *a, **kw)

            stack.enter_context(patch.object(ImageDraw.ImageDraw, "text", _spied_text))
            stack.enter_context(patch.object(ImageDraw.ImageDraw, "multiline_text", _spied_ml))

        main_fn = getattr(spec.module, "main", None)
        try:
            if callable(main_fn):
                try:
                    main_fn(full_argv[1:])
                except TypeError:
                    main_fn()
            else:
                runpy.run_path(str(spec.script), run_name="__main__")
        except SystemExit as exc:
            if exc.code is None:
                returncode = 0
            elif isinstance(exc.code, int):
                returncode = exc.code
            else:
                returncode = 1
                err_buf.write(str(exc.code))

    return RunResult(
        returncode=returncode,
        stdout=out_buf.getvalue(),
        stderr=err_buf.getvalue(),
        drawn_calls=drawn_calls,
    )


class _MockHTTPResponse:
    def __init__(self, body: bytes, content_type: str = "application/json", status: int = 200):
        self._buf = io.BytesIO(body)
        self.status = status
        self.headers = {"Content-Type": content_type}

    def read(self, n: int = -1) -> bytes:
        return self._buf.read(n)

    def getcode(self) -> int:
        return self.status

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self._buf.close()
        return False


def _wrap_requests_response(mock_resp: _MockHTTPResponse):
    raw = mock_resp.read()

    class _ReqResp:
        status_code = mock_resp.status
        content = raw
        text = raw.decode("utf-8", errors="replace")
        headers = mock_resp.headers

        def json(self):
            return json.loads(raw.decode("utf-8"))

        def raise_for_status(self):
            if self.status_code >= 400:
                raise RuntimeError(f"HTTP {self.status_code}")

    return _ReqResp()


def make_png_bytes(size: tuple[int, int], rgb: tuple[int, int, int], fmt: str = "PNG") -> bytes:
    img = Image.new("RGB", size, rgb)
    buf = io.BytesIO()
    img.save(buf, format=fmt)
    return buf.getvalue()


def make_mock_booru_urlopen(requested_urls: list[str]):
    """Offline URL-aware HTTP mock returning 4 synthetic candidates across booru/Pixiv schemas."""
    candidates = [
        {
            "id": 9101,
            "pixiv_id": 11111111,
            "width": 3200,
            "height": 2100,
            "image_width": 3200,
            "image_height": 2100,
            "score": 180,
            "fav_count": 420,
            "rating": "g",
            "artist": "秋月绘师_夕凪",
            "owner": "秋月绘师_夕凪",
            "author": "秋月绘师_夕凪",
            "tag_string_artist": "秋月绘师_夕凪",
            "tags": "autumn sunset sky clouds scenery maple_leaf no_humans",
            "tag_string": "autumn sunset sky clouds scenery maple_leaf no_humans",
            "source": "https://www.pixiv.net/artworks/11111111",
            "file_url": "https://mock.local/img/11111111_full.png",
            "large_file_url": "https://mock.local/img/11111111_sample.png",
            "sample_url": "https://mock.local/img/11111111_sample.png",
            "preview_url": "https://mock.local/img/11111111_thumb.png",
            "preview_file_url": "https://mock.local/img/11111111_thumb.png",
            "directory": "111",
            "image": "11111111.png",
            "hash": "hash11111111",
            "_rgb": (230, 125, 45),
        },
        {
            "id": 9102,
            "pixiv_id": 22222222,
            "width": 2400,
            "height": 1600,
            "image_width": 2400,
            "image_height": 1600,
            "score": 150,
            "fav_count": 300,
            "rating": "g",
            "artist": "lowres_artist",
            "owner": "lowres_artist",
            "author": "lowres_artist",
            "tag_string_artist": "lowres_artist",
            "tags": "autumn sky scenery clouds no_humans",
            "tag_string": "autumn sky scenery clouds no_humans",
            "source": "https://www.pixiv.net/artworks/22222222",
            "file_url": "https://mock.local/img/22222222_full.png",
            "large_file_url": "https://mock.local/img/22222222_sample.png",
            "sample_url": "https://mock.local/img/22222222_sample.png",
            "preview_url": "https://mock.local/img/22222222_thumb.png",
            "preview_file_url": "https://mock.local/img/22222222_thumb.png",
            "directory": "222",
            "image": "22222222.png",
            "hash": "hash22222222",
            "_rgb": (100, 100, 100),
        },
        {
            "id": 9103,
            "pixiv_id": 33333333,
            "width": 3500,
            "height": 2400,
            "image_width": 3500,
            "image_height": 2400,
            "score": 210,
            "fav_count": 500,
            "rating": "g",
            "artist": "ai_gen_artist",
            "owner": "ai_gen_artist",
            "author": "ai_gen_artist",
            "tag_string_artist": "ai_gen_artist",
            "tags": "autumn sky scenery ai-generated no_humans",
            "tag_string": "autumn sky scenery ai-generated no_humans",
            "source": "https://www.pixiv.net/artworks/33333333",
            "file_url": "https://mock.local/img/33333333_full.png",
            "large_file_url": "https://mock.local/img/33333333_sample.png",
            "sample_url": "https://mock.local/img/33333333_sample.png",
            "preview_url": "https://mock.local/img/33333333_thumb.png",
            "preview_file_url": "https://mock.local/img/33333333_thumb.png",
            "directory": "333",
            "image": "33333333.png",
            "hash": "hash33333333",
            "_rgb": (180, 40, 180),
        },
        {
            "id": 9104,
            "pixiv_id": 44444444,
            "width": 3500,
            "height": 2400,
            "image_width": 3500,
            "image_height": 2400,
            "score": 190,
            "fav_count": 410,
            "rating": "g",
            "artist": "ai_assist_artist",
            "owner": "ai_assist_artist",
            "author": "ai_assist_artist",
            "tag_string_artist": "ai_assist_artist",
            "tags": "autumn sky scenery ai-assisted no_humans",
            "tag_string": "autumn sky scenery ai-assisted no_humans",
            "source": "https://www.pixiv.net/artworks/44444444",
            "file_url": "https://mock.local/img/44444444_full.png",
            "large_file_url": "https://mock.local/img/44444444_sample.png",
            "sample_url": "https://mock.local/img/44444444_sample.png",
            "preview_url": "https://mock.local/img/44444444_thumb.png",
            "preview_file_url": "https://mock.local/img/44444444_thumb.png",
            "directory": "444",
            "image": "44444444.png",
            "hash": "hash44444444",
            "_rgb": (40, 180, 180),
        },
    ]

    public_items = [{k: v for k, v in c.items() if not k.startswith("_")} for c in candidates]
    rgb_by_pid = {str(c["pixiv_id"]): c["_rgb"] for c in candidates}

    def _mock_open(req, *a, **kw):
        url = req.full_url if hasattr(req, "full_url") else str(req)
        requested_urls.append(url)
        lower = url.lower()

        if any(ext in lower for ext in (".png", ".jpg", ".jpeg", ".webp")) or "/img/" in lower or "thumbnail" in lower:
            rgb = (120, 140, 160)
            for pid, col in rgb_by_pid.items():
                if pid in url:
                    rgb = col
                    break
            fmt = "JPEG" if (".jpg" in lower or ".jpeg" in lower) else "PNG"
            ctype = "image/jpeg" if fmt == "JPEG" else "image/png"
            return _MockHTTPResponse(make_png_bytes((320, 210), rgb, fmt=fmt), content_type=ctype)

        if "pixiv.net" in lower:
            pixiv_rows = [
                {
                    "id": str(c["pixiv_id"]),
                    "title": f"Autumn Scenery {c['pixiv_id']}",
                    "userName": c["artist"],
                    "user": {"name": c["artist"]},
                    "width": c["width"],
                    "height": c["height"],
                    "tags": c["tags"].split(),
                    "aiType": 2 if "ai-generated" in c["tags"] else 1,
                    "illust_ai_type": 2 if "ai-generated" in c["tags"] else 1,
                    "url": c["preview_url"],
                    "image_urls": {"medium": c["preview_url"], "large": c["sample_url"]},
                }
                for c in candidates
            ]
            payload = {
                "error": False,
                "body": {"illustManga": {"data": pixiv_rows}},
                "illusts": pixiv_rows,
            }
            return _MockHTTPResponse(json.dumps(payload, ensure_ascii=False).encode("utf-8"))

        if "gelbooru" in lower and "json=1" in lower:
            payload = {"@attributes": {"count": len(public_items)}, "post": public_items}
            return _MockHTTPResponse(json.dumps(payload, ensure_ascii=False).encode("utf-8"))

        if ("safebooru.org" in lower or "gelbooru" in lower) and "json=1" not in lower:
            rows = []
            for c in public_items:
                attrs = " ".join(f'{k}="{v}"' for k, v in c.items())
                rows.append(f"  <post {attrs} />")
            xml = f'<?xml version="1.0" encoding="UTF-8"?>\n<posts count="{len(rows)}" offset="0">\n' + "\n".join(rows) + "\n</posts>"
            return _MockHTTPResponse(xml.encode("utf-8"), content_type="application/xml")

        return _MockHTTPResponse(json.dumps(public_items, ensure_ascii=False).encode("utf-8"))

    return _mock_open


def make_transparent_board_png(
    path: Path,
    width: int = 1200,
    height: int = 1800,
    header_accent: tuple[int, int, int] = (235, 235, 240),
) -> Path:
    """Create a realistic 1200x1800 RGBA ranking overlay with 10px gaps & 150px bottom bar."""
    img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    # Opaque top header (y=0..146)
    draw.rectangle((0, 0, width - 1, 145), fill=(35, 42, 54, 255))
    # Top-left logo block marker (0..344, 0..146)
    draw.rectangle((0, 0, 343, 145), fill=(255, 102, 113, 255))
    # Top-right subtitle/column header area (for collision checks)
    draw.rectangle((660, 24, 1150, 128), fill=(*header_accent, 255))
    # 10 opaque ranking rows (136px tall) with 10px transparent gaps between rows
    y = 160
    for _ in range(10):
        row_bottom = min(y + 135, height - 151)
        if y >= height - 150:
            break
        draw.rectangle((18, y, width - 19, row_bottom), fill=(28, 30, 38, 255))
        y += 146  # 136px row + 10px transparent gap
    # Bottom 150px (y=1650..1800) stays fully transparent (alpha=0)
    img.save(path, format="PNG")
    return path


def make_candidate_scene_image(
    path: Path,
    size: tuple[int, int] = (3000, 2000),
    scene_rgb: tuple[int, int, int] = (235, 120, 45),
) -> Path:
    """Create a high-res illustration with a dark left-side character and vivid landscape corner."""
    w, h = size
    img = Image.new("RGB", (w, h), scene_rgb)
    draw = ImageDraw.Draw(img)
    # Simulated character silhouette on the left-middle (to be pushed out when cropping right corner)
    draw.rectangle((int(w * 0.12), int(h * 0.22), int(w * 0.36), int(h * 0.96)), fill=(32, 30, 36))
    img.save(path, format="PNG")
    return path


def make_multi_decor_transparent_png(path: Path) -> Path:
    """Create an 800x600 RGBA image with 3 separated hand-drawn-like opaque pieces."""
    img = Image.new("RGBA", (800, 600), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.ellipse((60, 60, 200, 200), fill=(210, 55, 45, 255))     # Crimson leaf
    draw.ellipse((480, 70, 650, 230), fill=(235, 165, 35, 255))   # Golden amber leaf
    draw.ellipse((260, 360, 440, 520), fill=(65, 150, 75, 255))   # Olive leaf
    img.save(path, format="PNG")
    return path


def make_multi_decor_white_bg_image(path: Path, fmt: str = "PNG") -> Path:
    """Create an 800x600 opaque white-background RGB image with 3 separated colored pieces."""
    img = Image.new("RGB", (800, 600), (255, 255, 255))
    draw = ImageDraw.Draw(img)
    draw.ellipse((60, 60, 200, 200), fill=(210, 55, 45))          # Crimson
    draw.ellipse((480, 70, 650, 230), fill=(235, 165, 35))        # Amber
    draw.ellipse((260, 360, 440, 520), fill=(45, 130, 165))       # Teal
    save_kwargs = {"quality": 95} if fmt == "JPEG" else {}
    img.save(path, format=fmt, **save_kwargs)
    return path


def make_solid_decor_png(
    path: Path,
    size: tuple[int, int] = (100, 100),
    rgb: tuple[int, int, int] = (245, 20, 20),
    margin: int = 0,
) -> Path:
    img = Image.new("RGBA", size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.rectangle((margin, margin, size[0] - 1 - margin, size[1] - 1 - margin), fill=(*rgb, 255))
    img.save(path, format="PNG")
    return path


def make_autumn_bg_image(path: Path, size: tuple[int, int] = (2800, 1900)) -> Path:
    w, h = size
    img = Image.new("RGB", (w, h), (78, 107, 138))  # #4E6B8A twilight steel blue upper sky
    draw = ImageDraw.Draw(img)
    draw.rectangle((0, int(h * 0.42), w - 1, int(h * 0.74)), fill=(217, 120, 59))  # #D9783B persimmon
    draw.rectangle((0, int(h * 0.74), w - 1, h - 1), fill=(61, 90, 69))            # #3D5A45 foliage
    img.save(path, format="PNG")
    return path


def count_matching_pixels(
    img: Image.Image,
    target_rgb: tuple[int, int, int],
    tol: int = 40,
    min_alpha: int = 128,
) -> int:
    rgba = img.convert("RGBA")
    tr, tg, tb = target_rgb
    # Downsample very large images slightly only if needed; exact scan for standard sizes
    data = rgba.getdata()
    hits = 0
    for r, g, b, a in data:
        if a >= min_alpha and abs(r - tr) <= tol and abs(g - tg) <= tol and abs(b - tb) <= tol:
            hits += 1
    return hits


def find_color_bbox(
    img: Image.Image,
    target_rgb: tuple[int, int, int],
    tol: int = 35,
) -> tuple[int, int, int, int] | None:
    rgb = img.convert("RGB")
    w, h = rgb.size
    tr, tg, tb = target_rgb
    pix = rgb.load()
    min_x, min_y = w, h
    max_x, max_y = -1, -1
    for y in range(h):
        for x in range(w):
            r, g, b = pix[x, y]
            if abs(r - tr) <= tol and abs(g - tg) <= tol and abs(b - tb) <= tol:
                if x < min_x:
                    min_x = x
                if y < min_y:
                    min_y = y
                if x > max_x:
                    max_x = x
                if y > max_y:
                    max_y = y
    if max_x < 0:
        return None
    return (min_x, min_y, max_x, max_y)


def font_renders_distinct_cjk(font: Any, ch1: str = "秋", ch2: str = "月") -> bool:
    """Verify a Pillow font genuinely renders distinct, non-blank, non-'?' glyphs for CJK."""
    def _render(ch: str) -> Image.Image:
        canvas = Image.new("L", (64, 64), 0)
        d = ImageDraw.Draw(canvas)
        d.text((8, 8), ch, fill=255, font=font)
        return canvas

    try:
        im1 = _render(ch1)
        im2 = _render(ch2)
        im_q = _render("?")
    except Exception:
        return False

    if im1.getbbox() is None or im2.getbbox() is None:
        return False
    diff_12 = ImageChops.difference(im1, im2).getbbox()
    diff_1q = ImageChops.difference(im1, im_q).getbbox()
    diff_2q = ImageChops.difference(im2, im_q).getbbox()
    return diff_12 is not None and diff_1q is not None and diff_2q is not None


def collect_json_strings_and_hex(obj: Any) -> tuple[list[str], list[str]]:
    strings: list[str] = []
    hexes: list[str] = []

    def _walk(node: Any) -> None:
        if isinstance(node, str):
            strings.append(node)
            if _HEX_COLOR_RE.match(node.strip()):
                hexes.append(node.strip())
        elif isinstance(node, dict):
            for k, v in node.items():
                _walk(k)
                _walk(v)
        elif isinstance(node, (list, tuple)):
            for item in node:
                _walk(item)

    _walk(obj)
    return strings, hexes


def list_image_files(directory: Path) -> list[Path]:
    if not directory.is_dir():
        return []
    exts = {".png", ".jpg", ".jpeg", ".webp"}
    return sorted(p for p in directory.rglob("*") if p.is_file() and p.suffix.lower() in exts)


class TestDocumentationAndExampleSolidification(unittest.TestCase):
    """Requirement 1: SKILL.md, scripts/README.md, and seasonal/autumn template example."""

    def test_skill_and_readme_document_four_step_workflow(self):
        skill_text = (SKILL_DIR / "SKILL.md").read_text(encoding="utf-8")
        readme_text = (SCRIPTS_DIR / "README.md").read_text(encoding="utf-8")
        combined = skill_text + "\n" + readme_text
        combined_lower = combined.lower()

        scripts = discover_asset_scripts()
        self.assertTrue(
            scripts,
            "未在 skills/anime-survey/scripts/ 发现新增海报素材辅助脚本",
        )
        script_names = [s.name for s in scripts]
        self.assertTrue(
            any(name in skill_text for name in script_names),
            f"SKILL.md 未引用新增素材脚本: {script_names}",
        )
        self.assertTrue(
            any(name in readme_text for name in script_names),
            f"scripts/README.md 未记录新增素材脚本用法: {script_names}",
        )

        # Step 1: avoid game asset sites, filter ai-generated & ai-assisted, >=2500px, 4 seasons, contact sheet
        self.assertTrue(
            any(kw in combined for kw in ("游戏素材站", "游戏背景素材", "OKUMONO", "AniBG", "AIPICT")),
            "文档未明确避坑游戏素材站（OKUMONO / AniBG / AIPICT 等）",
        )
        self.assertIn("ai-generated", combined_lower, "文档未明确过滤 ai-generated 标签")
        self.assertIn("ai-assisted", combined_lower, "文档未明确过滤 ai-assisted 标签")
        self.assertIn("2500", combined, "文档未明确高分辨率长边 ≥2500px 选材标准")
        for season_kw in ("春", "夏", "秋", "冬"):
            self.assertIn(season_kw, combined, f"文档缺少季节标签检索规范：{season_kw}")
        self.assertTrue(
            "接触表" in combined and "pixiv" in combined_lower and "画师" in combined and "尺寸" in combined,
            "文档未完整说明含 Pixiv ID、画师与尺寸标注的接触表规范",
        )

        # Step 2: 4-6 candidates landscape corner + transparent ranking PNG comparison sheet
        self.assertTrue(
            ("风景一角" in combined)
            and ("透明" in combined)
            and any(kw in combined for kw in ("对比预览", "对比总表", "对比图")),
            "文档未固化 4–6 张候选裁切风景一角并套透明榜单 PNG 生成对比预览总表的步骤",
        )

        # Step 3: hand-drawn transparent & white-bg connected-component splitting + 5-board TR & BL collision check
        self.assertTrue(
            ("连通域" in combined) and ("白底" in combined) and ("透明" in combined),
            "文档未同时固化手绘透明素材与白底素材的连通域拆件流程",
        )
        self.assertTrue(
            ("右上" in combined)
            and ("左下" in combined)
            and any(kw in combined for kw in ("防撞", "避让"))
            and any(kw in combined for kw in ("五榜", "5 张榜", "5张榜", "五张榜")),
            "文档未固化 5 张榜右上+左下防撞字/避让核对流程",
        )

        # Step 4: standard asset pack output fed back into postprocess.html
        self.assertIn("postprocess.html", skill_text, "SKILL.md 未说明标准素材包喂回 postprocess.html")
        self.assertIn("postprocess.html", readme_text, "scripts/README.md 未说明标准素材包输出与 postprocess.html 对接")
        self.assertTrue(
            any(kw in combined for kw in ("素材包", "标准目录", "素材目录")),
            "文档未说明输出标准素材包",
        )

    def test_seasonal_autumn_template_example_exists(self):
        self.assertTrue(EXAMPLES_DIR.is_dir(), "skills/anime-survey/examples/ 目录不存在")
        new_entries = [
            p for p in sorted(EXAMPLES_DIR.iterdir()) if p.name not in BASELINE_EXAMPLES
        ]
        self.assertTrue(
            new_entries,
            "skills/anime-survey/examples/ 尚未新增季节/秋季海报素材模板范例",
        )

        json_files: list[Path] = []
        for entry in new_entries:
            if entry.is_file() and entry.suffix.lower() == ".json":
                json_files.append(entry)
            elif entry.is_dir():
                json_files.extend(sorted(entry.rglob("*.json")))

        self.assertTrue(
            json_files,
            f"新增范例中未找到结构化 JSON 清单/配置: {[e.name for e in new_entries]}",
        )

        all_text_blobs: list[str] = [e.name.lower() for e in new_entries]
        found_hex = False
        for jf in json_files:
            data = json.loads(jf.read_text(encoding="utf-8"))
            strings, hexes = collect_json_strings_and_hex(data)
            all_text_blobs.append(jf.name.lower())
            all_text_blobs.extend(s.lower() for s in strings)
            if hexes:
                found_hex = True

        blob = " ".join(all_text_blobs)
        self.assertTrue(
            any(kw in blob for kw in ("autumn", "fall", "秋", "season", "季节")),
            f"新增范例缺少季节/秋季标识: {[e.name for e in new_entries]}",
        )
        self.assertTrue(
            found_hex,
            f"季节模板范例 JSON 未包含有效的推荐顶栏 Hex 色值 (#RRGGBB): {[j.name for j in json_files]}",
        )


class TestSearchAndContactSheetContract(unittest.TestCase):
    """Requirement 2: Season presets, >=2500px & non-AI (ai-generated/ai-assisted) filtering, CJK contact sheet."""

    def test_season_presets_filtering_and_cjk_contact_sheet(self):
        scripts = discover_asset_scripts()
        self.assertTrue(scripts, "未发现新增海报素材辅助脚本")
        specs = extract_command_specs(scripts)
        self.assertTrue(specs, "无法解析新增脚本的 CLI 子命令结构")

        search_spec = find_command(
            specs,
            positive=("search", "fetch", "discover", "find", "contact", "sheet", "query"),
            negative=("split", "cutout", "decor", "check", "collision", "pack", "bundle", "preview", "compare"),
            option_hints=("season", "pixiv", "safebooru", "min-edge", "min-size", "contact"),
        )
        self.assertIsNotNone(
            search_spec,
            f"未发现检索/接触表子命令，已发现命令: {[s.label for s in specs]}",
        )
        assert search_spec is not None

        # 1) Verify all 4 seasons are supported via CLI choices/help or module preset dictionary
        season_action = find_action(search_spec, ("season", "preset"))
        season_corpus = search_spec.help_text.lower()
        for attr_name in dir(search_spec.module):
            if "season" in attr_name.lower() or "preset" in attr_name.lower():
                val = getattr(search_spec.module, attr_name)
                if isinstance(val, dict):
                    season_corpus += " " + " ".join(str(k).lower() for k in val.keys())
        for season_aliases in (
            ("spring", "春"),
            ("summer", "夏"),
            ("autumn", "fall", "秋"),
            ("winter", "冬"),
        ):
            self.assertTrue(
                any(a in season_corpus for a in season_aliases),
                f"检索能力缺少季节预设 {season_aliases}（已检查 CLI 帮助与模块常量）",
            )

        # 2) If a min-edge / min-size flag has an int default, verify default >= 2500
        min_edge_action = find_action(
            search_spec,
            ("min-edge", "min-long-edge", "min-size", "min_edge", "min_long_edge", "min_size", "min-res"),
            flag_only=True,
        )
        if min_edge_action is not None and isinstance(min_edge_action.default, int):
            self.assertGreaterEqual(
                min_edge_action.default,
                2500,
                f"高分辨率过滤默认长边阈值过低 ({min_edge_action.default})，需求要求 ≥2500px",
            )

        # 3) Run search offline with URL-aware HTTP mock returning 4 synthetic items
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            out_dir = tmp_path / "search_out"
            args: list[str] = []

            if season_action is not None:
                chosen = "autumn"
                if season_action.choices:
                    for c in season_action.choices:
                        if str(c).lower() in ("autumn", "fall", "秋"):
                            chosen = str(c)
                            break
                append_action_args(args, season_action, chosen)

            # Bind output directory or output file
            out_dir_act = find_action(search_spec, ("out-dir", "output-dir", "dir"), flag_only=True, exclude=("input",))
            sheet_act = find_action(search_spec, ("contact-sheet", "contact_sheet", "sheet", "contact"), flag_only=True, exclude=("dir", "input", "json", "meta"))
            out_file_act = find_action(search_spec, ("out", "output"), flag_only=True, exclude=("dir", "input", "json", "meta"))
            json_out_act = find_action(search_spec, ("json", "meta", "manifest", "metadata"), flag_only=True, exclude=("input", "from"))

            if out_dir_act is not None:
                append_action_args(args, out_dir_act, str(out_dir))
            if out_file_act is not None and out_file_act is not out_dir_act:
                blob = _action_blob(out_file_act)
                if any(k in blob for k in ("dir", "folder", "目录")):
                    append_action_args(args, out_file_act, str(out_dir))
                else:
                    out_dir.mkdir(exist_ok=True)
                    append_action_args(args, out_file_act, str(out_dir / "contact_sheet.png"))
            if sheet_act is not None and sheet_act not in (out_dir_act, out_file_act):
                out_dir.mkdir(exist_ok=True)
                append_action_args(args, sheet_act, str(out_dir / "contact_sheet.png"))
            if json_out_act is not None and json_out_act not in (out_dir_act, out_file_act, sheet_act):
                out_dir.mkdir(exist_ok=True)
                append_action_args(args, json_out_act, str(out_dir / "candidates.json"))

            # Fill any remaining required positional arguments
            for act in search_spec.actions:
                if not act.option_strings and act is not season_action:
                    if act.nargs in (None, "+", 1):
                        blob = _action_blob(act)
                        if any(k in blob for k in ("out", "dest", "dir", "sheet")):
                            args.append(str(out_dir))
                        elif any(k in blob for k in ("season",)):
                            args.append("autumn")
                        else:
                            args.append("autumn sky")

            requested_urls: list[str] = []
            mock_open = make_mock_booru_urlopen(requested_urls)
            res = run_command_spec(search_spec, args, mock_urlopen=mock_open, spy_draw=True)
            self.assertEqual(
                res.returncode,
                0,
                f"检索子命令 {search_spec.label} 执行失败 (rc={res.returncode}):\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}",
            )

            # Check if a separate contact-sheet subcommand is needed
            sheet_images = list_image_files(out_dir)
            drawn_calls = list(res.drawn_calls)

            if not sheet_images:
                sheet_spec = find_command(
                    specs,
                    positive=("contact", "sheet", "grid", "thumbnail"),
                    negative=("search", "fetch", "split", "check", "pack", "preview", "compare"),
                )
                if sheet_spec is not None and sheet_spec is not search_spec:
                    json_files = sorted(out_dir.rglob("*.json"))
                    if not json_files and res.stdout.strip().startswith(("{", "[")):
                        jf = out_dir / "search_stdout.json"
                        jf.write_text(res.stdout, encoding="utf-8")
                        json_files = [jf]
                    self.assertTrue(json_files, "检索未输出接触表图片，也未输出可供接触表命令消费的元数据 JSON")
                    s_args: list[str] = []
                    in_act = find_action(sheet_spec, ("input", "json", "meta", "candidates", "manifest", "file"))
                    if in_act is not None:
                        append_action_args(s_args, in_act, str(json_files[0]))
                    so_act = find_action(sheet_spec, ("out", "output", "sheet"), flag_only=True)
                    if so_act is not None:
                        append_action_args(s_args, so_act, str(out_dir / "contact_sheet.png"))
                    s_res = run_command_spec(sheet_spec, s_args, mock_urlopen=mock_open, spy_draw=True)
                    self.assertEqual(
                        s_res.returncode,
                        0,
                        f"接触表子命令 {sheet_spec.label} 执行失败:\n{s_res.stderr}",
                    )
                    sheet_images = list_image_files(out_dir)
                    drawn_calls.extend(s_res.drawn_calls)

            self.assertTrue(
                sheet_images,
                f"检索/接触表流程未在输出目录生成接触表图片 ({out_dir})",
            )

            # Inspect JSON/text metadata outputs for filtering correctness
            meta_blobs = [res.stdout]
            if out_dir.is_dir():
                for jf in sorted(out_dir.rglob("*.json")):
                    meta_blobs.append(jf.read_text(encoding="utf-8"))
            all_meta = "\n".join(meta_blobs)
            all_drawn_text = "\n".join(t for t, _ in drawn_calls)
            combined_output = all_meta + "\n" + all_drawn_text

            self.assertIn(
                "11111111",
                combined_output,
                "符合条件的高分非 AI 候选 (3200x2100, Pixiv 11111111) 未出现在检索结果/接触表中",
            )
            self.assertNotIn(
                "22222222",
                combined_output,
                "长边 <2500px (2400x1600) 的候选未被过滤！",
            )
            self.assertNotIn(
                "33333333",
                combined_output,
                "带 ai-generated 标签的候选未被过滤！",
            )
            self.assertNotIn(
                "44444444",
                combined_output,
                "带 ai-assisted 标签的候选未被过滤！",
            )

            # Open the largest generated image as the contact sheet and verify Pillow readability
            contact_sheet = max(sheet_images, key=lambda p: p.stat().st_size)
            with Image.open(contact_sheet) as im:
                self.assertGreaterEqual(im.width, 200, "接触表宽度异常偏小")
                self.assertGreaterEqual(im.height, 100, "接触表高度异常偏小")

            # Verify CJK artist name was drawn without ASCII '????' garbling and with a CJK-capable font
            cjk_calls = [(t, f) for t, f in drawn_calls if _CJK_RE.search(t)]
            self.assertTrue(
                cjk_calls,
                f"接触表绘制中未出现中文/日文画师名（疑似被替换为 ASCII ???? 或丢失），实际绘制文本: {[t for t, _ in drawn_calls][:12]}",
            )
            self.assertFalse(
                any("????" in t for t, _ in drawn_calls),
                f"接触表绘制文本中出现 ASCII ???? 乱码: {[t for t, _ in drawn_calls if '????' in t]}",
            )
            self.assertTrue(
                any(font_renders_distinct_cjk(f) for _, f in cjk_calls),
                "接触表绘制中文/日文画师名所使用的字体无法渲染真实 CJK 字形（退化为默认位图字体或豆腐块）",
            )


class TestGapPreviewComparisonSheet(unittest.TestCase):
    """Requirement 3: Multi-candidate landscape-corner crop + transparent ranking PNG comparison sheet."""

    def test_multi_candidate_landscape_corner_comparison_sheet(self):
        scripts = discover_asset_scripts()
        self.assertTrue(scripts, "未发现新增海报素材辅助脚本")
        specs = extract_command_specs(scripts)

        preview_spec = find_command(
            specs,
            positive=("preview", "compare", "sheet", "mockup", "gap", "crop", "composite"),
            negative=("search", "fetch", "split", "cutout", "check", "collision", "pack", "bundle"),
            option_hints=("board", "overlay", "poster", "ranking", "candidate", "crop"),
        )
        self.assertIsNotNone(
            preview_spec,
            f"未发现实机缝隙套版对比预览子命令，已发现命令: {[s.label for s in specs]}",
        )
        assert preview_spec is not None

        palette = [
            ("cand1_orange.png", (235, 120, 45)),
            ("cand2_blue.png", (60, 115, 185)),
            ("cand3_green.png", (50, 175, 95)),
            ("cand4_pink.png", (235, 115, 170)),
        ]

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            board_path = make_transparent_board_png(tmp_path / "board_red.png")
            cand_dir = tmp_path / "candidates"
            cand_dir.mkdir()
            cand_paths: list[Path] = []
            for fname, rgb in palette:
                cand_paths.append(make_candidate_scene_image(cand_dir / fname, scene_rgb=rgb))

            out_dir = tmp_path / "preview_out"
            out_file = out_dir / "compare_sheet.png"

            args: list[str] = []
            board_act = find_action(
                preview_spec,
                ("board", "overlay", "ranking", "poster", "template", "foreground"),
                exclude=("out", "output"),
            )
            self.assertIsNotNone(
                board_act,
                f"预览子命令 {preview_spec.label} 未接受透明榜单 PNG 参数:\n{preview_spec.help_text}",
            )
            assert board_act is not None

            cand_act = find_action(
                preview_spec,
                ("candidates", "candidate", "images", "image", "inputs", "input", "backgrounds", "bg", "spec", "config", "manifest", "dir"),
                exclude=("out", "output", "board", "overlay", "ranking", "poster", "template"),
            )
            self.assertIsNotNone(
                cand_act,
                f"预览子命令 {preview_spec.label} 未接受多候选图参数:\n{preview_spec.help_text}",
            )
            assert cand_act is not None

            cand_blob = _action_blob(cand_act)
            if any(k in cand_blob for k in ("json", "spec", "config", "manifest")):
                spec_data = [
                    {
                        "label": p.stem,
                        "name": p.stem,
                        "image": str(p),
                        "path": str(p),
                        "file": str(p),
                        "crop": "right",
                        "anchor": "right",
                    }
                    for p in cand_paths
                ]
                spec_file = tmp_path / "candidates_spec.json"
                spec_file.write_text(json.dumps(spec_data, ensure_ascii=False, indent=2), encoding="utf-8")
                cand_values: list[str] | str = str(spec_file)
            elif any(k in cand_blob for k in ("dir", "folder", "目录")) and not is_multi_value(cand_act):
                cand_values = str(cand_dir)
            else:
                self.assertTrue(
                    is_multi_value(cand_act) or any(k in cand_blob for k in ("dir", "json", "spec", "config", "manifest")),
                    f"预览子命令 {preview_spec.label} 的候选图参数似乎仅支持单张图片，不支持批量多图对比: {cand_act}",
                )
                cand_values = [str(p) for p in cand_paths]

            # Bind optional flags first, then positional actions in exact parser order
            out_act = find_action(preview_spec, ("out", "output", "sheet"), flag_only=True)
            pos_actions = [a for a in preview_spec.actions if not a.option_strings]

            if board_act.option_strings:
                append_action_args(args, board_act, str(board_path))
            if cand_act.option_strings:
                append_action_args(args, cand_act, cand_values)
            if out_act is not None:
                if any(k in _action_blob(out_act) for k in ("dir", "folder", "目录")):
                    append_action_args(args, out_act, str(out_dir))
                else:
                    out_dir.mkdir(exist_ok=True)
                    append_action_args(args, out_act, str(out_file))

            for pa in pos_actions:
                if pa is board_act:
                    append_action_args(args, pa, str(board_path))
                elif pa is cand_act:
                    append_action_args(args, pa, cand_values)
                elif any(k in _action_blob(pa) for k in ("out", "output", "sheet")):
                    out_dir.mkdir(exist_ok=True)
                    args.append(str(out_file))

            res = run_command_spec(preview_spec, args)
            self.assertEqual(
                res.returncode,
                0,
                f"套版对比预览执行失败 (rc={res.returncode}):\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}",
            )

            out_images = list_image_files(out_dir)
            self.assertTrue(out_images, "套版对比预览未生成输出图片")
            sheet_path = out_file if out_file.is_file() else max(out_images, key=lambda p: p.stat().st_size)

            with Image.open(sheet_path) as sheet:
                # Must be a multi-candidate sheet containing ALL 4 distinct candidate landscape colors
                for fname, rgb in palette:
                    hits = count_matching_pixels(sheet, rgb, tol=45)
                    self.assertGreater(
                        hits,
                        500,
                        f"对比预览总表 {sheet_path.name} ({sheet.size}) 中未检测到候选图 {fname} 的风景色 {rgb}（疑似仅渲染单张或未透过透明缝隙/底栏露出）",
                    )
                # Must also visibly composite the opaque ranking board overlay
                board_hits = count_matching_pixels(sheet, (28, 30, 38), tol=25)
                self.assertGreater(
                    board_hits,
                    500,
                    "对比预览总表中未检测到透明榜单 PNG 的不透明卡片主体（疑似未叠加榜单图层）",
                )


def _append_flag_value(argv: list[str], action: argparse.Action, val: str) -> None:
    """Append flag and value safely even when val starts with '-' (negative coords)."""
    if not action.option_strings:
        argv.append(val)
        return
    flag = prefer_long_flag(action)
    if val.startswith("-"):
        argv.append(f"{flag}={val}")
    else:
        argv.extend([flag, val])


def _bind_corner_coords(
    argv: list[str],
    spec: CommandSpec,
    corner_prefixes: tuple[str, ...],
    x: int,
    y: int,
    width: int,
    exclude_prefixes: tuple[str, ...],
) -> bool:
    """Try to bind explicit (x, y) coordinates for a corner decoration; return True if bound."""
    bound = False
    x_act = find_action(
        spec,
        tuple(f"{p}-x" for p in corner_prefixes) + tuple(f"{p}_x" for p in corner_prefixes),
        flag_only=True,
        exclude=exclude_prefixes,
    )
    y_act = find_action(
        spec,
        tuple(f"{p}-y" for p in corner_prefixes) + tuple(f"{p}_y" for p in corner_prefixes),
        flag_only=True,
        exclude=exclude_prefixes,
    )
    if x_act is not None and y_act is not None:
        _append_flag_value(argv, x_act, str(x))
        _append_flag_value(argv, y_act, str(y))
        bound = True

    if not bound:
        pos_act = find_action(
            spec,
            tuple(f"{p}-pos" for p in corner_prefixes)
            + tuple(f"{p}_pos" for p in corner_prefixes)
            + tuple(f"{p}-xy" for p in corner_prefixes)
            + tuple(f"{p}_xy" for p in corner_prefixes)
            + tuple(f"{p}-offset" for p in corner_prefixes)
            + tuple(f"{p}-coord" for p in corner_prefixes),
            flag_only=True,
            exclude=exclude_prefixes,
        )
        if pos_act is not None:
            flag = prefer_long_flag(pos_act)
            blob = _action_blob(pos_act)
            if pos_act.nargs == 2:
                argv.extend([flag, str(x), str(y)])
            elif pos_act.nargs == 3:
                argv.extend([flag, str(x), str(y), str(width)])
            elif any(k in blob for k in ("x,y,w", "x:y:w", "width")):
                sep = ":" if ":" in blob and "," not in blob else ","
                _append_flag_value(argv, pos_act, f"{x}{sep}{y}{sep}{width}")
            else:
                sep = ":" if ":" in blob and "," not in blob else ","
                _append_flag_value(argv, pos_act, f"{x}{sep}{y}")
            bound = True

    w_act = find_action(
        spec,
        tuple(f"{p}-w" for p in corner_prefixes)
        + tuple(f"{p}-width" for p in corner_prefixes)
        + tuple(f"{p}_width" for p in corner_prefixes)
        + tuple(f"{p}-size" for p in corner_prefixes),
        flag_only=True,
        exclude=exclude_prefixes,
    )
    if w_act is not None:
        _append_flag_value(argv, w_act, str(width))

    return bound


def _bind_shadow_option(argv: list[str], spec: CommandSpec, enable: bool) -> bool:
    """Bind shadow ON or OFF using whatever shadow flags the command exposes."""
    shadow_actions = [
        a
        for a in spec.actions
        if a.option_strings
        and not isinstance(a, (argparse._HelpAction, argparse._VersionAction))
        and any(k in _action_blob(a) for k in ("shadow", "drop-shadow", "drop_shadow", "投影", "阴影"))
    ]
    if not shadow_actions:
        return False

    toggled = False
    for act in shadow_actions:
        if is_store_true(act):
            if enable:
                argv.append(prefer_long_flag(act))
            toggled = True
        elif is_store_false(act):
            if not enable:
                argv.append(prefer_long_flag(act))
            toggled = True
        elif act.nargs != 0:
            blob = _action_blob(act)
            if any(k in blob for k in ("blur", "size", "radius", "sigma", "alpha", "opacity")):
                if enable:
                    val = "6" if not any(k in blob for k in ("alpha", "opacity")) else "0.5"
                    if isinstance(act.default, (int, float)) and act.default > 0:
                        val = str(act.default)
                else:
                    val = "0"
                _append_flag_value(argv, act, val)
                toggled = True
    return toggled


class TestHandDrawnDecorSplitting(unittest.TestCase):
    """Requirement 4: Split both transparent-bg and white-bg hand-drawn assets via connected components."""

    def _find_split_spec(self) -> CommandSpec:
        scripts = discover_asset_scripts()
        self.assertTrue(scripts, "未发现新增海报素材辅助脚本")
        specs = extract_command_specs(scripts)
        split_spec = find_command(
            specs,
            positive=("split", "cutout", "extract", "decor", "component", "segment"),
            negative=("search", "fetch", "preview", "compare", "check", "collision", "pack", "bundle"),
            option_hints=("white", "alpha", "min-area", "padding", "component"),
        )
        self.assertIsNotNone(
            split_spec,
            f"未发现手绘装饰连通域拆件子命令，已发现命令: {[s.label for s in specs]}",
        )
        assert split_spec is not None
        return split_spec

    def _run_split_and_verify(
        self,
        split_spec: CommandSpec,
        src_image: Path,
        out_dir: Path,
        expected_colors: list[tuple[int, int, int]],
        white_bg: bool,
    ) -> None:
        args: list[str] = []
        in_act = find_action(
            split_spec,
            ("input", "image", "src", "source", "file", "decor", "sheet"),
            exclude=("out", "output", "dir"),
        )
        out_act = find_action(
            split_spec,
            ("out-dir", "output-dir", "out", "output", "dir", "dest"),
            exclude=("input", "src", "source"),
        )

        if in_act is not None and in_act.option_strings:
            append_action_args(args, in_act, str(src_image))
        if out_act is not None and out_act.option_strings:
            append_action_args(args, out_act, str(out_dir))

        if white_bg:
            wb_flag = find_action(
                split_spec,
                ("white-bg", "white_bg", "remove-white", "remove_white", "dewhite", "white-background", "white"),
                flag_only=True,
                exclude=("threshold", "tol", "tolerance"),
            )
            mode_flag = find_action(
                split_spec,
                ("mode", "bg-mode", "background", "bg", "matte", "source-bg"),
                flag_only=True,
                exclude=("threshold", "tol"),
            )
            if wb_flag is not None and is_store_true(wb_flag):
                args.append(prefer_long_flag(wb_flag))
            elif mode_flag is not None and mode_flag.choices:
                for c in mode_flag.choices:
                    if "white" in str(c).lower():
                        append_action_args(args, mode_flag, str(c))
                        break
            elif wb_flag is not None and wb_flag.choices:
                for c in wb_flag.choices:
                    if "white" in str(c).lower():
                        append_action_args(args, wb_flag, str(c))
                        break

        for pa in [a for a in split_spec.actions if not a.option_strings]:
            if pa is in_act:
                args.append(str(src_image))
            elif pa is out_act:
                args.append(str(out_dir))

        res = run_command_spec(split_spec, args)
        self.assertEqual(
            res.returncode,
            0,
            f"拆件子命令 {split_spec.label} (white_bg={white_bg}) 执行失败:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}",
        )

        # Exclude any overview/contact-sheet image if the splitter also writes one alongside pieces
        png_files = sorted(out_dir.rglob("*.png"))
        piece_files = [
            p
            for p in png_files
            if not any(k in p.stem.lower() for k in ("sheet", "preview", "overview", "contact", "debug", "index"))
        ]
        if len(piece_files) < 3:
            piece_files = png_files

        self.assertGreaterEqual(
            len(piece_files),
            3,
            f"期望拆出 3 件独立手绘单件 PNG (white_bg={white_bg})，实际输出: {[p.name for p in png_files]}",
        )

        matched_colors: set[int] = set()
        for pf in piece_files:
            with Image.open(pf) as piece:
                rgba = piece.convert("RGBA")
                w, h = rgba.size
                # Must be trimmed smaller than full 800x600 sheet
                self.assertLess(
                    w * h,
                    800 * 600 * 0.7,
                    f"拆件 {pf.name} ({w}x{h}) 未裁切为独立单件（几乎等于整张原图）",
                )
                # Corners/exterior MUST be transparent (especially critical for white-bg removal!)
                corner_alphas = [
                    rgba.getpixel((0, 0))[3],
                    rgba.getpixel((w - 1, 0))[3],
                    rgba.getpixel((0, h - 1))[3],
                    rgba.getpixel((w - 1, h - 1))[3],
                ]
                self.assertTrue(
                    any(a < 20 for a in corner_alphas),
                    f"拆件 {pf.name} (white_bg={white_bg}) 四角仍不透明 (alphas={corner_alphas})，白底未正确抠除为透明底",
                )
                for idx, rgb in enumerate(expected_colors):
                    if count_matching_pixels(rgba, rgb, tol=45, min_alpha=180) > 200:
                        matched_colors.add(idx)

        self.assertEqual(
            len(matched_colors),
            3,
            f"拆件未能完整保留 3 个独立色块单件 (white_bg={white_bg})，仅匹配到 {len(matched_colors)}/3",
        )

    def test_split_transparent_png_connected_components(self):
        split_spec = self._find_split_spec()
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            src = make_multi_decor_transparent_png(tmp_path / "watercolor_alpha.png")
            out_dir = tmp_path / "pieces_alpha"
            self._run_split_and_verify(
                split_spec,
                src,
                out_dir,
                [(210, 55, 45), (235, 165, 35), (65, 150, 75)],
                white_bg=False,
            )

    def test_split_white_background_image_removes_white_to_transparent(self):
        split_spec = self._find_split_spec()
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            # Test RGB JPG (guaranteed no alpha channel!) so true white-background removal is required
            src_jpg = make_multi_decor_white_bg_image(tmp_path / "watercolor_white.jpg", fmt="JPEG")
            out_jpg = tmp_path / "pieces_white_jpg"
            self._run_split_and_verify(
                split_spec,
                src_jpg,
                out_jpg,
                [(210, 55, 45), (235, 165, 35), (45, 130, 165)],
                white_bg=True,
            )


class TestCollisionCheckAndBoundaryRobustness(unittest.TestCase):
    """Requirement 5: TR+BL 5-board 1:1 collision check, shadow stability, negative coords & non-1200x1800 bg."""

    def _find_check_spec(self) -> CommandSpec:
        scripts = discover_asset_scripts()
        self.assertTrue(scripts, "未发现新增海报素材辅助脚本")
        specs = extract_command_specs(scripts)
        check_spec = find_command(
            specs,
            positive=("check", "collision", "verify", "overlap", "safe", "corner", "strip", "avoid"),
            negative=("search", "fetch", "split", "cutout", "pack", "bundle"),
            option_hints=("top-right", "bottom-left", "boards", "shadow", "decor"),
        )
        self.assertIsNotNone(
            check_spec,
            f"未发现五榜防撞字检查子命令，已发现命令: {[s.label for s in specs]}",
        )
        assert check_spec is not None
        return check_spec

    def _build_check_args(
        self,
        spec: CommandSpec,
        boards: list[Path],
        boards_dir: Path,
        bg_path: Path,
        tr_path: Path | None,
        bl_path: Path | None,
        out_dir: Path,
        out_file: Path,
        *,
        tr_coords: tuple[int, int, int] | None = None,
        bl_coords: tuple[int, int, int] | None = None,
        shadow: bool | None = None,
    ) -> tuple[list[str], bool, bool]:
        args: list[str] = []
        boards_act = find_action(
            spec,
            ("boards", "board", "posters", "poster", "rankings", "ranking", "inputs", "boards-dir", "board-dir"),
            exclude=("out", "output", "bg", "background", "top-right", "bottom-left", "tr", "bl", "decor"),
        )
        self.assertIsNotNone(
            boards_act,
            f"防撞检查子命令 {spec.label} 未找到榜单 PNG 输入参数:\n{spec.help_text}",
        )
        assert boards_act is not None

        bg_act = find_action(
            spec,
            ("bg", "background"),
            flag_only=True,
            exclude=("out", "output", "mode"),
        )
        tr_act = find_action(
            spec,
            ("top-right", "top_right", "tr-decor", "tr_decor", "tr-image", "tr", "right-decor", "decor-tr"),
            flag_only=True,
            exclude=("x", "y", "pos", "xy", "width", "size", "offset", "coord", "scale", "angle", "rot", "bottom", "bl", "left"),
        )
        bl_act = find_action(
            spec,
            ("bottom-left", "bottom_left", "bl-decor", "bl_decor", "bl-image", "bl", "left-decor", "decor-bl"),
            flag_only=True,
            exclude=("x", "y", "pos", "xy", "width", "size", "offset", "coord", "scale", "angle", "rot", "top", "tr", "right"),
        )
        out_act = find_action(
            spec,
            ("out", "output", "out-dir", "output-dir", "strip"),
            flag_only=True,
            exclude=("input",),
        )

        boards_blob = _action_blob(boards_act)
        boards_vals: list[str] | str = (
            str(boards_dir)
            if any(k in boards_blob for k in ("dir", "folder", "目录")) and not is_multi_value(boards_act)
            else [str(b) for b in boards]
        )

        if boards_act.option_strings:
            append_action_args(args, boards_act, boards_vals)
        if bg_act is not None:
            append_action_args(args, bg_act, str(bg_path))
        if tr_act is not None and tr_path is not None:
            append_action_args(args, tr_act, str(tr_path))
        if bl_act is not None and bl_path is not None:
            append_action_args(args, bl_act, str(bl_path))

        if tr_coords is not None:
            _bind_corner_coords(
                args,
                spec,
                ("tr", "top-right", "top_right", "right"),
                *tr_coords,
                exclude_prefixes=("bl", "bottom", "left"),
            )
        if bl_coords is not None:
            _bind_corner_coords(
                args,
                spec,
                ("bl", "bottom-left", "bottom_left", "left"),
                *bl_coords,
                exclude_prefixes=("tr", "top", "right"),
            )

        shadow_bound = False
        if shadow is not None:
            shadow_bound = _bind_shadow_option(args, spec, shadow)

        if out_act is not None:
            if any(k in _action_blob(out_act) for k in ("dir", "folder", "目录")):
                append_action_args(args, out_act, str(out_dir))
            else:
                out_dir.mkdir(exist_ok=True)
                append_action_args(args, out_act, str(out_file))

        for pa in [a for a in spec.actions if not a.option_strings]:
            if pa is boards_act:
                append_action_args(args, pa, boards_vals)
            elif any(k in _action_blob(pa) for k in ("out", "output", "strip")):
                out_dir.mkdir(exist_ok=True)
                args.append(str(out_file))

        return args, (tr_act is not None and bl_act is not None), shadow_bound

    def test_simultaneous_top_right_and_bottom_left_five_board_check_strip(self):
        check_spec = self._find_check_spec()
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            boards_dir = tmp_path / "boards"
            boards_dir.mkdir()
            board_names = ["red.png", "black.png", "favorite.png", "controversy.png", "bgm-deviation.png"]
            boards = [
                make_transparent_board_png(boards_dir / name, header_accent=(230 - i * 10, 230, 240))
                for i, name in enumerate(board_names)
            ]
            bg = make_autumn_bg_image(tmp_path / "bg.png", size=(1200, 1800))
            tr = make_solid_decor_png(tmp_path / "tr_leaf.png", size=(100, 100), rgb=(235, 30, 190))
            bl = make_solid_decor_png(tmp_path / "bl_leaf.png", size=(140, 140), rgb=(20, 210, 235))
            out_dir = tmp_path / "check_out"
            out_file = out_dir / "check_strip.png"

            args, has_both_corners, _ = self._build_check_args(
                check_spec,
                boards,
                boards_dir,
                bg,
                tr,
                bl,
                out_dir,
                out_file,
                tr_coords=(1060, 25, 100),
                bl_coords=(20, 1640, 140),
            )
            self.assertTrue(
                has_both_corners,
                f"防撞检查子命令 {check_spec.label} 必须同时支持右上与左下前景装饰参数:\n{check_spec.help_text}",
            )

            res = run_command_spec(check_spec, args)
            self.assertEqual(
                res.returncode,
                0,
                f"五榜防撞检查执行失败:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}",
            )

            images = list_image_files(out_dir)
            self.assertTrue(images, "防撞检查未生成任何 1:1 核对图")

            tr_hits = 0
            bl_hits = 0
            max_dim = 0
            for img_path in images:
                with Image.open(img_path) as im:
                    max_dim = max(max_dim, im.width, im.height)
                    tr_hits += count_matching_pixels(im, (235, 30, 190), tol=45)
                    bl_hits += count_matching_pixels(im, (20, 210, 235), tol=45)

            self.assertGreater(tr_hits, 500, "1:1 防撞核对图中未检测到右上前景装饰")
            self.assertGreater(bl_hits, 500, "1:1 防撞核对图中未检测到左下前景装饰")
            self.assertGreaterEqual(
                max_dim,
                600,
                f"防撞核对图尺寸过小 (max_dim={max_dim})，不符合 5 张榜 1:1 核对条要求",
            )

    def test_drop_shadow_does_not_drift_decoration_coordinates(self):
        check_spec = self._find_check_spec()
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            boards_dir = tmp_path / "boards"
            boards_dir.mkdir()
            boards = [make_transparent_board_png(boards_dir / "red.png")]
            bg = Image.new("RGB", (1200, 1800), (200, 205, 215))
            bg_path = tmp_path / "bg_neutral.png"
            bg.save(bg_path)
            # Pure solid bright red 80x80 square for exact pixel-level bbox tracking
            tr = make_solid_decor_png(tmp_path / "tr_red_sq.png", size=(80, 80), rgb=(250, 15, 15))

            out_off_dir = tmp_path / "out_off"
            out_on_dir = tmp_path / "out_on"

            args_off, _, shadow_off_bound = self._build_check_args(
                check_spec,
                boards,
                boards_dir,
                bg_path,
                tr,
                None,
                out_off_dir,
                out_off_dir / "strip_off.png",
                tr_coords=(1040, 35, 80),
                shadow=False,
            )
            args_on, _, shadow_on_bound = self._build_check_args(
                check_spec,
                boards,
                boards_dir,
                bg_path,
                tr,
                None,
                out_on_dir,
                out_on_dir / "strip_on.png",
                tr_coords=(1040, 35, 80),
                shadow=True,
            )
            self.assertTrue(
                shadow_off_bound and shadow_on_bound,
                f"防撞检查子命令 {check_spec.label} 未提供阴影开关/参数，无法验证开启阴影时的坐标稳定性:\n{check_spec.help_text}",
            )

            res_off = run_command_spec(check_spec, args_off)
            res_on = run_command_spec(check_spec, args_on)
            self.assertEqual(res_off.returncode, 0, f"无阴影渲染失败:\n{res_off.stderr}")
            self.assertEqual(res_on.returncode, 0, f"有阴影渲染失败:\n{res_on.stderr}")

            imgs_off = list_image_files(out_off_dir)
            imgs_on = list_image_files(out_on_dir)
            self.assertTrue(imgs_off and imgs_on, "阴影对比渲染未产出图片")

            bbox_off = None
            for p in imgs_off:
                with Image.open(p) as im:
                    bbox_off = find_color_bbox(im, (250, 15, 15), tol=30)
                if bbox_off is not None:
                    break

            bbox_on = None
            for p in imgs_on:
                with Image.open(p) as im:
                    bbox_on = find_color_bbox(im, (250, 15, 15), tol=30)
                if bbox_on is not None:
                    break

            self.assertIsNotNone(bbox_off, "无阴影输出中未找到测试装饰主体像素")
            self.assertIsNotNone(bbox_on, "有阴影输出中未找到测试装饰主体像素")
            assert bbox_off is not None and bbox_on is not None

            for edge_name, c_off, c_on in zip(("min_x", "min_y", "max_x", "max_y"), bbox_off, bbox_on):
                self.assertLessEqual(
                    abs(c_on - c_off),
                    1,
                    f"开启阴影后装饰坐标发生漂移！{edge_name}: 无阴影={c_off}, 有阴影={c_on} (bbox_off={bbox_off}, bbox_on={bbox_on})",
                )

    def test_negative_coordinates_and_non_standard_background_do_not_crash(self):
        check_spec = self._find_check_spec()
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            boards_dir = tmp_path / "boards"
            boards_dir.mkdir()
            boards = [make_transparent_board_png(boards_dir / "red.png")]
            # Non-1200x1800 landscape background (1600x900)
            bg_nonstandard = make_autumn_bg_image(tmp_path / "bg_1600x900.png", size=(1600, 900))
            tr = make_solid_decor_png(tmp_path / "tr.png", size=(100, 100), rgb=(235, 30, 190))
            bl = make_solid_decor_png(tmp_path / "bl.png", size=(160, 160), rgb=(20, 210, 235))
            out_dir = tmp_path / "out_edge"

            # Negative x (-40) and bottom/top overhang coordinates + non-1200x1800 background
            args, _, _ = self._build_check_args(
                check_spec,
                boards,
                boards_dir,
                bg_nonstandard,
                tr,
                bl,
                out_dir,
                out_dir / "edge_strip.png",
                tr_coords=(1140, -25, 100),
                bl_coords=(-40, 1710, 160),
                shadow=True,
            )

            res = run_command_spec(check_spec, args)
            self.assertEqual(
                res.returncode,
                0,
                f"负坐标探边或非 1200x1800 背景图触发异常崩溃:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}",
            )
            images = list_image_files(out_dir)
            self.assertTrue(images, "边界鲁棒性测试未输出图片")
            for img_path in images:
                with Image.open(img_path) as im:
                    self.assertGreater(im.width, 0)
                    self.assertGreater(im.height, 0)


class TestStandardAssetPackOutput(unittest.TestCase):
    """Requirement 6: Standard asset pack directory ready to feed into postprocess.html."""

    def test_export_standard_asset_pack_for_postprocess(self):
        scripts = discover_asset_scripts()
        self.assertTrue(scripts, "未发现新增海报素材辅助脚本")
        specs = extract_command_specs(scripts)

        pack_spec = find_command(
            specs,
            positive=("pack", "bundle", "export", "package", "assemble", "kit"),
            negative=("search", "fetch", "split", "cutout", "check", "collision", "preview", "compare"),
            option_hints=("logo", "background", "bg", "top-right", "bottom-left", "postprocess", "color"),
        )
        self.assertIsNotNone(
            pack_spec,
            f"未发现标准素材包输出子命令，已发现命令: {[s.label for s in specs]}",
        )
        assert pack_spec is not None

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            bg = make_autumn_bg_image(tmp_path / "autumn_bg.png", size=(2800, 1900))
            logo = make_solid_decor_png(tmp_path / "club_logo.png", size=(344, 146), rgb=(255, 102, 113))
            tr = make_solid_decor_png(tmp_path / "decor_tr.png", size=(100, 100), rgb=(235, 30, 190))
            bl = make_solid_decor_png(tmp_path / "decor_bl.png", size=(140, 140), rgb=(20, 210, 235))
            pack_dir = tmp_path / "autumn_pack"

            args: list[str] = []
            bg_act = find_action(pack_spec, ("bg", "background", "scene"), exclude=("out", "output"))
            logo_act = find_action(pack_spec, ("logo", "brand"), exclude=("out", "output"))
            tr_act = find_action(
                pack_spec,
                ("top-right", "top_right", "tr-decor", "tr", "right-decor", "decor-tr"),
                flag_only=True,
                exclude=("x", "y", "pos", "xy", "width", "size", "bottom", "bl", "left"),
            )
            bl_act = find_action(
                pack_spec,
                ("bottom-left", "bottom_left", "bl-decor", "bl", "left-decor", "decor-bl"),
                flag_only=True,
                exclude=("x", "y", "pos", "xy", "width", "size", "top", "tr", "right"),
            )
            out_act = find_action(
                pack_spec,
                ("out-dir", "output-dir", "out", "output", "dir", "dest"),
                exclude=("input",),
            )
            season_act = find_action(pack_spec, ("season",), flag_only=True)
            name_act = find_action(pack_spec, ("name", "title", "id", "slug"), flag_only=True)

            if bg_act is not None and bg_act.option_strings:
                append_action_args(args, bg_act, str(bg))
            if logo_act is not None and logo_act.option_strings:
                append_action_args(args, logo_act, str(logo))
            if tr_act is not None:
                append_action_args(args, tr_act, str(tr))
            if bl_act is not None:
                append_action_args(args, bl_act, str(bl))
            if season_act is not None:
                chosen = "autumn"
                if season_act.choices:
                    for c in season_act.choices:
                        if str(c).lower() in ("autumn", "fall", "秋"):
                            chosen = str(c)
                            break
                append_action_args(args, season_act, chosen)
            if name_act is not None:
                append_action_args(args, name_act, "2026-autumn-pack")
            if out_act is not None and out_act.option_strings:
                append_action_args(args, out_act, str(pack_dir))

            for pa in [a for a in pack_spec.actions if not a.option_strings]:
                if pa is bg_act:
                    args.append(str(bg))
                elif pa is logo_act:
                    args.append(str(logo))
                elif pa is out_act:
                    args.append(str(pack_dir))

            res = run_command_spec(pack_spec, args)
            self.assertEqual(
                res.returncode,
                0,
                f"标准素材包输出命令 {pack_spec.label} 执行失败:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}",
            )

            self.assertTrue(pack_dir.is_dir(), f"标准素材包目录未创建: {pack_dir}")
            pack_images = list_image_files(pack_dir)
            self.assertGreaterEqual(
                len(pack_images),
                4,
                f"标准素材包图片数量不足（需含背景、Logo、右上与左下分角装饰），实际输出: {[p.name for p in pack_images]}",
            )
            for img_path in pack_images:
                with Image.open(img_path) as im:
                    self.assertGreater(im.width, 0)
                    self.assertGreater(im.height, 0)

            json_files = sorted(pack_dir.rglob("*.json"))
            self.assertTrue(
                json_files,
                f"标准素材包未输出清单/配置 JSON（用于推荐顶栏色值与 postprocess.html 导入）: {[p.name for p in pack_dir.rglob('*')]}",
            )

            all_strings: list[str] = []
            all_hexes: list[str] = []
            for jf in json_files:
                data = json.loads(jf.read_text(encoding="utf-8"))
                strs, hexes = collect_json_strings_and_hex(data)
                all_strings.extend(strs)
                all_hexes.extend(hexes)

            self.assertTrue(
                all_hexes,
                f"标准素材包清单 JSON 未包含推荐顶栏 Hex 色值 (#RRGGBB): {[j.name for j in json_files]}",
            )
            # Verify manifest actually references at least one exported asset file inside pack_dir
            pack_rel_names = {p.name for p in pack_images} | {
                p.relative_to(pack_dir).as_posix() for p in pack_images
            }
            referenced = [s for s in all_strings if s in pack_rel_names or Path(s).name in {p.name for p in pack_images}]
            self.assertTrue(
                referenced,
                f"标准素材包清单 JSON 未引用包内实际输出的素材文件 (pack files={sorted(pack_rel_names)})",
            )


if __name__ == "__main__":
    unittest.main()
