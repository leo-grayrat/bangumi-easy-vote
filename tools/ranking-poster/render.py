#!/usr/bin/env python3
"""Render the standalone ranking poster with Pillow."""
from __future__ import annotations

import argparse
import base64
import json
import os
from dataclasses import dataclass
from decimal import Decimal
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from typing import Iterable

from PIL import Image, ImageDraw, ImageEnhance, ImageFont

from trend_assets import TREND_ICON_PNG_BASE64


@dataclass(frozen=True)
class Layout:
    width: int = 1200
    height: int = 1800
    header_h: int = 146
    brand_w: int = 344
    row_y: tuple[int, ...] = (168, 317, 467, 616, 766, 915, 1065, 1214, 1364, 1514)
    row_h: int = 136
    left: int = 22
    rank_w: int = 110
    visual_w: int = 699
    stats_w: int = 345
    right: int = 1176
    stats_split: int = 158
    delta_sign_w: int = 24
    stats_foot_h: int = 22
    stats_head_y: int = 146
    stats_head_h: int = 22
    header_line_gap: int = 18
    delta_minus_y_offset: int = 4
    footer_top: int = 1650

    @property
    def visual_x(self) -> int:
        return self.left + self.rank_w

    @property
    def stats_x(self) -> int:
        return self.visual_x + self.visual_w


L = Layout()

COLORS = {
    "header": (0, 0, 0),
    "stats": (30, 30, 30),
    "rank_top": (255, 104, 111),
    "rank_normal": (239, 148, 72),
    "white": (255, 255, 255),
    "black": (0, 0, 0),
    "trend_up": (54, 193, 32),
    "trend_flat": (255, 176, 24),
    "trend_down": (221, 0, 0),
    "label_red": (221, 0, 0),
}

DEFAULT_THRESHOLDS = {
    "scoreBgmDown": 0.0,
    "scoreBgmUp": 0.7,
    "controversyDown": -0.5,
    "controversyUp": 0.5,
    "favoriteDown": 0.0,
    "favoriteUp": 5.0,
    "midseasonDown": 0.0,
    "midseasonUp": 0.0,
}

DUAL_MODES = {"controversy", "midseason-change", "bgm-deviation"}
SECTION_BADGES = {
    "controversial": "MOST CONTROVERSIAL",
    "consistent": "MOST CONSISTENT",
    "improved": "MOST IMPROVED",
    "declined": "MOST DECLINED",
    "above": "MOST ABOVE BANGUMI",
    "below": "MOST BELOW BANGUMI",
}

DEFAULT_FONT_SIZES = {
    "header_title": 60,
    "header_subtitle": 34,
    "brand": 34,
    "rank": 74,
    "anime": 36,
    "anime_small": 31,
    "label": 14,
    "metric": 46,
    "trend_delta": 34,
    "aux": 14,
    "footer": 25,
}

LATIN_HEAVY_DEFAULTS = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSansCondensed-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/truetype/liberation2/LiberationSans-Bold.ttf",
]
CJK_HEAVY_DEFAULTS = [
    "/usr/share/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/truetype/wqy/wqy-zenhei.ttc",
]
CJK_REGULAR_DEFAULTS = [
    "/usr/share/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/truetype/wqy/wqy-zenhei.ttc",
]


def font_candidates(font_cfg: dict, role: str, fallbacks: Iterable[str | None]) -> list[str | None]:
    explicit = font_cfg.get(role)
    return [explicit, *fallbacks] if explicit else list(fallbacks)


def _font(candidates: Iterable[str | None], size: int, *, preferred_ttc_index: int = 0):
    for candidate in candidates:
        if not candidate:
            continue
        try:
            if preferred_ttc_index and str(candidate).lower().endswith(".ttc"):
                try:
                    return ImageFont.truetype(candidate, size=size, index=preferred_ttc_index)
                except OSError:
                    pass
            return ImageFont.truetype(candidate, size=size)
        except OSError:
            continue
    return ImageFont.load_default()


def _font_size(cfg: dict, role: str) -> int:
    sizes = cfg.get("font_sizes", cfg.get("fontSizes", {})) or {}
    return int(sizes.get(role, sizes.get(_camel(role), DEFAULT_FONT_SIZES[role])))


def _camel(value: str) -> str:
    head, *tail = value.split("_")
    return head + "".join(part[:1].upper() + part[1:] for part in tail)


def value(item: dict, *keys: str, default=None):
    for key in keys:
        if key in item and item[key] is not None:
            return item[key]
    return default


def load_fonts(cfg: dict | None = None) -> dict[str, ImageFont.ImageFont]:
    cfg = cfg or {}
    font_cfg = cfg.get("fonts", {}) or {}
    latin = [font_cfg.get("latin"), os.getenv("RANKING_FONT_LATIN"), *LATIN_HEAVY_DEFAULTS]
    cjk = [font_cfg.get("cjk"), os.getenv("RANKING_FONT_CJK"), *CJK_HEAVY_DEFAULTS]
    regular = [font_cfg.get("cjk_regular"), os.getenv("RANKING_FONT_CJK_REGULAR"), *CJK_REGULAR_DEFAULTS, *cjk]
    return {
        "header_title": _font(font_candidates(font_cfg, "header_title", cjk + latin), _font_size(cfg, "header_title"), preferred_ttc_index=2),
        "header_subtitle": _font(font_candidates(font_cfg, "header_subtitle", latin + cjk), _font_size(cfg, "header_subtitle")),
        "brand": _font(font_candidates(font_cfg, "brand", cjk + latin), _font_size(cfg, "brand"), preferred_ttc_index=2),
        "rank": _font(font_candidates(font_cfg, "rank", latin + cjk), _font_size(cfg, "rank")),
        "anime": _font(font_candidates(font_cfg, "anime", cjk + latin), _font_size(cfg, "anime"), preferred_ttc_index=2),
        "anime_small": _font(font_candidates(font_cfg, "anime_small", cjk + latin), _font_size(cfg, "anime_small"), preferred_ttc_index=2),
        "label": _font(font_candidates(font_cfg, "label", latin + cjk), _font_size(cfg, "label")),
        "metric": _font(font_candidates(font_cfg, "metric", latin + cjk), _font_size(cfg, "metric")),
        "trend_delta": _font(font_candidates(font_cfg, "trend_delta", latin + cjk), _font_size(cfg, "trend_delta")),
        "aux": _font(font_candidates(font_cfg, "aux", cjk + latin), _font_size(cfg, "aux"), preferred_ttc_index=2),
        "footer": _font(font_candidates(font_cfg, "footer", regular + latin), _font_size(cfg, "footer"), preferred_ttc_index=2),
    }


def _threshold(thresholds: dict, name: str, default: float, *legacy: str) -> float:
    for key in (name, _camel(name), *legacy):
        if key in thresholds and thresholds[key] is not None:
            return float(thresholds[key])
    return float(default)


def _score_thresholds(thresholds: dict | None, mode: str) -> tuple[float, float]:
    thresholds = thresholds or {}
    if mode == "red":
        legacy_down = ("red_down", "redDown")
        legacy_up = ("red_up", "redUp")
    elif mode == "black":
        legacy_down = ("black_down", "blackDown")
        legacy_up = ("black_up", "blackUp")
    else:
        legacy_down = ()
        legacy_up = ()
    down = _threshold(thresholds, "score_bgm_down", DEFAULT_THRESHOLDS["scoreBgmDown"], *legacy_down)
    up = _threshold(thresholds, "score_bgm_up", DEFAULT_THRESHOLDS["scoreBgmUp"], *legacy_up)
    return down, up


def score_delta(item: dict) -> float:
    return float(value(item, "score", default=0)) - float(value(item, "bgmScore", "bgm_score", default=0))


def midseason_delta(item: dict) -> float:
    return float(value(item, "score", default=0)) - float(value(item, "midseasonScore", "midseason_score", default=0))


def sort_items(items: list[dict], mode: str) -> list[dict]:
    if mode == "black":
        return sorted(items, key=lambda item: (float(value(item, "score", default=0)), -int(value(item, "voters", default=0))))
    if mode == "red":
        return sorted(items, key=lambda item: (-float(value(item, "score", default=0)), -int(value(item, "voters", default=0))))
    if mode == "controversy":
        return sorted(items, key=lambda item: (-float(value(item, "stdDev", "std_dev", default=0)), -int(value(item, "voters", default=0))))
    if mode == "favorite":
        return sorted(items, key=lambda item: (-float(value(item, "favoritePoints", "favorite_points", default=0)), -int(value(item, "top5Count", "top5_count", default=0))))
    if mode == "midseason-change":
        return sorted(items, key=lambda item: (-midseason_delta(item), -int(value(item, "midseasonVoters", "midseason_voters", default=0))))
    if mode == "bgm-deviation":
        return sorted(items, key=lambda item: (-score_delta(item), -int(value(item, "voters", default=0))))
    raise ValueError(f"unknown poster mode: {mode}")


def display_rows(items: list[dict], mode: str) -> list[dict]:
    if mode not in DUAL_MODES:
        return [{"item": item, "section": mode, "display_rank": index + 1} for index, item in enumerate(sort_items(items, mode)[:10])]

    if mode == "controversy":
        high = sort_items(items, mode)[:5]
        remaining = [item for item in items if item not in high]
        low = sorted(remaining, key=lambda item: (float(value(item, "stdDev", "std_dev", default=0)), -int(value(item, "voters", default=0))))[:5]
        sections = ("controversial", "consistent")
    elif mode == "midseason-change":
        high = sort_items(items, mode)[:5]
        remaining = [item for item in items if item not in high]
        low = sorted(remaining, key=lambda item: (midseason_delta(item), -int(value(item, "midseasonVoters", "midseason_voters", default=0))))[:5]
        sections = ("improved", "declined")
    else:
        high = sort_items(items, mode)[:5]
        remaining = [item for item in items if item not in high]
        low = sorted(remaining, key=lambda item: (score_delta(item), -int(value(item, "voters", default=0))))[:5]
        sections = ("above", "below")

    return [
        *({"item": item, "section": sections[0], "display_rank": index + 1} for index, item in enumerate(high)),
        *({"item": item, "section": sections[1], "display_rank": index + 1} for index, item in enumerate(low)),
    ]


def trend_state(score: float, bgm_score: float, mode: str, thresholds: dict | None = None) -> str:
    if mode not in {"red", "black", "bgm-deviation"}:
        raise ValueError("trend_state supports red, black and bgm-deviation")
    down, up = _score_thresholds(thresholds, mode)
    delta = Decimal(str(score)) - Decimal(str(bgm_score))
    if delta >= Decimal(str(up)):
        return "up"
    if delta < Decimal(str(down)):
        return "down"
    return "flat"


def controversy_trend_state(std_dev: float, bgm_std_dev: float, thresholds: dict | None = None) -> str:
    thresholds = thresholds or {}
    down = _threshold(thresholds, "controversy_down", DEFAULT_THRESHOLDS["controversyDown"])
    up = _threshold(thresholds, "controversy_up", DEFAULT_THRESHOLDS["controversyUp"])
    delta = Decimal(str(std_dev)) - Decimal(str(bgm_std_dev))
    if delta >= Decimal(str(up)):
        return "up"
    if delta <= Decimal(str(down)):
        return "down"
    return "flat"


def favorite_trend_state(favorite_rank: int, score_rank: int, thresholds: dict | None = None) -> str:
    thresholds = thresholds or {}
    down = _threshold(thresholds, "favorite_down", DEFAULT_THRESHOLDS["favoriteDown"])
    up = _threshold(thresholds, "favorite_up", DEFAULT_THRESHOLDS["favoriteUp"])
    delta = int(score_rank) - int(favorite_rank)
    if delta >= up:
        return "up"
    if delta < down:
        return "down"
    return "flat"


def midseason_trend_state(score: float, midseason_score: float, thresholds: dict | None = None) -> str:
    thresholds = thresholds or {}
    down = _threshold(thresholds, "midseason_down", DEFAULT_THRESHOLDS["midseasonDown"])
    up = _threshold(thresholds, "midseason_up", DEFAULT_THRESHOLDS["midseasonUp"])
    delta = Decimal(str(score)) - Decimal(str(midseason_score))
    if delta > Decimal(str(up)):
        return "up"
    if delta < Decimal(str(down)):
        return "down"
    return "flat"


def comparison_values(item: dict, mode: str, thresholds: dict | None) -> tuple[str, str, str]:
    bgm = value(item, "bgmScore", "bgm_score")
    if bgm is None:
        return "BGM --", "—", "flat"
    bgm = float(bgm)
    score = float(value(item, "score", default=0))
    delta = score - bgm
    return f"BGM {bgm:.2f}", f"{delta:+.2f}", trend_state(score, bgm, mode, thresholds)


def delta_parts(label: str) -> tuple[str, str]:
    if label.startswith("+"):
        return "+", label[1:]
    if label.startswith("-") or label.startswith("−"):
        return "−", label[1:]
    return "", label


@lru_cache(maxsize=3)
def load_trend_icon(state: str) -> Image.Image:
    if state not in TREND_ICON_PNG_BASE64:
        raise ValueError(f"unknown trend state: {state}")
    with Image.open(BytesIO(base64.b64decode(TREND_ICON_PNG_BASE64[state]))) as src:
        return src.convert("RGBA")


def paste_trend_icon(canvas: Image.Image, state: str, box) -> None:
    x1, y1, x2, y2 = map(int, box)
    icon = load_trend_icon(state)
    scale = min((x2 - x1) / icon.width, (y2 - y1) / icon.height, 1.0)
    size = (max(1, round(icon.width * scale)), max(1, round(icon.height * scale)))
    if size != icon.size:
        icon = icon.resize(size, Image.Resampling.LANCZOS)
    x = x1 + ((x2 - x1) - icon.width) // 2
    y = y1 + ((y2 - y1) - icon.height) // 2
    canvas.alpha_composite(icon, (x, y))


def crop_cover(img: Image.Image, size: tuple[int, int], focus=(0.5, 0.5)) -> Image.Image:
    img = img.convert("RGB")
    tw, th = size
    scale = max(tw / img.width, th / img.height)
    nw, nh = round(img.width * scale), round(img.height * scale)
    img = img.resize((nw, nh), Image.Resampling.LANCZOS)
    fx = min(1.0, max(0.0, float(focus[0])))
    fy = min(1.0, max(0.0, float(focus[1])))
    x = round((nw - tw) * fx)
    y = round((nh - th) * fy)
    return img.crop((x, y, x + tw, y + th))


def placeholder(size: tuple[int, int], seed: int) -> Image.Image:
    base = (66 + seed * 9 % 80, 78 + seed * 13 % 90, 104 + seed * 17 % 80)
    img = Image.new("RGB", size, base)
    draw = ImageDraw.Draw(img)
    for x in range(-size[1], size[0], 120):
        draw.polygon(((x, 0), (x + 58, 0), (x + size[1] + 58, size[1]), (x + size[1], size[1])), fill=tuple(min(255, c + 18) for c in base))
    return img


def fit_text(draw, text: str, fonts: list[ImageFont.ImageFont], max_width: int, max_lines: int = 2):
    for font in fonts:
        if draw.textbbox((0, 0), text, font=font)[2] <= max_width:
            return [text], font
        lines, current = [], ""
        for ch in text:
            trial = current + ch
            if draw.textbbox((0, 0), trial, font=font)[2] <= max_width:
                current = trial
            else:
                if current:
                    lines.append(current)
                current = ch
                if len(lines) >= max_lines:
                    break
        if current and len(lines) < max_lines:
            lines.append(current)
        if len(lines) <= max_lines and "".join(lines) == text:
            return lines, font
    fallback = fonts[-1]
    current = text
    while current and draw.textbbox((0, 0), current + "…", font=fallback)[2] > max_width:
        current = current[:-1]
    return [current + "…"], fallback


def resolve_title_lines(draw, item: dict, fonts: dict, max_width: int):
    explicit = value(item, "titleLines", "title_lines")
    if explicit:
        lines = [str(line) for line in explicit if str(line)][:2]
        for font in (fonts["anime"], fonts["anime_small"]):
            if all(draw.textbbox((0, 0), line, font=font)[2] <= max_width for line in lines):
                return lines, font
        return lines, fonts["anime_small"]
    return fit_text(draw, str(item.get("title", "UNTITLED")), [fonts["anime"], fonts["anime_small"]], max_width, 2)


def _center_text(draw, text, font, box, fill):
    x1, y1, x2, y2 = box
    bounds = draw.textbbox((0, 0), text, font=font)
    width, height = bounds[2] - bounds[0], bounds[3] - bounds[1]
    draw.text(((x1 + x2 - width) / 2 - bounds[0], (y1 + y2 - height) / 2 - bounds[1]), text, font=font, fill=fill)


def _draw_text_top(draw, text: str, font, x: int, top: int, fill):
    bounds = draw.textbbox((0, 0), text, font=font)
    draw.text((x - bounds[0], top - bounds[1]), text, font=font, fill=fill)
    return bounds[2] - bounds[0], bounds[3] - bounds[1]


def header_text_layout(draw: ImageDraw.ImageDraw, fonts, cfg) -> dict[str, int | str]:
    title = cfg.get("title", "7月新番中期评分 TOP 10")
    subtitle = cfg.get("subtitle", "MID-SEASON TOP 10 ANIME")
    title_box = draw.textbbox((0, 0), title, font=fonts["header_title"])
    subtitle_box = draw.textbbox((0, 0), subtitle, font=fonts["header_subtitle"])
    title_h = title_box[3] - title_box[1]
    subtitle_h = subtitle_box[3] - subtitle_box[1]
    gap = int(value(cfg, "headerLineGap", "header_line_gap", default=L.header_line_gap))
    block_h = title_h + gap + subtitle_h
    block_top = round((L.header_h - block_h) / 2)
    subtitle_top = block_top + title_h + gap
    return {"title": title, "subtitle": subtitle, "title_top": block_top, "subtitle_top": subtitle_top, "block_top": block_top, "block_bottom": subtitle_top + subtitle_h}


def draw_header(draw: ImageDraw.ImageDraw, fonts, cfg):
    draw.rectangle((0, 0, L.width, L.header_h - 1), fill=COLORS["header"])
    brand_color = tuple(cfg.get("brand_color", cfg.get("brandColor", COLORS["rank_top"])))
    draw.rectangle((0, 0, L.brand_w - 1, L.header_h - 1), fill=brand_color)
    layout = header_text_layout(draw, fonts, cfg)
    _draw_text_top(draw, layout["title"], fonts["header_title"], 365, layout["title_top"], COLORS["white"])
    _draw_text_top(draw, layout["subtitle"], fonts["header_subtitle"], 365, layout["subtitle_top"], COLORS["white"])


def draw_stats_column_headers(draw: ImageDraw.ImageDraw, fonts, cfg):
    x1, split, y = L.stats_x, L.stats_x + L.stats_split, L.stats_head_y
    bottom = y + L.stats_head_h
    mode = cfg.get("mode", "red")
    metric_label = "STD. DEV." if mode == "controversy" else "FAVORITE PTS" if mode == "favorite" else "AVERAGE SCORE"
    comparison_label = value(cfg, "comparisonLabel", "comparison_label", default="VS MID-SEASON" if mode == "midseason-change" else "VS SCORE RANK" if mode == "favorite" else "VS BANGUMI")
    draw.rectangle((x1, y, split - 1, bottom - 1), fill=COLORS["label_red"])
    draw.rectangle((split, y, L.right - 1, bottom - 1), fill=COLORS["white"])
    _center_text(draw, metric_label, fonts["label"], (x1, y, split, bottom), COLORS["white"])
    _center_text(draw, comparison_label, fonts["label"], (split, y, L.right, bottom), COLORS["black"])


def draw_delta_text(draw: ImageDraw.ImageDraw, label: str, font, box, fill, *, minus_y_offset: int = 0) -> None:
    x1, y1, x2, y2 = box
    sign, magnitude = delta_parts(label)
    mag_box = draw.textbbox((0, 0), magnitude, font=font)
    mag_w = mag_box[2] - mag_box[0]
    sign_w = L.delta_sign_w if sign else 0
    total_w = sign_w + mag_w
    left = (x1 + x2 - total_w) / 2
    if sign:
        offset = minus_y_offset if sign == "−" else 0
        _center_text(draw, sign, font, (left, y1 + offset, left + sign_w, y2 + offset), fill)
    _center_text(draw, magnitude, font, (left + sign_w, y1, left + sign_w + mag_w, y2), fill)


def draw_section_badge(draw: ImageDraw.ImageDraw, section: str, fonts: dict, visual_x: int, y: int) -> None:
    text = SECTION_BADGES.get(section)
    if not text:
        return
    width = draw.textbbox((0, 0), text, font=fonts["label"])[2] + 22
    draw.rectangle((visual_x + 12, y + 10, visual_x + 12 + width, y + 34), fill=(0, 0, 0, 184))
    _center_text(draw, text, fonts["label"], (visual_x + 12, y + 10, visual_x + 12 + width, y + 34), COLORS["white"])


def row_values(item: dict, mode: str, display_rank: int, thresholds: dict) -> tuple[str, str, str, str, str]:
    score = float(value(item, "score", default=0))
    if mode == "controversy":
        std = float(value(item, "stdDev", "std_dev", default=0))
        bgm_std = value(item, "bgmStdDev", "bgm_std_dev")
        if bgm_std is None:
            return f"{std:.2f}", "—", "flat", f"AVG {score:.2f} · N{int(value(item, 'voters', default=0))}", "BGM SD --"
        bgm_std = float(bgm_std)
        delta = std - bgm_std
        return f"{std:.2f}", f"{delta:+.2f}", controversy_trend_state(std, bgm_std, thresholds), f"AVG {score:.2f} · N{int(value(item, 'voters', default=0))}", f"BGM SD {bgm_std:.2f}"
    if mode == "favorite":
        points = int(round(float(value(item, "favoritePoints", "favorite_points", default=0))))
        score_rank = value(item, "scoreRank", "score_rank")
        if score_rank is None:
            return str(points), "—", "flat", f"TOP5 {int(value(item, 'top5Count', 'top5_count', default=0))}", "SCORE --"
        score_rank = int(score_rank)
        delta = score_rank - display_rank
        state = favorite_trend_state(display_rank, score_rank, thresholds)
        return str(points), f"{delta:+d}", state, f"TOP5 {int(value(item, 'top5Count', 'top5_count', default=0))}", f"SCORE #{score_rank}"
    if mode == "midseason-change":
        mid = value(item, "midseasonScore", "midseason_score")
        if mid is None:
            return f"{score:.2f}", "—", "flat", f"MID N{value(item, 'midseasonVoters', 'midseason_voters', default='--')}", "MID --"
        mid = float(mid)
        delta = score - mid
        state = midseason_trend_state(score, mid, thresholds)
        return f"{score:.2f}", f"{delta:+.2f}", state, f"MID N{value(item, 'midseasonVoters', 'midseason_voters', default='--')}", f"MID {mid:.2f}"

    bgm = value(item, "bgmScore", "bgm_score")
    if bgm is None:
        return f"{score:.2f}", "—", "flat", f"投票数 {int(value(item, 'voters', default=0))}", "BGM --"
    bgm = float(bgm)
    delta = score - bgm
    state = trend_state(score, bgm, mode, thresholds)
    return f"{score:.2f}", f"{delta:+.2f}", state, f"投票数 {int(value(item, 'voters', default=0))}", f"BGM {bgm:.2f}"


def draw_row(canvas, draw, fonts, row: dict, idx: int, assets: Path, mode: str, thresholds: dict | None, cfg: dict):
    item = row["item"]
    section = row.get("section", mode)
    display_rank = int(row.get("display_rank", idx + 1))
    thresholds = thresholds or {}
    y = L.row_y[idx]
    rank_x1, rank_x2 = L.left, L.left + L.rank_w
    visual_x1, visual_x2 = rank_x2, rank_x2 + L.visual_w
    stats_x1, stats_x2 = visual_x2, L.right
    split = stats_x1 + L.stats_split
    bottom = y + L.row_h
    foot_y = bottom - L.stats_foot_h

    draw.rectangle((rank_x1 + 3, bottom, stats_x2 + 2, bottom + 4), fill=(48, 70, 72, 150))
    rank_color = COLORS["rank_top"] if display_rank <= 3 else COLORS["rank_normal"]
    draw.rectangle((rank_x1, y, rank_x2 - 1, bottom - 1), fill=rank_color)
    draw.rectangle((stats_x1, y, stats_x2 - 1, bottom - 1), fill=COLORS["stats"])

    image_path = assets / item.get("image", "") if item.get("image") else None
    if image_path and image_path.exists():
        with Image.open(image_path) as src:
            visual = crop_cover(src, (L.visual_w, L.row_h), item.get("focus", [0.5, 0.5]))
    else:
        visual = placeholder((L.visual_w, L.row_h), idx)
    visual = ImageEnhance.Brightness(visual).enhance(float(item.get("brightness", 0.78)))
    canvas.paste(visual, (visual_x1, y))

    veil = Image.new("RGBA", (L.visual_w, L.row_h), (0, 0, 0, 0))
    vd = ImageDraw.Draw(veil)
    for x in range(L.visual_w):
        horiz = 78 * (1 - x / max(1, L.visual_w - 1))
        for yy in range(L.row_h):
            vert = 64 * (yy / max(1, L.row_h - 1))
            vd.point((x, yy), fill=(0, 0, 0, round(min(145, 18 + horiz + vert))))
    canvas.alpha_composite(veil, (visual_x1, y))

    if mode in DUAL_MODES and idx in {0, 5}:
        draw_section_badge(draw, section, fonts, visual_x1, y)

    rank = str(display_rank)
    rank_box = draw.textbbox((0, 0), rank, font=fonts["rank"])
    rw, rh = rank_box[2] - rank_box[0], rank_box[3] - rank_box[1]
    draw.text((rank_x1 + (L.rank_w - rw) / 2, y + (L.row_h - rh) / 2 - 8), rank, font=fonts["rank"], fill=COLORS["white"] if display_rank <= 3 else COLORS["black"])

    lines, anime_font = resolve_title_lines(draw, item, fonts, L.visual_w - 44)
    line_h = 39 if anime_font is fonts["anime"] else 34
    title_y = bottom - 16 - line_h * len(lines)
    for line_no, line in enumerate(lines):
        draw.text((visual_x1 + 20, title_y + line_no * line_h), line, font=anime_font, fill=COLORS["white"], stroke_width=1, stroke_fill=COLORS["black"])

    metric_label, delta_label, state, left_foot, right_foot = row_values(item, mode, display_rank, thresholds)
    _center_text(draw, metric_label, fonts["metric"], (stats_x1, y, split, foot_y), COLORS["white"])
    paste_trend_icon(canvas, state, (split + 6, y + 27, split + 78, y + 91))
    draw_delta_text(draw, delta_label, fonts["trend_delta"], (split + 79, y, stats_x2 - 4, foot_y), COLORS["white"], minus_y_offset=int(value(cfg, "deltaMinusYOffset", "delta_minus_y_offset", default=L.delta_minus_y_offset)))

    strip_color = COLORS[f"trend_{state}"]
    strip_text = COLORS["white"] if state == "down" else COLORS["black"]
    draw.rectangle((stats_x1, foot_y, stats_x2 - 1, bottom - 1), fill=strip_color)
    _center_text(draw, left_foot, fonts["aux"], (stats_x1, foot_y, split, bottom), strip_text)
    _center_text(draw, right_foot, fonts["aux"], (split, foot_y, stats_x2, bottom), strip_text)


def render(cfg: dict, out: Path):
    mode = cfg.get("mode", "red")
    thresholds = cfg.get("thresholds", {}) or {}
    fonts = load_fonts(cfg)
    canvas = Image.new("RGBA", (L.width, L.height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)
    draw_header(draw, fonts, cfg)
    rows = display_rows(list(cfg.get("items", [])), mode)[:10]
    assets = Path(cfg.get("assets", "."))
    for idx, row in enumerate(rows):
        draw_row(canvas, draw, fonts, row, idx, assets, mode, thresholds, cfg)
    draw_stats_column_headers(draw, fonts, cfg)
    out.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("config", type=Path)
    ap.add_argument("-o", "--output", type=Path, default=Path("ranking-poster.png"))
    args = ap.parse_args()
    cfg = json.loads(args.config.read_text(encoding="utf-8"))
    render(cfg, args.output)


if __name__ == "__main__":
    main()
