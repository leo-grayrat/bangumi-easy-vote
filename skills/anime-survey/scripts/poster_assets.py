#!/usr/bin/env python3
"""Seasonal poster asset helper for anime-survey.

Subcommands:
  search-bg        Query Safebooru/Pixiv non-AI high-res illustrations and build a CJK-labeled contact sheet.
  preview-bg       Crop scenic corner(s) (single or batch 4-6 candidates) and composite behind a transparent ranking PNG.
  split-props      Split transparent or white-background multi-object hand-drawn art into individual transparent PNGs.
  check-clearance  Verify top-right and bottom-left prop clearance across all ranking PNGs at 1:1 resolution.
  build-pack       Export a clean standard seasonal asset pack directory ready to feed into postprocess.html.
"""
from __future__ import annotations

import argparse
from collections import deque
import colorsys
import io
import json
import math
import os
import pathlib
import re
import sys
import urllib.parse
import urllib.request
from typing import Any, Callable, Iterable

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

USER_AGENT = "BangumiEasyVote-AnimeSurvey/1.4"
POSTER_W, POSTER_H = 1200, 1800
HEADER_X0, HEADER_Y1 = 344, 146
LOGO_W, LOGO_H = 344, 146
DEFAULT_MIN_SIDE = 2500
DEFAULT_SHADOW_PAD = 16
SAFEBOORU_API = "https://safebooru.donmai.us/posts.json"

SEASON_PRESETS: dict[str, list[str]] = {
    "spring": [
        "spring sky",
        "cherry_blossoms sky",
        "spring scenery",
        "blue_sky clouds",
    ],
    "summer": [
        "summer sky",
        "cumulonimbus sky",
        "summer clouds",
        "blue_sky scenery",
    ],
    "autumn": [
        "autumn sky",
        "autumn_leaves scenery",
        "orange_sky clouds",
        "sunset autumn",
    ],
    "winter": [
        "winter sky",
        "snow scenery",
        "winter clouds",
        "sunset snow",
    ],
}

SEASON_ALIASES: dict[str, str] = {
    "spring": "spring",
    "春": "spring",
    "summer": "summer",
    "夏": "summer",
    "autumn": "autumn",
    "fall": "autumn",
    "秋": "autumn",
    "winter": "winter",
    "冬": "winter",
}

EXCLUDED_AI_TAGS: frozenset[str] = frozenset({
    "ai-generated",
    "ai-assisted",
    "ai_generated",
    "ai_assisted",
    "stable_diffusion",
    "novelai",
    "midjourney",
    "nijijourney",
})

EXCLUDED_GAME_TAGS: frozenset[str] = frozenset({
    "game_cg",
    "screenshot",
    "visual_novel",
    "video_game_screenshot",
    "anime_screenshot",
    "game_asset",
    "sprites",
    "3d",
    "photo",
})

EXCLUDED_SOURCE_DOMAINS: tuple[str, ...] = (
    "okumono",
    "anibg",
    "aipict",
    "min-chi.material.jp",
)

_PIXIV_SOURCE_RE = re.compile(r"pixiv\.net/(?:[a-z]{2}/)?artworks/(\d+)")
_HEX_RE = re.compile(r"^#?[0-9a-fA-F]{6}$")


def parse_hex_color(value: str) -> tuple[int, int, int]:
    cleaned = value.strip().lstrip("#")
    if len(cleaned) == 3:
        cleaned = "".join(ch * 2 for ch in cleaned)
    if len(cleaned) != 6 or not re.fullmatch(r"[0-9a-fA-F]{6}", cleaned):
        raise ValueError(f"无效颜色格式：{value}")
    return int(cleaned[0:2], 16), int(cleaned[2:4], 16), int(cleaned[4:6], 16)


def format_hex_color(rgb: tuple[int, int, int]) -> str:
    r, g, b = (max(0, min(255, int(round(c)))) for c in rgb)
    return f"#{r:02X}{g:02X}{b:02X}"


def parse_crop_box(spec: str) -> tuple[float, float, float, float]:
    parts = [float(p.strip()) for p in spec.split(",")]
    if len(parts) != 4:
        raise ValueError(f"裁切框必须为 left,top,right,bottom 四个 0~1 数值：{spec}")
    left, top, right, bottom = parts
    if not (0.0 <= left < right <= 1.0 and 0.0 <= top < bottom <= 1.0):
        raise ValueError(f"裁切框范围非法：{spec}")
    return left, top, right, bottom


def resolve_season(season: str) -> str:
    key = season.strip().lower()
    if key not in SEASON_ALIASES:
        raise ValueError(f"不支持的季节预设：{season}（可选：spring/summer/autumn/winter）")
    return SEASON_ALIASES[key]


def http_get_bytes(url: str, timeout: int = 15) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def _font_supports_cjk(font: Any) -> bool:
    """Verify a loaded Pillow font renders distinct non-blank non-'?' glyphs for CJK characters."""
    def _render(ch: str) -> Image.Image:
        canvas = Image.new("L", (48, 48), 0)
        ImageDraw.Draw(canvas).text((6, 6), ch, fill=255, font=font)
        return canvas

    try:
        im1 = _render("秋")
        im2 = _render("月")
        im_q = _render("?")
    except Exception:
        return False
    if im1.getbbox() is None or im2.getbbox() is None:
        return False
    return (
        ImageChops.difference(im1, im2).getbbox() is not None
        and ImageChops.difference(im1, im_q).getbbox() is not None
        and ImageChops.difference(im2, im_q).getbbox() is not None
    )


def load_cjk_font(size: int = 15) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    """Probe cross-platform CJK TrueType/OpenType fonts so UTF-8 artist names never render as '????'."""
    win_fonts = pathlib.Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"
    candidates: list[str | pathlib.Path] = [
        win_fonts / "msyh.ttc",
        win_fonts / "msyhbd.ttc",
        win_fonts / "simhei.ttf",
        win_fonts / "simsun.ttc",
        win_fonts / "YuGothM.ttc",
        win_fonts / "meiryo.ttc",
        win_fonts / "msgothic.ttc",
        win_fonts / "Deng.ttf",
        pathlib.Path("/System/Library/Fonts/PingFang.ttc"),
        pathlib.Path("/System/Library/Fonts/Hiragino Sans GB.ttc"),
        pathlib.Path("/System/Library/Fonts/STHeiti Medium.ttc"),
        pathlib.Path("/Library/Fonts/Arial Unicode.ttf"),
        pathlib.Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"),
        pathlib.Path("/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc"),
        pathlib.Path("/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc"),
        pathlib.Path("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc"),
        pathlib.Path("/usr/share/fonts/truetype/wqy/wqy-microhei.ttc"),
        pathlib.Path("/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf"),
        "msyh.ttc",
        "simhei.ttf",
        "NotoSansCJK-Regular.ttc",
        "PingFang.ttc",
    ]
    for cand in candidates:
        if isinstance(cand, pathlib.Path) and not cand.is_file():
            continue
        try:
            font = ImageFont.truetype(str(cand), size=size)
            if _font_supports_cjk(font):
                return font
        except Exception:
            continue
    return ImageFont.load_default()


def _extract_pixiv_id(post: dict[str, Any]) -> int | None:
    raw = post.get("pixiv_id")
    if raw is not None and str(raw).strip().isdigit():
        val = int(raw)
        if val > 0:
            return val
    source = str(post.get("source") or "")
    match = _PIXIV_SOURCE_RE.search(source)
    if match:
        return int(match.group(1))
    return None


def filter_pixiv_posts(
    posts: Iterable[dict[str, Any]],
    *,
    min_side: int = DEFAULT_MIN_SIDE,
    max_aspect: float = 2.6,
    require_pixiv: bool = True,
) -> list[dict[str, Any]]:
    """Filter public post records to non-AI, non-game-asset, general-rating, >=min_side illustrations."""
    filtered: list[dict[str, Any]] = []
    seen: set[int] = set()
    for post in posts:
        if not isinstance(post, dict):
            continue
        rating = str(post.get("rating") or "g").lower()
        if rating != "g":
            continue
        tag_str = f"{post.get('tag_string') or ''} {post.get('tags') or ''}".lower()
        tag_tokens = set(tag_str.split())
        if tag_tokens & EXCLUDED_AI_TAGS:
            continue
        if tag_tokens & EXCLUDED_GAME_TAGS:
            continue
        if post.get("aiType") == 2 or post.get("illust_ai_type") == 2:
            continue
        source_lower = str(post.get("source") or "").lower()
        if any(domain in source_lower for domain in EXCLUDED_SOURCE_DOMAINS):
            continue
        pixiv_id = _extract_pixiv_id(post)
        if require_pixiv and not pixiv_id:
            continue
        w = int(post.get("image_width") or post.get("width") or 0)
        h = int(post.get("image_height") or post.get("height") or 0)
        if min(w, h) <= 0 or max(w, h) < min_side:
            continue
        if max(w / h, h / w) > max_aspect:
            continue
        key = int(pixiv_id or post.get("id") or 0)
        if key in seen:
            continue
        seen.add(key)
        normalized = dict(post)
        if pixiv_id is not None:
            normalized["pixiv_id"] = pixiv_id
        normalized["image_width"] = w
        normalized["image_height"] = h
        filtered.append(normalized)
    filtered.sort(
        key=lambda item: (int(item.get("fav_count") or 0), int(item.get("score") or 0)),
        reverse=True,
    )
    return filtered


def search_pixiv_candidates(
    queries: list[str],
    *,
    limit_per_query: int = 40,
    min_side: int = DEFAULT_MIN_SIDE,
    max_items: int = 24,
    require_pixiv: bool = True,
    fetcher: Callable[[str], bytes] | None = None,
) -> list[dict[str, Any]]:
    """Query Safebooru API and fail loudly on non-list error payloads (e.g., >2 tag limit)."""
    fetch = fetcher or http_get_bytes
    merged: dict[int, dict[str, Any]] = {}
    for tags in queries:
        qs = urllib.parse.urlencode({"tags": tags, "limit": limit_per_query})
        raw = fetch(f"{SAFEBOORU_API}?{qs}")
        payload = json.loads(raw.decode("utf-8"))
        if isinstance(payload, dict):
            msg = payload.get("message") or payload.get("error") or payload.get("reason") or json.dumps(payload, ensure_ascii=False)
            raise RuntimeError(f"Safebooru API 返回错误响应（查询 {tags!r}）：{msg}")
        if not isinstance(payload, list):
            raise RuntimeError(f"Safebooru API 返回异常非列表响应（查询 {tags!r}）：{type(payload).__name__}")
        for post in filter_pixiv_posts(payload, min_side=min_side, require_pixiv=require_pixiv):
            key = int(post.get("pixiv_id") or post.get("id") or 0)
            prev = merged.get(key)
            if prev is None or int(post.get("fav_count") or 0) > int(prev.get("fav_count") or 0):
                merged[key] = post
    ranked = sorted(
        merged.values(),
        key=lambda item: (int(item.get("fav_count") or 0), int(item.get("score") or 0)),
        reverse=True,
    )
    return ranked[:max_items]


def build_contact_sheet(
    items: list[tuple[str, Image.Image]],
    *,
    cols: int = 4,
    cell_w: int = 360,
    cell_h: int = 270,
    label_h: int = 32,
) -> Image.Image:
    """Build a dark-background contact sheet rendering full UTF-8 CJK labels."""
    font = load_cjk_font(size=14)
    if not items:
        return Image.new("RGB", (cell_w, cell_h + label_h), (24, 24, 24))
    actual_cols = max(1, min(cols, len(items)))
    rows = (len(items) + actual_cols - 1) // actual_cols
    row_h = cell_h + label_h
    sheet = Image.new("RGB", (actual_cols * cell_w, rows * row_h), (24, 24, 24))
    draw = ImageDraw.Draw(sheet)
    for idx, (label, img) in enumerate(items):
        r_i, c_i = divmod(idx, actual_cols)
        x0, y0 = c_i * cell_w, r_i * row_h
        thumb = img.convert("RGB")
        thumb.thumbnail((cell_w - 10, cell_h - 10), Image.Resampling.LANCZOS)
        sheet.paste(thumb, (x0 + (cell_w - thumb.width) // 2, y0 + (cell_h - thumb.height) // 2))
        text = str(label).strip()[:56]
        draw.text((x0 + 8, y0 + cell_h + 6), text, fill=(242, 242, 242), font=font)
    return sheet


def fit_cover(
    image: Image.Image,
    target_w: int = POSTER_W,
    target_h: int = POSTER_H,
) -> Image.Image:
    """Scale image proportionally (cover) and center-crop to exact target_w x target_h RGBA."""
    rgba = image.convert("RGBA")
    if rgba.size == (target_w, target_h):
        return rgba
    sw, sh = rgba.size
    if sw <= 0 or sh <= 0:
        raise ValueError(f"无效图片尺寸：{rgba.size}")
    scale = max(target_w / sw, target_h / sh)
    nw = max(target_w, int(round(sw * scale)))
    nh = max(target_h, int(round(sh * scale)))
    resized = rgba.resize((nw, nh), Image.Resampling.LANCZOS)
    cx = (nw - target_w) // 2
    cy = (nh - target_h) // 2
    return resized.crop((cx, cy, cx + target_w, cy + target_h))


def safe_alpha_composite(
    base: Image.Image,
    overlay: Image.Image,
    dest: tuple[int, int] = (0, 0),
) -> Image.Image:
    """Alpha-composite overlay onto base safely even when dest has negative or out-of-bounds coords."""
    dx, dy = int(dest[0]), int(dest[1])
    bw, bh = base.size
    ow, oh = overlay.size
    src_x0 = max(0, -dx)
    src_y0 = max(0, -dy)
    dst_x0 = max(0, dx)
    dst_y0 = max(0, dy)
    inter_w = min(ow - src_x0, bw - dst_x0)
    inter_h = min(oh - src_y0, bh - dst_y0)
    if inter_w <= 0 or inter_h <= 0:
        return base
    ov = overlay.convert("RGBA")
    if src_x0 != 0 or src_y0 != 0 or inter_w != ow or inter_h != oh:
        ov = ov.crop((src_x0, src_y0, src_x0 + inter_w, src_y0 + inter_h))
    base.alpha_composite(ov, dest=(dst_x0, dst_y0))
    return base


def auto_scenic_crop_box(
    image: Image.Image,
    *,
    side: str = "right",
    target_w: int = POSTER_W,
    target_h: int = POSTER_H,
) -> tuple[float, float, float, float]:
    """Compute a normalized 2:3 scenic corner box that pushes subject characters out of frame."""
    iw, ih = image.size
    if iw <= 0 or ih <= 0:
        raise ValueError(f"无效图片尺寸：{image.size}")
    target_ratio = target_w / target_h
    img_ratio = iw / ih

    if img_ratio >= target_ratio:
        crop_w_norm = min(1.0, (ih * target_ratio) / iw)
        if side in ("right", "top-right", "bottom-right"):
            x0, x1 = max(0.0, 1.0 - crop_w_norm), 1.0
        elif side == "left":
            x0, x1 = 0.0, crop_w_norm
        else:
            margin = (1.0 - crop_w_norm) / 2.0
            x0, x1 = margin, 1.0 - margin
        y0, y1 = 0.0, 1.0
    else:
        crop_h_norm = min(1.0, (iw / target_ratio) / ih)
        x0, x1 = 0.0, 1.0
        if side == "bottom-right":
            y0, y1 = max(0.0, 1.0 - crop_h_norm), 1.0
        elif side == "center":
            margin = (1.0 - crop_h_norm) / 2.0
            y0, y1 = margin, 1.0 - margin
        else:
            y0, y1 = 0.0, crop_h_norm
    return (x0, y0, x1, y1)


def crop_scenic_corner(
    image: Image.Image,
    box_norm: tuple[float, float, float, float],
    *,
    target_w: int = POSTER_W,
    target_h: int = POSTER_H,
) -> tuple[Image.Image, tuple[int, int]]:
    iw, ih = image.size
    x0 = max(0, min(iw - 1, int(round(box_norm[0] * iw))))
    y0 = max(0, min(ih - 1, int(round(box_norm[1] * ih))))
    x1 = max(x0 + 1, min(iw, int(round(box_norm[2] * iw))))
    y1 = max(y0 + 1, min(ih, int(round(box_norm[3] * ih))))
    sub = image.crop((x0, y0, x1, y1)).convert("RGBA")
    sw, sh = sub.size
    return fit_cover(sub, target_w=target_w, target_h=target_h), (sw, sh)


def recolor_header_bar(fg_rgba: Image.Image, target_rgb: tuple[int, int, int]) -> Image.Image:
    """Losslessly recolor the right title bar while keeping white text crisp."""
    out = fg_rgba.convert("RGBA").copy()
    px = out.load()
    tr, tg, tb = target_rgb
    for y in range(0, min(HEADER_Y1, out.height)):
        for x in range(HEADER_X0, out.width):
            r, g, b, a = px[x, y]
            if a == 0:
                continue
            t = max(0.0, min(1.0, (0.299 * r + 0.587 * g + 0.114 * b) / 255.0))
            px[x, y] = (
                int(round((1.0 - t) * tr + t * 255.0)),
                int(round((1.0 - t) * tg + t * 255.0)),
                int(round((1.0 - t) * tb + t * 255.0)),
                a,
            )
    return out


def add_drop_shadow_with_pad(
    image_rgba: Image.Image,
    *,
    blur_radius: float = 3.0,
    opacity: float = 0.45,
    offset: tuple[int, int] = (0, 0),
    pad: int | None = None,
) -> tuple[Image.Image, int]:
    """Attach a tight drop shadow (default distance=0, blur=3px) and return (shadowed_img, pad)."""
    rgba = image_rgba.convert("RGBA")
    actual_pad = (
        DEFAULT_SHADOW_PAD
        if pad is None
        else max(0, int(pad))
    )
    actual_pad = max(actual_pad, int(math.ceil(blur_radius * 4)) + max(abs(offset[0]), abs(offset[1])))
    cw, ch = rgba.width + actual_pad * 2, rgba.height + actual_pad * 2
    canvas = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    alpha = rgba.split()[3].point(lambda v: int(round(v * opacity)))
    shadow = Image.new("RGBA", rgba.size, (20, 12, 8, 255))
    shadow.putalpha(alpha)
    sh_layer = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    sh_layer.paste(shadow, (actual_pad + offset[0], actual_pad + offset[1]))
    if blur_radius > 0:
        sh_layer = sh_layer.filter(ImageFilter.GaussianBlur(radius=blur_radius))
    canvas = Image.alpha_composite(canvas, sh_layer)
    fg_layer = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    fg_layer.paste(rgba, (actual_pad, actual_pad))
    return Image.alpha_composite(canvas, fg_layer), actual_pad


def add_drop_shadow(
    image_rgba: Image.Image,
    *,
    blur_radius: float = 3.0,
    opacity: float = 0.45,
    offset: tuple[int, int] = (0, 0),
) -> Image.Image:
    shadowed, _ = add_drop_shadow_with_pad(
        image_rgba, blur_radius=blur_radius, opacity=opacity, offset=offset
    )
    return shadowed


def _is_near_white(r: int, g: int, b: int, white_threshold: int = 236, max_chroma: int = 30) -> bool:
    hi = max(r, g, b)
    lo = min(r, g, b)
    return lo >= white_threshold and (hi - lo) <= max_chroma


def has_opaque_white_background(image: Image.Image, white_threshold: int = 236) -> bool:
    """Detect whether an image lacks transparent background and sits on an opaque white canvas."""
    has_alpha = image.mode in ("RGBA", "LA", "PA") or "transparency" in image.info
    rgba = image.convert("RGBA")
    if has_alpha:
        min_alpha, _ = rgba.split()[3].getextrema()
        if min_alpha < 245:
            return False
    w, h = rgba.size
    if w == 0 or h == 0:
        return False
    px = rgba.load()
    sample_pts = [
        (0, 0),
        (w - 1, 0),
        (0, h - 1),
        (w - 1, h - 1),
        (w // 2, 0),
        (w // 2, h - 1),
        (0, h // 2),
        (w - 1, h // 2),
    ]
    white_hits = sum(
        1 for x, y in sample_pts if _is_near_white(*px[x, y][:3], white_threshold=white_threshold)
    )
    return white_hits >= 5


def remove_white_background(
    image: Image.Image,
    *,
    white_threshold: int = 236,
    max_chroma: int = 32,
) -> Image.Image:
    """Flood-fill exterior near-white background from canvas edges to alpha=0 while keeping interior highlights."""
    rgba = image.convert("RGBA")
    w, h = rgba.size
    if w == 0 or h == 0:
        return rgba
    raw = bytearray(rgba.tobytes())
    bg_mask = bytearray(w * h)
    queue: deque[int] = deque()

    def _try_enqueue(x: int, y: int) -> None:
        idx = y * w + x
        if bg_mask[idx]:
            return
        off = idx * 4
        if _is_near_white(raw[off], raw[off + 1], raw[off + 2], white_threshold, max_chroma):
            bg_mask[idx] = 1
            queue.append(idx)

    for x in range(w):
        _try_enqueue(x, 0)
        _try_enqueue(x, h - 1)
    for y in range(h):
        _try_enqueue(0, y)
        _try_enqueue(w - 1, y)

    while queue:
        cur = queue.popleft()
        cy, cx = divmod(cur, w)
        for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
            if 0 <= nx < w and 0 <= ny < h:
                nidx = ny * w + nx
                if not bg_mask[nidx]:
                    off = nidx * 4
                    if _is_near_white(raw[off], raw[off + 1], raw[off + 2], white_threshold, max_chroma):
                        bg_mask[nidx] = 1
                        queue.append(nidx)

    # Clear exterior white background pixels and soften 1px JPEG white fringe directly touching background
    fringe_thresh = max(180, white_threshold - 28)
    for idx in range(w * h):
        off = idx * 4
        if bg_mask[idx]:
            raw[off + 3] = 0
        else:
            r, g, b = raw[off], raw[off + 1], raw[off + 2]
            if min(r, g, b) >= fringe_thresh and (max(r, g, b) - min(r, g, b)) <= max_chroma + 18:
                cy, cx = divmod(idx, w)
                touches_bg = False
                for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
                    if 0 <= nx < w and 0 <= ny < h and bg_mask[ny * w + nx]:
                        touches_bg = True
                        break
                if touches_bg:
                    lum = (r + g + b) / 3.0
                    ratio = max(0.0, min(1.0, (255.0 - lum) / max(1.0, 255.0 - fringe_thresh)))
                    raw[off + 3] = int(round(raw[off + 3] * ratio))

    return Image.frombytes("RGBA", (w, h), bytes(raw))


def split_transparent_components(
    image_rgba: Image.Image,
    *,
    alpha_threshold: int = 16,
    min_pixels: int = 400,
    padding: int = 2,
    white_bg: bool | None = None,
    white_threshold: int = 236,
) -> list[tuple[tuple[int, int, int, int], Image.Image]]:
    """Split opaque connected components from transparent or white-bg hand-drawn art without scipy."""
    should_dewhite = white_bg if white_bg is not None else has_opaque_white_background(image_rgba, white_threshold)
    rgba = (
        remove_white_background(image_rgba, white_threshold=white_threshold)
        if should_dewhite
        else image_rgba.convert("RGBA")
    )
    w, h = rgba.size
    alpha = rgba.split()[3].tobytes()
    visited = bytearray(w * h)
    components: list[tuple[tuple[int, int, int, int], Image.Image]] = []
    src_px = rgba.load()
    pad = max(0, int(padding))

    for y in range(h):
        row_off = y * w
        for x in range(w):
            idx = row_off + x
            if visited[idx] or alpha[idx] <= alpha_threshold:
                continue
            stack = [idx]
            visited[idx] = 1
            pixels: list[int] = []
            min_x = max_x = x
            min_y = max_y = y
            while stack:
                cur = stack.pop()
                pixels.append(cur)
                cy, cx = divmod(cur, w)
                if cx < min_x:
                    min_x = cx
                if cx > max_x:
                    max_x = cx
                if cy < min_y:
                    min_y = cy
                if cy > max_y:
                    max_y = cy
                for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
                    if 0 <= nx < w and 0 <= ny < h:
                        nidx = ny * w + nx
                        if not visited[nidx] and alpha[nidx] > alpha_threshold:
                            visited[nidx] = 1
                            stack.append(nidx)
            if len(pixels) < min_pixels:
                continue
            cw, ch = max_x - min_x + 1 + pad * 2, max_y - min_y + 1 + pad * 2
            crop = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
            dst_px = crop.load()
            for p_idx in pixels:
                py, px_i = divmod(p_idx, w)
                dst_px[px_i - min_x + pad, py - min_y + pad] = src_px[px_i, py]
            components.append(((min_x, min_y, max_x + 1, max_y + 1), crop))

    components.sort(key=lambda item: (item[0][1], item[0][0]))
    return components


def extract_recommended_palette(
    bg_image: Image.Image,
    *,
    max_swatches: int = 5,
) -> dict[str, Any]:
    """Sample upper/mid regions of background image, rejecting muddy grays, to suggest header & stroke hexes."""
    rgb = bg_image.convert("RGB").resize((120, 180), Image.Resampling.BILINEAR)
    w, h = rgb.size
    px = rgb.load()

    def _collect_buckets(y_start: int, y_end: int) -> list[tuple[float, tuple[int, int, int]]]:
        buckets: dict[tuple[int, int, int], list[int]] = {}
        for y in range(y_start, y_end):
            for x in range(w):
                r, g, b = px[x, y]
                hue, sat, val = colorsys.rgb_to_hsv(r / 255.0, g / 255.0, b / 255.0)
                if val < 0.16 or val > 0.94:
                    continue
                if sat < 0.08:
                    continue
                # Avoid muddy low-saturation yellow-brown ("dirty ochre")
                if 0.06 <= hue <= 0.15 and sat < 0.42 and 0.28 <= val <= 0.68:
                    continue
                key = (r // 16, g // 16, b // 16)
                acc = buckets.get(key)
                if acc is None:
                    buckets[key] = [r, g, b, 1]
                else:
                    acc[0] += r
                    acc[1] += g
                    acc[2] += b
                    acc[3] += 1

        ranked: list[tuple[float, tuple[int, int, int]]] = []
        for r_sum, g_sum, b_sum, cnt in buckets.values():
            mr, mg, mb = int(round(r_sum / cnt)), int(round(g_sum / cnt)), int(round(b_sum / cnt))
            lum = (0.299 * mr + 0.587 * mg + 0.114 * mb) / 255.0
            _, sat, _ = colorsys.rgb_to_hsv(mr / 255.0, mg / 255.0, mb / 255.0)
            # Prefer readable contrast behind white header text (lum ~ 0.25..0.60)
            lum_bonus = 1.25 if 0.22 <= lum <= 0.62 else 0.75
            score = cnt * (0.6 + sat) * lum_bonus
            ranked.append((score, (mr, mg, mb)))
        ranked.sort(key=lambda item: item[0], reverse=True)
        return ranked

    upper = _collect_buckets(0, int(h * 0.42))
    mid = _collect_buckets(int(h * 0.40), int(h * 0.78))
    combined = upper + mid

    swatches: list[tuple[int, int, int]] = []
    for _, color in combined:
        if all(
            abs(color[0] - prev[0]) + abs(color[1] - prev[1]) + abs(color[2] - prev[2]) >= 55
            for prev in swatches
        ):
            swatches.append(color)
        if len(swatches) >= max_swatches:
            break

    if not swatches:
        swatches = [(78, 107, 138), (200, 100, 59), (61, 90, 69)]

    header_rgb = swatches[0]
    # Pick a warm/soft harmonious stroke color from midtone swatches or soften header color
    stroke_rgb = swatches[1] if len(swatches) > 1 else header_rgb
    sh, ss, sv = colorsys.rgb_to_hsv(stroke_rgb[0] / 255.0, stroke_rgb[1] / 255.0, stroke_rgb[2] / 255.0)
    soft_s = max(0.28, min(0.58, ss * 0.85))
    soft_v = max(0.45, min(0.72, sv * 0.88))
    sr, sg, sb = colorsys.hsv_to_rgb(sh, soft_s, soft_v)
    soft_stroke_rgb = (int(round(sr * 255)), int(round(sg * 255)), int(round(sb * 255)))

    return {
        "recommendedHeaderColor": format_hex_color(header_rgb),
        "recommendedStrokeColor": format_hex_color(soft_stroke_rgb),
        "candidates": [format_hex_color(c) for c in swatches],
    }


def build_comparison_sheet(
    items: list[tuple[str, Image.Image]],
    *,
    tile_w: int = 800,
    tile_h: int = 1200,
    cols: int | None = None,
    label_h: int = 40,
    gap: int = 16,
) -> Image.Image:
    """Build a multi-candidate gap-preview comparison sheet (like final_6_psd_sheet.jpg)."""
    font = load_cjk_font(size=20)
    if not items:
        return Image.new("RGB", (tile_w, tile_h + label_h), (24, 24, 24))
    n = len(items)
    if cols is None:
        cols = 2 if n <= 4 else 3
    cols = max(1, min(cols, n))
    rows = (n + cols - 1) // cols
    cell_w = tile_w
    cell_h = tile_h + label_h
    sheet_w = cols * cell_w + (cols + 1) * gap
    sheet_h = rows * cell_h + (rows + 1) * gap
    sheet = Image.new("RGB", (sheet_w, sheet_h), (20, 22, 26))
    draw = ImageDraw.Draw(sheet)

    for idx, (label, img) in enumerate(items):
        r_i, c_i = divmod(idx, cols)
        x0 = gap + c_i * (cell_w + gap)
        y0 = gap + r_i * (cell_h + gap)
        resized = img.convert("RGB").resize((tile_w, tile_h), Image.Resampling.LANCZOS)
        sheet.paste(resized, (x0, y0 + label_h))
        draw.rectangle((x0, y0, x0 + tile_w - 1, y0 + label_h - 1), fill=(32, 36, 44))
        draw.text((x0 + 10, y0 + 8), str(label)[:52], fill=(242, 244, 248), font=font)
    return sheet


def build_clearance_strip(
    ranking_paths: list[pathlib.Path],
    *,
    bg_canvas: Image.Image | None = None,
    header_rgb: tuple[int, int, int] | None = None,
    top_right_prop: Image.Image | None = None,
    top_right_pos: tuple[int, int] = (1120, 126),
    top_right_pad: int = 0,
    bottom_left_prop: Image.Image | None = None,
    bottom_left_pos: tuple[int, int] = (-20, 1620),
    bottom_left_pad: int = 0,
) -> Image.Image:
    """Build a 1:1 resolution corner clearance check strip across all ranking PNGs (TR and/or BL)."""
    if not ranking_paths:
        raise ValueError("ranking_paths 不能为空")

    with Image.open(ranking_paths[0]) as first_im:
        board_w, board_h = first_im.size
    if board_w <= 0 or board_h <= 0:
        board_w, board_h = POSTER_W, POSTER_H

    show_tr = top_right_prop is not None or bottom_left_prop is None
    show_bl = bottom_left_prop is not None or top_right_prop is None

    crop_w = min(480, board_w)
    crop_h = min(240, board_h)
    tr_box = (board_w - crop_w, 0, board_w, crop_h)
    bl_box = (0, board_h - crop_h, crop_w, board_h)

    col_gap = 8
    label_h = 26
    strip_w = (crop_w * 2 + col_gap) if (show_tr and show_bl) else crop_w
    row_h = label_h + crop_h
    strip = Image.new("RGB", (strip_w, len(ranking_paths) * row_h), (24, 26, 30))
    draw = ImageDraw.Draw(strip)
    font = load_cjk_font(size=14)

    bg_base = (
        fit_cover(bg_canvas, board_w, board_h)
        if bg_canvas is not None
        else Image.new("RGBA", (board_w, board_h), (78, 107, 138, 255))
    )

    prop_layer = Image.new("RGBA", (board_w, board_h), (0, 0, 0, 0))
    if top_right_prop is not None:
        safe_alpha_composite(
            prop_layer,
            top_right_prop,
            (top_right_pos[0] - top_right_pad, top_right_pos[1] - top_right_pad),
        )
    if bottom_left_prop is not None:
        safe_alpha_composite(
            prop_layer,
            bottom_left_prop,
            (bottom_left_pos[0] - bottom_left_pad, bottom_left_pos[1] - bottom_left_pad),
        )

    for idx, path in enumerate(ranking_paths):
        fg = Image.open(path).convert("RGBA")
        if fg.size != (board_w, board_h):
            fg = fg.resize((board_w, board_h), Image.Resampling.LANCZOS)
        if header_rgb is not None:
            fg = recolor_header_bar(fg, header_rgb)
        comp = Image.alpha_composite(bg_base, fg)
        if top_right_prop is not None or bottom_left_prop is not None:
            comp = Image.alpha_composite(comp, prop_layer)
        comp_rgb = comp.convert("RGB")

        y_row = idx * row_h
        draw.rectangle((0, y_row, strip_w - 1, y_row + label_h - 1), fill=(36, 40, 48))
        if show_tr and show_bl:
            draw.text((8, y_row + 5), f"{path.name} · 右上角 (1:1)", fill=(238, 240, 244), font=font)
            draw.text((crop_w + col_gap + 8, y_row + 5), f"{path.name} · 左下角 (1:1)", fill=(238, 240, 244), font=font)
            strip.paste(comp_rgb.crop(tr_box), (0, y_row + label_h))
            strip.paste(comp_rgb.crop(bl_box), (crop_w + col_gap, y_row + label_h))
        elif show_tr:
            draw.text((8, y_row + 5), f"{path.name} · 右上角 (1:1)", fill=(238, 240, 244), font=font)
            strip.paste(comp_rgb.crop(tr_box), (0, y_row + label_h))
        else:
            draw.text((8, y_row + 5), f"{path.name} · 左下角 (1:1)", fill=(238, 240, 244), font=font)
            strip.paste(comp_rgb.crop(bl_box), (0, y_row + label_h))
    return strip


def _prepare_prop(
    path: str,
    *,
    width: int = 0,
    shadow: bool = False,
) -> tuple[Image.Image | None, int]:
    if not path:
        return None, 0
    prop = Image.open(path).convert("RGBA")
    if width and width > 0 and prop.width != width:
        nw = int(width)
        nh = max(1, int(round(nw * prop.height / max(1, prop.width))))
        prop = prop.resize((nw, nh), Image.Resampling.LANCZOS)
    if shadow:
        return add_drop_shadow_with_pad(prop, blur_radius=3.0, opacity=0.45, offset=(0, 0))
    return prop, 0


def cmd_search_bg(args: argparse.Namespace) -> None:
    queries: list[str] = []
    season_key: str | None = None
    if args.season:
        season_key = resolve_season(args.season)
        queries.extend(SEASON_PRESETS[season_key])
    if args.tags:
        queries.extend(args.tags)
    if not queries:
        raise SystemExit("错误：请至少指定 --season（spring/summer/autumn/winter）或 --tags 检索标签。")

    out_dir = pathlib.Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    posts = search_pixiv_candidates(
        queries,
        limit_per_query=args.limit,
        min_side=args.min_side,
        max_items=args.max_items,
    )

    thumbs: list[tuple[str, Image.Image]] = []
    failed_thumbnails: list[dict[str, Any]] = []
    for post in posts:
        url = (
            post.get("preview_file_url")
            or post.get("sample_file_url")
            or post.get("preview_url")
            or post.get("sample_url")
            or post.get("large_file_url")
            or post.get("file_url")
        )
        if not url:
            failed_thumbnails.append({"pixiv_id": post.get("pixiv_id"), "url": "", "error": "missing thumbnail url"})
            continue
        try:
            im = Image.open(io.BytesIO(http_get_bytes(url)))
            artist = str(
                post.get("tag_string_artist")
                or post.get("artist")
                or post.get("author")
                or post.get("owner")
                or ""
            ).strip()[:20]
            label = f"p:{post.get('pixiv_id')} {post['image_width']}x{post['image_height']} {artist}".strip()
            thumbs.append((label, im))
        except Exception as exc:
            err_info = {"pixiv_id": post.get("pixiv_id"), "url": url, "error": str(exc)}
            failed_thumbnails.append(err_info)
            print(f"[warn] 缩略图下载失败 p:{post.get('pixiv_id')} ({url}): {exc}", file=sys.stderr)

    meta_payload = {
        "season": season_key,
        "queries": queries,
        "min_side": args.min_side,
        "count": len(posts),
        "candidates": posts,
        "failed_thumbnails": failed_thumbnails,
    }
    meta_path = out_dir / "candidates.json"
    meta_path.write_text(json.dumps(meta_payload, ensure_ascii=False, indent=2), encoding="utf-8")

    sheet = build_contact_sheet(thumbs)
    sheet_path = out_dir / "contact_sheet.jpg"
    sheet.save(sheet_path, quality=92)
    print(
        f"Saved {len(posts)} candidates ({len(thumbs)} thumbnails, {len(failed_thumbnails)} failed) "
        f"-> {meta_path} and {sheet_path}"
    )


def _expand_preview_inputs(raw_inputs: list[str], default_side: str, default_crop: str) -> list[dict[str, Any]]:
    exts = {".png", ".jpg", ".jpeg", ".webp"}
    entries: list[dict[str, Any]] = []
    for item in raw_inputs:
        p = pathlib.Path(item)
        if p.is_dir():
            for child in sorted(p.iterdir()):
                if child.is_file() and child.suffix.lower() in exts:
                    entries.append({"path": child, "label": child.stem, "crop": default_crop, "side": default_side})
        elif p.is_file() and p.suffix.lower() == ".json":
            spec = json.loads(p.read_text(encoding="utf-8"))
            rows = spec if isinstance(spec, list) else spec.get("candidates", [])
            for row in rows:
                img_path = pathlib.Path(row.get("path") or row.get("image") or row.get("file"))
                row_crop = str(row.get("crop") or "")
                row_side = str(row.get("side") or row.get("anchor") or default_side)
                if row_crop in ("right", "left", "center", "top-right", "bottom-right"):
                    row_side = row_crop
                    row_crop = ""
                entries.append({
                    "path": img_path,
                    "label": str(row.get("label") or row.get("name") or img_path.stem),
                    "crop": row_crop or default_crop,
                    "side": row_side,
                })
        else:
            entries.append({"path": p, "label": p.stem, "crop": default_crop, "side": default_side})
    return entries


def cmd_preview_bg(args: argparse.Namespace) -> None:
    fg = Image.open(args.ranking_png).convert("RGBA")
    if args.header_color:
        fg = recolor_header_bar(fg, parse_hex_color(args.header_color))

    entries = _expand_preview_inputs(args.images, args.side, args.crop)
    if not entries:
        raise SystemExit("错误：未找到可预览的候选背景图。")

    out_target = pathlib.Path(args.out_dir)
    explicit_sheet_file: pathlib.Path | None = None
    if out_target.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp"):
        explicit_sheet_file = out_target
        out_dir = out_target.parent
    else:
        out_dir = out_target
    out_dir.mkdir(parents=True, exist_ok=True)

    previews: list[tuple[str, Image.Image]] = []
    summary: list[dict[str, Any]] = []
    single_mode = len(entries) == 1

    for entry in entries:
        src_path: pathlib.Path = entry["path"]
        src = Image.open(src_path)
        box = (
            parse_crop_box(entry["crop"])
            if entry["crop"]
            else auto_scenic_crop_box(src, side=entry["side"], target_w=fg.width, target_h=fg.height)
        )
        bg_cropped, native_crop = crop_scenic_corner(src, box, target_w=fg.width, target_h=fg.height)
        comp = Image.alpha_composite(bg_cropped, fg).convert("RGB")

        stem = src_path.stem
        prev_out = out_dir / f"{stem}_preview.jpg"
        if single_mode:
            comp.save(prev_out, quality=90)
        else:
            comp.resize((600, 900), Image.Resampling.LANCZOS).save(prev_out, quality=84)

        bg_out_str = ""
        if single_mode or args.save_bg:
            bg_out = out_dir / f"{stem}_bg_{fg.width}x{fg.height}.png"
            bg_cropped.convert("RGB").save(bg_out, "PNG", optimize=True)
            bg_out_str = bg_out.name

        label = f"{entry['label']} ({native_crop[0]}x{native_crop[1]})"
        previews.append((label, comp))
        summary.append({
            "source": str(src_path),
            "sourceSize": list(src.size),
            "nativeCropSize": list(native_crop),
            "cropBox": [round(v, 4) for v in box],
            "previewFile": prev_out.name,
            "croppedBgFile": bg_out_str,
        })

    if explicit_sheet_file is not None:
        sheet = build_comparison_sheet(previews) if len(previews) > 1 else previews[0][1]
        save_kwargs = {"quality": 92} if explicit_sheet_file.suffix.lower() in (".jpg", ".jpeg") else {}
        sheet.save(explicit_sheet_file, **save_kwargs)
        print(f"Saved preview sheet ({len(previews)} candidates) -> {explicit_sheet_file}")
    elif len(previews) > 1:
        sheet = build_comparison_sheet(previews)
        sheet_path = out_dir / "comparison_sheet.jpg"
        sheet.save(sheet_path, quality=92)
        (out_dir / "preview_summary.json").write_text(
            json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        print(f"Saved {len(previews)} candidate previews + comparison sheet -> {sheet_path}")
    else:
        print(f"Cropped {summary[0]['sourceSize']} -> native {tuple(summary[0]['nativeCropSize'])} -> {out_dir}")


def cmd_split_props(args: argparse.Namespace) -> None:
    out_dir = pathlib.Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    src = Image.open(args.image)
    white_bg_mode: bool | None = True if args.white_bg else None
    parts = split_transparent_components(
        src,
        alpha_threshold=args.alpha_threshold,
        min_pixels=args.min_pixels,
        padding=args.padding,
        white_bg=white_bg_mode,
        white_threshold=args.white_threshold,
    )
    thumbs: list[tuple[str, Image.Image]] = []
    manifest: list[dict[str, Any]] = []
    for idx, (bbox, crop) in enumerate(parts, 1):
        out_img = add_drop_shadow(crop) if args.shadow else crop
        out_path = out_dir / f"prop_{idx:02d}.png"
        out_img.save(out_path, "PNG")
        thumbs.append((f"prop_{idx:02d} {crop.size[0]}x{crop.size[1]}", out_img))
        manifest.append({"file": out_path.name, "bbox": list(bbox), "size": list(out_img.size)})
    sheet = build_contact_sheet(thumbs, cols=4, cell_w=260, cell_h=240)
    sheet.save(out_dir / "props_contact_sheet.jpg", quality=90)
    (out_dir / "props_manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"Split {len(parts)} components -> {out_dir}")


def cmd_check_clearance(args: argparse.Namespace) -> None:
    rankings_target = pathlib.Path(args.rankings_dir)
    if rankings_target.is_file():
        ranking_paths = [rankings_target]
    else:
        ranking_paths = sorted(rankings_target.glob("*.png"))
    if not ranking_paths:
        raise SystemExit(f"目录中没有找到 PNG 文件：{args.rankings_dir}")

    bg = Image.open(args.bg).convert("RGBA") if args.bg else None
    header_rgb = parse_hex_color(args.header_color) if args.header_color else None
    tr_img, tr_pad = _prepare_prop(args.top_right_prop, width=args.top_right_width, shadow=args.shadow)
    bl_img, bl_pad = _prepare_prop(args.bottom_left_prop, width=args.bottom_left_width, shadow=args.shadow)

    strip = build_clearance_strip(
        ranking_paths,
        bg_canvas=bg,
        header_rgb=header_rgb,
        top_right_prop=tr_img,
        top_right_pos=(args.top_right_x, args.top_right_y),
        top_right_pad=tr_pad,
        bottom_left_prop=bl_img,
        bottom_left_pos=(args.bottom_left_x, args.bottom_left_y),
        bottom_left_pad=bl_pad,
    )
    out_path = pathlib.Path(args.output)
    if out_path.suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp"):
        out_path.mkdir(parents=True, exist_ok=True)
        out_path = out_path / "clearance_strip.png"
    else:
        out_path.parent.mkdir(parents=True, exist_ok=True)
    strip.save(out_path)
    print(f"Saved clearance strip ({len(ranking_paths)} posters) -> {out_path}")


def cmd_build_pack(args: argparse.Namespace) -> None:
    out_dir = pathlib.Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    season_key = resolve_season(args.season)
    pack_name = args.name.strip() or f"{season_key}-season-pack"

    bg_src = Image.open(args.bg)
    if args.crop:
        box = parse_crop_box(args.crop)
        bg_1200, native_crop = crop_scenic_corner(bg_src, box, target_w=POSTER_W, target_h=POSTER_H)
    elif bg_src.size == (POSTER_W, POSTER_H):
        bg_1200 = bg_src.convert("RGBA")
        native_crop = bg_src.size
        box = (0.0, 0.0, 1.0, 1.0)
    else:
        box = auto_scenic_crop_box(bg_src, side=args.side, target_w=POSTER_W, target_h=POSTER_H)
        bg_1200, native_crop = crop_scenic_corner(bg_src, box, target_w=POSTER_W, target_h=POSTER_H)

    bg_rel = "background.png"
    bg_1200.convert("RGB").save(out_dir / bg_rel, "PNG", optimize=True)

    palette = extract_recommended_palette(bg_1200)
    if args.header_color:
        palette["recommendedHeaderColor"] = format_hex_color(parse_hex_color(args.header_color))
    if args.stroke_color:
        palette["recommendedStrokeColor"] = format_hex_color(parse_hex_color(args.stroke_color))

    assets: dict[str, str] = {"background": bg_rel}

    if args.logo:
        logo_img = Image.open(args.logo).convert("RGBA")
        logo_rel = "logo.png"
        logo_img.save(out_dir / logo_rel, "PNG")
        assets["logo"] = logo_rel

    if args.top_right_prop:
        tr_img, _ = _prepare_prop(args.top_right_prop, width=args.top_right_width, shadow=args.shadow)
        assert tr_img is not None
        tr_rel = "prop_top_right.png"
        tr_img.save(out_dir / tr_rel, "PNG")
        assets["topRightProp"] = tr_rel

    if args.bottom_left_prop:
        bl_img, _ = _prepare_prop(args.bottom_left_prop, width=args.bottom_left_width, shadow=args.shadow)
        assert bl_img is not None
        bl_rel = "prop_bottom_left.png"
        bl_img.save(out_dir / bl_rel, "PNG")
        assets["bottomLeftProp"] = bl_rel

    manifest = {
        "schemaVersion": 1,
        "name": pack_name,
        "season": season_key,
        "target": "postprocess.html",
        "canvas": {"width": POSTER_W, "height": POSTER_H},
        "sourceBackground": {
            "originalSize": list(bg_src.size),
            "nativeCropSize": list(native_crop),
            "cropBox": [round(v, 4) for v in box],
        },
        "palette": palette,
        "assets": assets,
        "postprocessPreset": {
            "logoSlot": {"x": 0, "y": 0, "width": LOGO_W, "height": LOGO_H, "clipToBrandBlock": True},
            "decorations": {
                "topRight": {
                    "x": args.top_right_x,
                    "y": args.top_right_y,
                    "width": args.top_right_width or 70,
                    "dropShadow": {"distance": 0, "blur": 3, "opacity": 0.45},
                },
                "bottomLeft": {
                    "x": args.bottom_left_x,
                    "y": args.bottom_left_y,
                    "width": args.bottom_left_width or 220,
                    "dropShadow": {"distance": 0, "blur": 3, "opacity": 0.45},
                },
            },
            "footnote": {
                "fontFamily": "Noto Sans SC",
                "fontWeight": "Bold",
                "fontSize": 30,
                "tracking": 100,
                "lineHeight": 36,
                "fill": "#FFFFFF",
                "strokeColor": palette["recommendedStrokeColor"],
                "strokeWidth": 4,
                "align": "left-block-right-anchored",
            },
        },
    }
    manifest_path = out_dir / "pack-manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Built standard seasonal asset pack ({pack_name}) -> {out_dir}")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="季节海报素材检索、风景一角套版预览、手绘装饰拆件与标准素材包导出工具")
    sub = parser.add_subparsers(dest="command", required=True)

    p_search = sub.add_parser("search-bg", help="按四季标签预设或自定义标签检索高分辨率非 AI Pixiv 插画并生成 CJK 接触表")
    p_search.add_argument(
        "--season",
        choices=("spring", "summer", "autumn", "winter"),
        default=None,
        help="内置四季标签预设（春 spring / 夏 summer / 秋 autumn / 冬 winter，组合天空、云霞、树冠、黄昏等自然意象）",
    )
    p_search.add_argument("--tags", nargs="+", default=None, help="Safebooru 2-tag 查询列表（可与 --season 组合）")
    p_search.add_argument("--min-side", "--min-edge", dest="min_side", type=int, default=DEFAULT_MIN_SIDE, help="最低长边像素阈值（默认 2500px）")
    p_search.add_argument("--limit", type=int, default=40)
    p_search.add_argument("--max-items", type=int, default=24)
    p_search.add_argument("-o", "--out-dir", required=True, help="输出目录（保存 candidates.json 与 contact_sheet.jpg）")
    p_search.set_defaults(func=cmd_search_bg)

    p_prev = sub.add_parser("preview-bg", help="裁切单张或多张候选插画的风景一角，套入真实透明榜单 PNG 生成对比预览总表")
    p_prev.add_argument("images", nargs="+", help="候选插画路径（支持单张、4-6 张批量文件或候选图目录）")
    p_prev.add_argument("--ranking-png", "--board", dest="ranking_png", required=True, help="1200x1800 透明榜单 PNG 路径")
    p_prev.add_argument("--crop", default="", help="可选手工归一化裁切框 left,top,right,bottom（留空自动取风景一角）")
    p_prev.add_argument(
        "--side",
        choices=("right", "left", "center", "top-right", "bottom-right"),
        default="right",
        help="自动取风景一角方位（默认 right，将左侧主体人物推出画布）",
    )
    p_prev.add_argument("--header-color", default="", help="可选顶栏十六进制颜色（如 #4E6B8A）")
    p_prev.add_argument("--save-bg", action="store_true", help="批量模式下同时保存每张候选的裁切背景 PNG")
    p_prev.add_argument("-o", "--out-dir", required=True, help="输出目录或对比总表图片路径")
    p_prev.set_defaults(func=cmd_preview_bg)

    p_split = sub.add_parser("split-props", help="按连通域拆分多件手绘透明底或白底 PNG/JPG 装饰素材")
    p_split.add_argument("image", help="含多个独立物件的手绘透明底 PNG 或白底 PNG/JPG")
    p_split.add_argument("--white-bg", action="store_true", help="强制启用白底边缘泛洪去背（无透明通道的白底图也会自动触发）")
    p_split.add_argument("--white-threshold", type=int, default=236, help="白底判定亮度阈值（默认 236）")
    p_split.add_argument("--alpha-threshold", type=int, default=16)
    p_split.add_argument("--min-pixels", type=int, default=400)
    p_split.add_argument("--padding", type=int, default=2, help="拆分单件外圈透明留白像素（默认 2）")
    p_split.add_argument("--shadow", action="store_true", help="为拆分出的单件附加轻量外投影")
    p_split.add_argument("-o", "--out-dir", required=True, help="拆分单件输出目录")
    p_split.set_defaults(func=cmd_split_props)

    p_clear = sub.add_parser("check-clearance", help="生成全部榜单右上角与左下角 1:1 防撞字避让核对图")
    p_clear.add_argument("--rankings-dir", required=True, help="包含全部 1200x1800 透明榜单 PNG 的目录")
    p_clear.add_argument("--bg", default="", help="可选背景图路径（非 1200x1800 自动 cover 裁放）")
    p_clear.add_argument("--header-color", default="", help="可选顶栏颜色")
    p_clear.add_argument("--top-right-prop", default="", help="右上角前景装饰 PNG 路径")
    p_clear.add_argument("--top-right-width", type=int, default=0, help="右上角前景装饰目标宽度（0 保持原尺寸）")
    p_clear.add_argument("--top-right-x", "--x", dest="top_right_x", type=int, default=1120)
    p_clear.add_argument("--top-right-y", "--y", dest="top_right_y", type=int, default=126)
    p_clear.add_argument("--bottom-left-prop", default="", help="左下角前景装饰 PNG 路径")
    p_clear.add_argument("--bottom-left-width", type=int, default=0, help="左下角前景装饰目标宽度（0 保持原尺寸）")
    p_clear.add_argument("--bottom-left-x", type=int, default=-20)
    p_clear.add_argument("--bottom-left-y", type=int, default=1620)
    p_clear.add_argument("--shadow", action="store_true", help="为前景装饰附加轻量外投影（自动扣减边距不偏移）")
    p_clear.add_argument("-o", "--output", required=True, help="1:1 防撞字核对图输出路径")
    p_clear.set_defaults(func=cmd_check_clearance)

    p_pack = sub.add_parser("build-pack", help="输出可直接喂回 postprocess.html 的标准季节素材包目录与 pack-manifest.json")
    p_pack.add_argument("--bg", required=True, help="背景图路径（自动裁切风景一角并输出 1200x1800 PNG）")
    p_pack.add_argument("--logo", default="", help="左上品牌块 Logo PNG 路径")
    p_pack.add_argument("--top-right-prop", default="", help="右上角前景装饰 PNG 路径")
    p_pack.add_argument("--bottom-left-prop", default="", help="左下角前景装饰 PNG 路径")
    p_pack.add_argument("--season", choices=("spring", "summer", "autumn", "winter"), default="autumn", help="季节标识")
    p_pack.add_argument("--name", default="", help="素材包名称")
    p_pack.add_argument("--crop", default="", help="可选归一化裁切框 left,top,right,bottom")
    p_pack.add_argument("--side", choices=("right", "left", "center", "top-right", "bottom-right"), default="right")
    p_pack.add_argument("--header-color", default="", help="可选推荐顶栏色值（#RRGGBB；留空自动采样）")
    p_pack.add_argument("--stroke-color", default="", help="可选脚注外描边色值（#RRGGBB；留空自动派生）")
    p_pack.add_argument("--top-right-width", type=int, default=0)
    p_pack.add_argument("--top-right-x", type=int, default=1120)
    p_pack.add_argument("--top-right-y", type=int, default=126)
    p_pack.add_argument("--bottom-left-width", type=int, default=0)
    p_pack.add_argument("--bottom-left-x", type=int, default=-20)
    p_pack.add_argument("--bottom-left-y", type=int, default=1620)
    p_pack.add_argument("--shadow", action="store_true", help="为导出的分角前景装饰预烘轻量外投影")
    p_pack.add_argument("-o", "--out-dir", required=True, help="标准素材包输出目录")
    p_pack.set_defaults(func=cmd_build_pack)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    args.func(args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
