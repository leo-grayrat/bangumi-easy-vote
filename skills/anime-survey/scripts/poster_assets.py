#!/usr/bin/env python3
"""Seasonal poster asset helper for anime-survey (search-bg / preview-bg / split-props / check-clearance)."""
from __future__ import annotations

import argparse, io, json, math, os, pathlib, re, sys, urllib.parse, urllib.request
from collections import deque
from typing import Any, Callable, Iterable

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

USER_AGENT = "BangumiEasyVote-AnimeSurvey/1.4"
POSTER_W, POSTER_H = 1200, 1800
HEADER_X0, HEADER_Y1 = 344, 146
DEFAULT_MIN_SIDE = 2500
DEFAULT_SHADOW_PAD = 16
SAFEBOORU_API = "https://safebooru.donmai.us/posts.json"

SEASON_PRESETS: dict[str, list[str]] = {
    "spring": ["spring sky", "cherry_blossoms sky", "spring scenery", "blue_sky clouds"],
    "summer": ["summer sky", "cumulonimbus sky", "summer clouds", "blue_sky scenery"],
    "autumn": ["autumn sky", "autumn_leaves scenery", "orange_sky clouds", "sunset autumn"],
    "winter": ["winter sky", "snow scenery", "winter clouds", "sunset snow"],
}
SEASON_ALIASES: dict[str, str] = {"spring": "spring", "春": "spring", "summer": "summer", "夏": "summer", "autumn": "autumn", "fall": "autumn", "秋": "autumn", "winter": "winter", "冬": "winter"}
EXCLUDED_AI_TAGS: frozenset[str] = frozenset({"ai-generated", "ai-assisted", "ai_generated", "ai_assisted", "stable_diffusion", "novelai", "midjourney", "nijijourney"})
EXCLUDED_GAME_TAGS: frozenset[str] = frozenset({"game_cg", "screenshot", "visual_novel", "video_game_screenshot", "anime_screenshot", "game_asset", "sprites", "3d", "photo"})
EXCLUDED_SOURCE_DOMAINS: tuple[str, ...] = ("okumono", "anibg", "aipict", "min-chi.material.jp")
_PIXIV_SOURCE_RE = re.compile(r"pixiv\.net/(?:[a-z]{2}/)?artworks/(\d+)")


def parse_hex_color(value: str) -> tuple[int, int, int]:
    c = value.strip().lstrip("#")
    c = "".join(ch * 2 for ch in c) if len(c) == 3 else c
    if len(c) != 6 or not re.fullmatch(r"[0-9a-fA-F]{6}", c):
        raise ValueError(f"无效颜色格式：{value}")
    return int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16)


def parse_crop_box(spec: str) -> tuple[float, float, float, float]:
    parts = [float(p.strip()) for p in spec.split(",")]
    if len(parts) != 4 or not (0.0 <= parts[0] < parts[2] <= 1.0 and 0.0 <= parts[1] < parts[3] <= 1.0):
        raise ValueError(f"裁切框必须为合法的 left,top,right,bottom（0~1）：{spec}")
    return parts[0], parts[1], parts[2], parts[3]


def resolve_season(season: str) -> str:
    key = season.strip().lower()
    if key not in SEASON_ALIASES:
        raise ValueError(f"不支持的季节预设：{season}（可选：spring/summer/autumn/winter）")
    return SEASON_ALIASES[key]


def http_get_bytes(url: str, timeout: int = 15) -> bytes:
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": USER_AGENT}), timeout=timeout) as resp:
        return resp.read()


def _font_supports_cjk(font: Any) -> bool:
    """Verify a Pillow font renders distinct non-blank non-'?' glyphs for CJK characters."""
    def _render(ch: str) -> Image.Image:
        canvas = Image.new("L", (48, 48), 0)
        ImageDraw.Draw(canvas).text((6, 6), ch, fill=255, font=font)
        return canvas

    try:
        im1, im2, im_q = _render("秋"), _render("月"), _render("?")
    except Exception:
        return False
    return bool(im1.getbbox() and im2.getbbox() and ImageChops.difference(im1, im2).getbbox() and ImageChops.difference(im1, im_q).getbbox() and ImageChops.difference(im2, im_q).getbbox())


def _cjk_font_candidates() -> list[str | pathlib.Path]:
    win = pathlib.Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"
    paths: list[str | pathlib.Path] = [
        *(win / n for n in ("msyh.ttc", "msyhbd.ttc", "simhei.ttf", "simsun.ttc", "YuGothM.ttc", "meiryo.ttc", "msgothic.ttc", "Deng.ttf")),
        *(pathlib.Path(p) for p in (
            "/System/Library/Fonts/PingFang.ttc", "/System/Library/Fonts/Hiragino Sans GB.ttc", "/System/Library/Fonts/STHeiti Medium.ttc", "/Library/Fonts/Arial Unicode.ttf",
            "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "/usr/share/fonts/opentype/noto/NotoSansCJK-Medium.ttc", "/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc",
            "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc", "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
            "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc", "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc", "/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf",
        )),
    ]
    noto_dir = pathlib.Path("/usr/share/fonts/opentype/noto")
    if noto_dir.is_dir():
        paths.extend(sorted(noto_dir.glob("*CJK*.ttc")))
    return [*paths, "msyh.ttc", "simhei.ttf", "NotoSansCJK-Regular.ttc", "PingFang.ttc"]


def load_cjk_font(size: int = 15, font_path: str | pathlib.Path | None = None) -> ImageFont.FreeTypeFont:
    """Load an explicit or system CJK font; fail loudly instead of falling back to bitmap default."""
    if font_path:
        p = pathlib.Path(font_path)
        if not p.is_file():
            raise RuntimeError(f"指定的 CJK 字体文件不存在：{p}")
        try:
            font = ImageFont.truetype(str(p), size=size)
        except Exception as exc:
            raise RuntimeError(f"无法加载指定的 CJK 字体 {p}：{exc}") from exc
        if not _font_supports_cjk(font):
            raise RuntimeError(f"指定的字体不支持中文/日文 CJK 字形：{p}")
        return font
    for cand in _cjk_font_candidates():
        if isinstance(cand, pathlib.Path) and not cand.is_file():
            continue
        try:
            font = ImageFont.truetype(str(cand), size=size)
            if _font_supports_cjk(font):
                return font
        except Exception:
            continue
    raise RuntimeError("未找到可用的 CJK（中日文）字体，禁止降级为默认位图字体。请安装 CJK 字体（Ubuntu/Debian：`sudo apt-get install -y fonts-noto-cjk`）或使用 `--font` 指定字体路径。")


def filter_pixiv_posts(
    posts: Iterable[dict[str, Any]], *, min_side: int = DEFAULT_MIN_SIDE, max_aspect: float = 2.6, require_pixiv: bool = True
) -> list[dict[str, Any]]:
    """Filter public posts to non-AI, non-game-asset, general-rating, >=min_side illustrations."""
    filtered: list[dict[str, Any]] = []
    seen: set[int] = set()
    for post in posts:
        if not isinstance(post, dict) or str(post.get("rating") or "g").lower() != "g":
            continue
        tags = set(f"{post.get('tag_string') or ''} {post.get('tags') or ''}".lower().split())
        if (tags & EXCLUDED_AI_TAGS) or (tags & EXCLUDED_GAME_TAGS) or post.get("aiType") == 2 or post.get("illust_ai_type") == 2:
            continue
        if any(d in str(post.get("source") or "").lower() for d in EXCLUDED_SOURCE_DOMAINS):
            continue
        raw_pid = post.get("pixiv_id")
        match = _PIXIV_SOURCE_RE.search(str(post.get("source") or ""))
        pixiv_id = int(raw_pid) if (raw_pid is not None and str(raw_pid).strip().isdigit() and int(raw_pid) > 0) else (int(match.group(1)) if match else None)
        if require_pixiv and not pixiv_id:
            continue
        w, h = int(post.get("image_width") or post.get("width") or 0), int(post.get("image_height") or post.get("height") or 0)
        key = int(pixiv_id or post.get("id") or 0)
        if min(w, h) <= 0 or max(w, h) < min_side or max(w / h, h / w) > max_aspect or key in seen:
            continue
        seen.add(key)
        filtered.append({**post, "image_width": w, "image_height": h, **({"pixiv_id": pixiv_id} if pixiv_id is not None else {})})
    return sorted(filtered, key=lambda x: (int(x.get("fav_count") or 0), int(x.get("score") or 0)), reverse=True)


def search_pixiv_candidates(
    queries: list[str], *, limit_per_query: int = 40, min_side: int = DEFAULT_MIN_SIDE,
    max_items: int = 24, require_pixiv: bool = True, fetcher: Callable[[str], bytes] | None = None,
) -> list[dict[str, Any]]:
    """Query Safebooru API and fail loudly on non-list error payloads (e.g., >2 tag limit)."""
    fetch = fetcher or http_get_bytes
    merged: dict[int, dict[str, Any]] = {}
    for tags in queries:
        qs = urllib.parse.urlencode({"tags": tags, "limit": limit_per_query})
        payload = json.loads(fetch(f"{SAFEBOORU_API}?{qs}").decode("utf-8"))
        if isinstance(payload, dict):
            msg = payload.get("message") or payload.get("error") or payload.get("reason") or json.dumps(payload, ensure_ascii=False)
            raise RuntimeError(f"Safebooru API 返回错误响应（查询 {tags!r}）：{msg}")
        if not isinstance(payload, list):
            raise RuntimeError(f"Safebooru API 返回异常非列表响应（查询 {tags!r}）：{type(payload).__name__}")
        for post in filter_pixiv_posts(payload, min_side=min_side, require_pixiv=require_pixiv):
            key = int(post.get("pixiv_id") or post.get("id") or 0)
            if key not in merged or int(post.get("fav_count") or 0) > int(merged[key].get("fav_count") or 0):
                merged[key] = post
    return sorted(merged.values(), key=lambda x: (int(x.get("fav_count") or 0), int(x.get("score") or 0)), reverse=True)[:max_items]


def _open_rgba(path: str | pathlib.Path) -> Image.Image:
    with Image.open(path) as im:
        return im.convert("RGBA")


def build_contact_sheet(
    items: list[tuple[str, Image.Image]], *, cols: int = 4, cell_w: int = 360, cell_h: int = 270,
    label_h: int = 32, font_path: str | pathlib.Path | None = None,
) -> Image.Image:
    """Build a dark-background contact sheet rendering full UTF-8 CJK labels."""
    font = load_cjk_font(size=14, font_path=font_path)
    if not items:
        return Image.new("RGB", (cell_w, cell_h + label_h), (24, 24, 24))
    actual_cols = max(1, min(cols, len(items)))
    rows, row_h = (len(items) + actual_cols - 1) // actual_cols, cell_h + label_h
    sheet = Image.new("RGB", (actual_cols * cell_w, rows * row_h), (24, 24, 24))
    draw = ImageDraw.Draw(sheet)
    for idx, (label, img) in enumerate(items):
        r_i, c_i = divmod(idx, actual_cols)
        x0, y0 = c_i * cell_w, r_i * row_h
        thumb = img.convert("RGB")
        thumb.thumbnail((cell_w - 10, cell_h - 10), Image.Resampling.LANCZOS)
        sheet.paste(thumb, (x0 + (cell_w - thumb.width) // 2, y0 + (cell_h - thumb.height) // 2))
        draw.text((x0 + 8, y0 + cell_h + 6), str(label).strip()[:56], fill=(242, 242, 242), font=font)
    return sheet


def fit_cover(image: Image.Image, target_w: int = POSTER_W, target_h: int = POSTER_H) -> Image.Image:
    """Scale image proportionally (cover) and center-crop to exact target_w x target_h RGBA."""
    rgba = image.convert("RGBA")
    if rgba.size == (target_w, target_h):
        return rgba
    sw, sh = rgba.size
    if sw <= 0 or sh <= 0:
        raise ValueError(f"无效图片尺寸：{rgba.size}")
    scale = max(target_w / sw, target_h / sh)
    nw, nh = max(target_w, int(round(sw * scale))), max(target_h, int(round(sh * scale)))
    cx, cy = (nw - target_w) // 2, (nh - target_h) // 2
    return rgba.resize((nw, nh), Image.Resampling.LANCZOS).crop((cx, cy, cx + target_w, cy + target_h))


def safe_alpha_composite(base: Image.Image, overlay: Image.Image, dest: tuple[int, int] = (0, 0)) -> Image.Image:
    """Alpha-composite overlay onto base safely even with negative or out-of-bounds dest coords."""
    dx, dy, (bw, bh), (ow, oh) = int(dest[0]), int(dest[1]), base.size, overlay.size
    sx0, sy0, dx0, dy0 = max(0, -dx), max(0, -dy), max(0, dx), max(0, dy)
    iw, ih = min(ow - sx0, bw - dx0), min(oh - sy0, bh - dy0)
    if iw > 0 and ih > 0:
        ov = overlay.convert("RGBA")
        base.alpha_composite(ov.crop((sx0, sy0, sx0 + iw, sy0 + ih)) if (sx0, sy0, iw, ih) != (0, 0, ow, oh) else ov, dest=(dx0, dy0))
    return base


def auto_scenic_crop_box(image: Image.Image, *, side: str = "right", target_w: int = POSTER_W, target_h: int = POSTER_H) -> tuple[float, float, float, float]:
    """Compute a normalized 2:3 scenic corner box that pushes subject characters out of frame."""
    iw, ih = image.size
    if iw <= 0 or ih <= 0:
        raise ValueError(f"无效图片尺寸：{image.size}")
    ratio = target_w / target_h
    if iw / ih >= ratio:
        cw = min(1.0, (ih * ratio) / iw)
        x0 = max(0.0, 1.0 - cw) if side in ("right", "top-right", "bottom-right") else (0.0 if side == "left" else (1.0 - cw) / 2.0)
        return x0, 0.0, min(1.0, x0 + cw), 1.0
    ch = min(1.0, (iw / ratio) / ih)
    y0 = max(0.0, 1.0 - ch) if side == "bottom-right" else ((1.0 - ch) / 2.0 if side == "center" else 0.0)
    return 0.0, y0, 1.0, min(1.0, y0 + ch)


def crop_scenic_corner(
    image: Image.Image, box_norm: tuple[float, float, float, float], *, target_w: int = POSTER_W, target_h: int = POSTER_H
) -> tuple[Image.Image, tuple[int, int]]:
    iw, ih = image.size
    x0, y0 = max(0, min(iw - 1, int(round(box_norm[0] * iw)))), max(0, min(ih - 1, int(round(box_norm[1] * ih))))
    x1, y1 = max(x0 + 1, min(iw, int(round(box_norm[2] * iw)))), max(y0 + 1, min(ih, int(round(box_norm[3] * ih))))
    sub = image.crop((x0, y0, x1, y1)).convert("RGBA")
    return fit_cover(sub, target_w=target_w, target_h=target_h), sub.size


def recolor_header_bar(fg_rgba: Image.Image, target_rgb: tuple[int, int, int]) -> Image.Image:
    """Losslessly recolor the right title bar while keeping white text crisp."""
    out = fg_rgba.convert("RGBA").copy()
    px, (tr, tg, tb) = out.load(), target_rgb
    for y in range(min(HEADER_Y1, out.height)):
        for x in range(HEADER_X0, out.width):
            r, g, b, a = px[x, y]
            if a:
                t = max(0.0, min(1.0, (0.299 * r + 0.587 * g + 0.114 * b) / 255.0))
                px[x, y] = (int(round((1 - t) * tr + t * 255)), int(round((1 - t) * tg + t * 255)), int(round((1 - t) * tb + t * 255)), a)
    return out


def add_drop_shadow_with_pad(
    image_rgba: Image.Image, *, blur_radius: float = 3.0, opacity: float = 0.45, offset: tuple[int, int] = (0, 0), pad: int | None = None
) -> tuple[Image.Image, int]:
    """Attach a tight drop shadow (default distance=0, blur=3px) and return (shadowed_img, pad)."""
    rgba = image_rgba.convert("RGBA")
    ap = max(DEFAULT_SHADOW_PAD if pad is None else max(0, int(pad)), int(math.ceil(blur_radius * 4)) + max(abs(offset[0]), abs(offset[1])))
    cw, ch = rgba.width + ap * 2, rgba.height + ap * 2
    shadow = Image.new("RGBA", rgba.size, (20, 12, 8, 255))
    shadow.putalpha(rgba.split()[3].point(lambda v: int(round(v * opacity))))
    sh_layer, fg_layer = Image.new("RGBA", (cw, ch), (0, 0, 0, 0)), Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    sh_layer.paste(shadow, (ap + offset[0], ap + offset[1]))
    fg_layer.paste(rgba, (ap, ap))
    return Image.alpha_composite(sh_layer.filter(ImageFilter.GaussianBlur(radius=blur_radius)) if blur_radius > 0 else sh_layer, fg_layer), ap


def add_drop_shadow(image_rgba: Image.Image, *, blur_radius: float = 3.0, opacity: float = 0.45, offset: tuple[int, int] = (0, 0)) -> Image.Image:
    return add_drop_shadow_with_pad(image_rgba, blur_radius=blur_radius, opacity=opacity, offset=offset)[0]


def _is_near_white(r: int, g: int, b: int, white_threshold: int = 236, max_chroma: int = 30) -> bool:
    return min(r, g, b) >= white_threshold and (max(r, g, b) - min(r, g, b)) <= max_chroma


def has_opaque_white_background(image: Image.Image, white_threshold: int = 236) -> bool:
    """Detect whether an image lacks transparent background and sits on an opaque white canvas."""
    rgba = image.convert("RGBA")
    if (image.mode in ("RGBA", "LA", "PA") or "transparency" in image.info) and rgba.split()[3].getextrema()[0] < 245:
        return False
    w, h = rgba.size
    if w == 0 or h == 0:
        return False
    px = rgba.load()
    pts = ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1), (w // 2, 0), (w // 2, h - 1), (0, h // 2), (w - 1, h // 2))
    return sum(_is_near_white(*px[x, y][:3], white_threshold=white_threshold) for x, y in pts) >= 5


def _neighbors4(x: int, y: int, w: int, h: int) -> tuple[int, ...]:
    res = []
    if x > 0: res.append(y * w + x - 1)
    if x + 1 < w: res.append(y * w + x + 1)
    if y > 0: res.append((y - 1) * w + x)
    if y + 1 < h: res.append((y + 1) * w + x)
    return tuple(res)


def remove_white_background(image: Image.Image, *, white_threshold: int = 236, max_chroma: int = 32) -> Image.Image:
    """Flood-fill exterior near-white background from canvas edges to alpha=0 while keeping interior highlights."""
    rgba = image.convert("RGBA")
    w, h = rgba.size
    if w == 0 or h == 0:
        return rgba
    raw, bg_mask, queue = bytearray(rgba.tobytes()), bytearray(w * h), deque()

    def _enqueue(idx: int) -> None:
        if not bg_mask[idx] and _is_near_white(raw[idx * 4], raw[idx * 4 + 1], raw[idx * 4 + 2], white_threshold, max_chroma):
            bg_mask[idx] = 1
            queue.append(idx)

    for x in range(w):
        _enqueue(x)
        _enqueue((h - 1) * w + x)
    for y in range(h):
        _enqueue(y * w)
        _enqueue(y * w + (w - 1))
    while queue:
        cy, cx = divmod(queue.popleft(), w)
        for nidx in _neighbors4(cx, cy, w, h):
            _enqueue(nidx)

    fringe = max(180, white_threshold - 28)
    for idx in range(w * h):
        off = idx * 4
        if bg_mask[idx]:
            raw[off + 3] = 0
            continue
        r, g, b = raw[off], raw[off + 1], raw[off + 2]
        if min(r, g, b) >= fringe and (max(r, g, b) - min(r, g, b)) <= max_chroma + 18:
            cy, cx = divmod(idx, w)
            if any(bg_mask[nidx] for nidx in _neighbors4(cx, cy, w, h)):
                ratio = max(0.0, min(1.0, (255.0 - (r + g + b) / 3.0) / max(1.0, 255.0 - fringe)))
                raw[off + 3] = int(round(raw[off + 3] * ratio))
    return Image.frombytes("RGBA", (w, h), bytes(raw))


def split_transparent_components(
    image_rgba: Image.Image, *, alpha_threshold: int = 16, min_pixels: int = 400, padding: int = 2, white_bg: bool | None = None, white_threshold: int = 236
) -> list[tuple[tuple[int, int, int, int], Image.Image]]:
    """Split opaque connected components from transparent or white-bg hand-drawn art without scipy."""
    dewhite = white_bg if white_bg is not None else has_opaque_white_background(image_rgba, white_threshold)
    rgba = remove_white_background(image_rgba, white_threshold=white_threshold) if dewhite else image_rgba.convert("RGBA")
    w, h = rgba.size
    alpha, visited, src_px, pad = rgba.split()[3].tobytes(), bytearray(w * h), rgba.load(), max(0, int(padding))
    components: list[tuple[tuple[int, int, int, int], Image.Image]] = []
    for idx in range(w * h):
        if visited[idx] or alpha[idx] <= alpha_threshold:
            continue
        y, x = divmod(idx, w)
        stack, pixels, visited[idx], min_x, max_x, min_y, max_y = [idx], [], 1, x, x, y, y
        while stack:
            cur = stack.pop()
            pixels.append(cur)
            cy, cx = divmod(cur, w)
            min_x, max_x, min_y, max_y = min(min_x, cx), max(max_x, cx), min(min_y, cy), max(max_y, cy)
            for nidx in _neighbors4(cx, cy, w, h):
                if not visited[nidx] and alpha[nidx] > alpha_threshold:
                    visited[nidx] = 1
                    stack.append(nidx)
        if len(pixels) >= min_pixels:
            crop = Image.new("RGBA", (max_x - min_x + 1 + pad * 2, max_y - min_y + 1 + pad * 2), (0, 0, 0, 0))
            dst_px = crop.load()
            for p_idx in pixels:
                py, px_i = divmod(p_idx, w)
                dst_px[px_i - min_x + pad, py - min_y + pad] = src_px[px_i, py]
            components.append(((min_x, min_y, max_x + 1, max_y + 1), crop))
    return sorted(components, key=lambda item: (item[0][1], item[0][0]))


def build_comparison_sheet(
    items: list[tuple[str, Image.Image]], *, tile_w: int = 800, tile_h: int = 1200, cols: int | None = None,
    label_h: int = 40, gap: int = 16, font_path: str | pathlib.Path | None = None,
) -> Image.Image:
    """Build a multi-candidate gap-preview comparison sheet."""
    font = load_cjk_font(size=20, font_path=font_path)
    if not items:
        return Image.new("RGB", (tile_w, tile_h + label_h), (24, 24, 24))
    cols = max(1, min(cols or (2 if len(items) <= 4 else 3), len(items)))
    rows, cell_h = (len(items) + cols - 1) // cols, tile_h + label_h
    sheet = Image.new("RGB", (cols * tile_w + (cols + 1) * gap, rows * cell_h + (rows + 1) * gap), (20, 22, 26))
    draw = ImageDraw.Draw(sheet)
    for idx, (label, img) in enumerate(items):
        r_i, c_i = divmod(idx, cols)
        x0, y0 = gap + c_i * (tile_w + gap), gap + r_i * (cell_h + gap)
        sheet.paste(img.convert("RGB").resize((tile_w, tile_h), Image.Resampling.LANCZOS), (x0, y0 + label_h))
        draw.rectangle((x0, y0, x0 + tile_w - 1, y0 + label_h - 1), fill=(32, 36, 44))
        draw.text((x0 + 10, y0 + 8), str(label)[:52], fill=(242, 244, 248), font=font)
    return sheet


def build_clearance_strip(
    ranking_paths: list[pathlib.Path], *, bg_canvas: Image.Image | None = None,
    header_rgb: tuple[int, int, int] | None = None, top_right_prop: Image.Image | None = None,
    top_right_pos: tuple[int, int] = (1120, 126), top_right_pad: int = 0,
    bottom_left_prop: Image.Image | None = None, bottom_left_pos: tuple[int, int] = (-20, 1620),
    bottom_left_pad: int = 0, font_path: str | pathlib.Path | None = None,
) -> Image.Image:
    """Build a 1:1 resolution corner clearance check strip across all ranking PNGs (TR and/or BL)."""
    if not ranking_paths:
        raise ValueError("ranking_paths 不能为空")
    with Image.open(ranking_paths[0]) as first_im:
        board_w, board_h = first_im.size if min(first_im.size) > 0 else (POSTER_W, POSTER_H)
    crop_w, crop_h, col_gap, label_h = min(480, board_w), min(240, board_h), 8, 26
    panels = [
        *( [("右上角 (1:1)", (board_w - crop_w, 0, board_w, crop_h))] if (top_right_prop is not None or bottom_left_prop is None) else [] ),
        *( [("左下角 (1:1)", (0, board_h - crop_h, crop_w, board_h))] if (bottom_left_prop is not None or top_right_prop is None) else [] ),
    ]
    strip_w, row_h = len(panels) * crop_w + (len(panels) - 1) * col_gap, label_h + crop_h
    strip = Image.new("RGB", (strip_w, len(ranking_paths) * row_h), (24, 26, 30))
    draw, font = ImageDraw.Draw(strip), load_cjk_font(size=14, font_path=font_path)
    bg_base = fit_cover(bg_canvas, board_w, board_h) if bg_canvas is not None else Image.new("RGBA", (board_w, board_h), (78, 107, 138, 255))
    prop_layer = Image.new("RGBA", (board_w, board_h), (0, 0, 0, 0))
    for prop, pos, pad in ((top_right_prop, top_right_pos, top_right_pad), (bottom_left_prop, bottom_left_pos, bottom_left_pad)):
        if prop is not None:
            safe_alpha_composite(prop_layer, prop, (pos[0] - pad, pos[1] - pad))
    has_props = top_right_prop is not None or bottom_left_prop is not None

    for idx, path in enumerate(ranking_paths):
        fg = _open_rgba(path)
        if fg.size != (board_w, board_h):
            fg = fg.resize((board_w, board_h), Image.Resampling.LANCZOS)
        if header_rgb is not None:
            fg = recolor_header_bar(fg, header_rgb)
        comp = Image.alpha_composite(bg_base, fg)
        comp_rgb, y_row = (Image.alpha_composite(comp, prop_layer) if has_props else comp).convert("RGB"), idx * row_h
        draw.rectangle((0, y_row, strip_w - 1, y_row + label_h - 1), fill=(36, 40, 48))
        for p_idx, (title, box) in enumerate(panels):
            x0 = p_idx * (crop_w + col_gap)
            draw.text((x0 + 8, y_row + 5), f"{path.name} · {title}", fill=(238, 240, 244), font=font)
            strip.paste(comp_rgb.crop(box), (x0, y_row + label_h))
    return strip


def _prepare_prop(path: str, *, width: int = 0, shadow: bool = False) -> tuple[Image.Image | None, int]:
    if not path:
        return None, 0
    prop = _open_rgba(path)
    if width > 0 and prop.width != width:
        prop = prop.resize((int(width), max(1, int(round(int(width) * prop.height / max(1, prop.width))))), Image.Resampling.LANCZOS)
    return add_drop_shadow_with_pad(prop, blur_radius=3.0, opacity=0.45, offset=(0, 0)) if shadow else (prop, 0)


def cmd_search_bg(args: argparse.Namespace) -> None:
    season_key = resolve_season(args.season) if args.season else None
    queries = [*(SEASON_PRESETS[season_key] if season_key else ()), *(args.tags or ())]
    if not queries:
        raise SystemExit("错误：请至少指定 --season（spring/summer/autumn/winter）或 --tags 检索标签。")
    load_cjk_font(size=14, font_path=args.font)
    out_dir = pathlib.Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    posts = search_pixiv_candidates(queries, limit_per_query=args.limit, min_side=args.min_side, max_items=args.max_items)
    thumbs, failed = [], []
    url_keys = ("preview_file_url", "sample_file_url", "preview_url", "sample_url", "large_file_url", "file_url")
    for post in posts:
        url = next((post.get(k) for k in url_keys if post.get(k)), "")
        if not url:
            failed.append({"pixiv_id": post.get("pixiv_id"), "url": "", "error": "missing thumbnail url"})
            continue
        try:
            with Image.open(io.BytesIO(http_get_bytes(url))) as raw_im:
                raw_im.load()
                im = raw_im.convert("RGB")
            artist = str(post.get("tag_string_artist") or post.get("artist") or post.get("author") or post.get("owner") or "").strip()[:20]
            thumbs.append((f"p:{post.get('pixiv_id')} {post['image_width']}x{post['image_height']} {artist}".strip(), im))
        except Exception as exc:
            failed.append({"pixiv_id": post.get("pixiv_id"), "url": url, "error": str(exc)})
            print(f"[warn] 缩略图下载/解码失败 p:{post.get('pixiv_id')} ({url}): {exc}", file=sys.stderr)
    meta_path, sheet_path = out_dir / "candidates.json", out_dir / "contact_sheet.jpg"
    meta_path.write_text(json.dumps({"season": season_key, "queries": queries, "min_side": args.min_side, "count": len(posts), "candidates": posts, "failed_thumbnails": failed}, ensure_ascii=False, indent=2), encoding="utf-8")
    build_contact_sheet(thumbs, font_path=args.font).save(sheet_path, quality=92)
    print(f"Saved {len(posts)} candidates ({len(thumbs)} thumbnails, {len(failed)} failed) -> {meta_path} and {sheet_path}")


def _expand_preview_inputs(raw_inputs: list[str], default_side: str, default_crop: str) -> list[dict[str, Any]]:
    exts = {".png", ".jpg", ".jpeg", ".webp"}
    entries: list[dict[str, Any]] = []
    for item in raw_inputs:
        p = pathlib.Path(item)
        if p.is_dir():
            entries.extend({"path": c, "label": c.stem, "crop": default_crop, "side": default_side} for c in sorted(p.iterdir()) if c.is_file() and c.suffix.lower() in exts)
        elif p.is_file() and p.suffix.lower() == ".json":
            spec = json.loads(p.read_text(encoding="utf-8"))
            rows = spec if isinstance(spec, list) else (spec.get("candidates") if isinstance(spec, dict) else None)
            if not isinstance(rows, list):
                raise ValueError(f"预览清单格式无效（{p}）：需为数组或包含 candidates 数组的对象。")
            for row_idx, row in enumerate(rows, 1):
                if not isinstance(row, dict):
                    raise ValueError(f"预览清单 {p} 第 {row_idx} 条不是 JSON 对象。")
                raw_path = row.get("path") or row.get("image") or row.get("file")
                if not isinstance(raw_path, str) or not raw_path.strip():
                    hint = "（search-bg 生成的 candidates.json 仅含远程 file_url，请先下载原图到本地）" if row.get("file_url") else ""
                    raise ValueError(f"预览清单 {p} 第 {row_idx} 条缺少本地图片路径字段（需要 path、image 或 file）{hint}。")
                img_path, row_crop = pathlib.Path(raw_path.strip()), str(row.get("crop") or "")
                row_side = row_crop if row_crop in ("right", "left", "center", "top-right", "bottom-right") else str(row.get("side") or row.get("anchor") or default_side)
                entries.append({"path": img_path, "label": str(row.get("label") or row.get("name") or img_path.stem), "crop": ("" if row_crop in ("right", "left", "center", "top-right", "bottom-right") else row_crop) or default_crop, "side": row_side})
        else:
            entries.append({"path": p, "label": p.stem, "crop": default_crop, "side": default_side})
    return entries


def cmd_preview_bg(args: argparse.Namespace) -> None:
    fg = _open_rgba(args.ranking_png)
    if args.header_color:
        fg = recolor_header_bar(fg, parse_hex_color(args.header_color))
    entries = _expand_preview_inputs(args.images, args.side, args.crop)
    if not entries:
        raise SystemExit("错误：未找到可预览的候选背景图。")
    out_target = pathlib.Path(args.out_dir)
    explicit_sheet = out_target if out_target.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp") else None
    out_dir = out_target.parent if explicit_sheet else out_target
    out_dir.mkdir(parents=True, exist_ok=True)
    previews, summary = [], []
    single_mode, idx_w = len(entries) == 1, max(2, len(str(len(entries))))

    for idx, entry in enumerate(entries, 1):
        src_path: pathlib.Path = entry["path"]
        with Image.open(src_path) as src:
            src_size = src.size
            box = parse_crop_box(entry["crop"]) if entry["crop"] else auto_scenic_crop_box(src, side=entry["side"], target_w=fg.width, target_h=fg.height)
            bg_cropped, native_crop = crop_scenic_corner(src, box, target_w=fg.width, target_h=fg.height)
        comp = Image.alpha_composite(bg_cropped, fg).convert("RGB")
        prefix = f"{idx:0{idx_w}d}_{src_path.stem}"
        prev_out = out_dir / f"{prefix}_preview.jpg"
        (comp if single_mode else comp.resize((600, 900), Image.Resampling.LANCZOS)).save(prev_out, quality=90 if single_mode else 84)
        bg_out_str = ""
        if single_mode or args.save_bg:
            bg_out = out_dir / f"{prefix}_bg.png"
            bg_cropped.convert("RGB").save(bg_out, "PNG", optimize=True)
            bg_out_str = bg_out.name
        previews.append((f"{idx:0{idx_w}d} {entry['label']} ({native_crop[0]}x{native_crop[1]})", comp))
        summary.append({"index": idx, "source": str(src_path), "sourceSize": list(src_size), "nativeCropSize": list(native_crop), "cropBox": [round(v, 4) for v in box], "previewFile": prev_out.name, "croppedBgFile": bg_out_str})

    if explicit_sheet is not None:
        sheet = build_comparison_sheet(previews, font_path=args.font) if len(previews) > 1 else previews[0][1]
        sheet.save(explicit_sheet, **({"quality": 92} if explicit_sheet.suffix.lower() in (".jpg", ".jpeg") else {}))
        print(f"Saved preview sheet ({len(previews)} candidates) -> {explicit_sheet}")
    else:
        (out_dir / "preview_summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
        if len(previews) > 1:
            sheet_path = out_dir / "comparison_sheet.jpg"
            build_comparison_sheet(previews, font_path=args.font).save(sheet_path, quality=92)
            print(f"Saved {len(previews)} candidate previews + comparison sheet -> {sheet_path}")
        else:
            print(f"Cropped {summary[0]['sourceSize']} -> native {tuple(summary[0]['nativeCropSize'])} -> {out_dir}")


def cmd_split_props(args: argparse.Namespace) -> None:
    out_dir = pathlib.Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    with Image.open(args.image) as src:
        parts = split_transparent_components(src, alpha_threshold=args.alpha_threshold, min_pixels=args.min_pixels, padding=args.padding, white_bg=True if args.white_bg else None, white_threshold=args.white_threshold)
    thumbs, manifest = [], []
    for idx, (bbox, crop) in enumerate(parts, 1):
        out_img = add_drop_shadow(crop) if args.shadow else crop
        out_img.save(out_dir / f"prop_{idx:02d}.png", "PNG")
        thumbs.append((f"prop_{idx:02d} {crop.size[0]}x{crop.size[1]}", out_img))
        manifest.append({"file": f"prop_{idx:02d}.png", "bbox": list(bbox), "size": list(out_img.size)})
    build_contact_sheet(thumbs, cols=4, cell_w=260, cell_h=240, font_path=args.font).save(out_dir / "props_contact_sheet.jpg", quality=90)
    (out_dir / "props_manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Split {len(parts)} components -> {out_dir}")


def cmd_check_clearance(args: argparse.Namespace) -> None:
    target = pathlib.Path(args.rankings_dir)
    ranking_paths = [target] if target.is_file() else sorted(target.glob("*.png"))
    if not ranking_paths:
        raise SystemExit(f"目录中没有找到 PNG 文件：{args.rankings_dir}")
    bg = _open_rgba(args.bg) if args.bg else None
    tr_img, tr_pad = _prepare_prop(args.top_right_prop, width=args.top_right_width, shadow=args.shadow)
    bl_img, bl_pad = _prepare_prop(args.bottom_left_prop, width=args.bottom_left_width, shadow=args.shadow)
    strip = build_clearance_strip(
        ranking_paths, bg_canvas=bg, header_rgb=parse_hex_color(args.header_color) if args.header_color else None,
        top_right_prop=tr_img, top_right_pos=(args.top_right_x, args.top_right_y), top_right_pad=tr_pad,
        bottom_left_prop=bl_img, bottom_left_pos=(args.bottom_left_x, args.bottom_left_y), bottom_left_pad=bl_pad, font_path=args.font,
    )
    out_path = pathlib.Path(args.output)
    out_path = (out_path / "clearance_strip.png") if out_path.suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp") else out_path
    out_path.parent.mkdir(parents=True, exist_ok=True)
    strip.save(out_path)
    print(f"Saved clearance strip ({len(ranking_paths)} posters) -> {out_path}")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="季节海报素材检索、风景一角套版预览、手绘装饰拆件与双角防撞字核对工具")
    sub = parser.add_subparsers(dest="command", required=True)

    p_search = sub.add_parser("search-bg", help="检索高分辨率非 AI Pixiv 插画并生成 CJK 接触表")
    for flags, kw in (
        (("--season",), {"choices": ("spring", "summer", "autumn", "winter"), "default": None}),
        (("--tags",), {"nargs": "+", "default": None}), (("--min-side", "--min-edge"), {"dest": "min_side", "type": int, "default": DEFAULT_MIN_SIDE}),
        (("--limit",), {"type": int, "default": 40}), (("--max-items",), {"type": int, "default": 24}), (("-o", "--out-dir"), {"required": True}),
    ):
        p_search.add_argument(*flags, **kw)
    p_search.set_defaults(func=cmd_search_bg)

    p_prev = sub.add_parser("preview-bg", help="裁切风景一角并套入透明榜单 PNG 生成对比预览")
    for flags, kw in (
        (("images",), {"nargs": "+"}), (("--ranking-png", "--board"), {"dest": "ranking_png", "required": True}),
        (("--crop",), {"default": ""}), (("--side",), {"choices": ("right", "left", "center", "top-right", "bottom-right"), "default": "right"}),
        (("--header-color",), {"default": ""}), (("--save-bg",), {"action": "store_true"}), (("-o", "--out-dir"), {"required": True}),
    ):
        p_prev.add_argument(*flags, **kw)
    p_prev.set_defaults(func=cmd_preview_bg)

    p_split = sub.add_parser("split-props", help="按连通域拆分多件手绘透明底或白底装饰素材")
    for flags, kw in (
        (("image",), {}), (("--white-bg",), {"action": "store_true"}), (("--white-threshold",), {"type": int, "default": 236}),
        (("--alpha-threshold",), {"type": int, "default": 16}), (("--min-pixels",), {"type": int, "default": 400}),
        (("--padding",), {"type": int, "default": 2}), (("--shadow",), {"action": "store_true"}), (("-o", "--out-dir"), {"required": True}),
    ):
        p_split.add_argument(*flags, **kw)
    p_split.set_defaults(func=cmd_split_props)

    p_clear = sub.add_parser("check-clearance", help="生成全部榜单右上角与左下角 1:1 防撞字核对图")
    for flags, kw in (
        (("--rankings-dir",), {"required": True}), (("--bg",), {"default": ""}), (("--header-color",), {"default": ""}),
        (("--top-right-prop",), {"default": ""}), (("--top-right-width",), {"type": int, "default": 0}),
        (("--top-right-x", "--x"), {"dest": "top_right_x", "type": int, "default": 1120}),
        (("--top-right-y", "--y"), {"dest": "top_right_y", "type": int, "default": 126}),
        (("--bottom-left-prop",), {"default": ""}), (("--bottom-left-width",), {"type": int, "default": 0}),
        (("--bottom-left-x",), {"type": int, "default": -20}), (("--bottom-left-y",), {"type": int, "default": 1620}),
        (("--shadow",), {"action": "store_true"}), (("-o", "--output"), {"required": True}),
    ):
        p_clear.add_argument(*flags, **kw)
    p_clear.set_defaults(func=cmd_check_clearance)

    for sp in (p_search, p_prev, p_split, p_clear):
        sp.add_argument("--font", default=None, help="可选 CJK 字体文件路径")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    args.func(args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
