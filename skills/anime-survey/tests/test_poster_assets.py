"""Offline unit tests for skills/anime-survey/scripts/poster_assets.py."""
from __future__ import annotations

import contextlib
import io
import json
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import patch

from PIL import Image, ImageChops, ImageDraw

SKILL_DIR = pathlib.Path(__file__).resolve().parents[1]
SCRIPTS_DIR = SKILL_DIR / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import poster_assets as pa


def _png_bytes(size: tuple[int, int], rgb: tuple[int, int, int]) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, rgb).save(buf, format="PNG")
    return buf.getvalue()


def _truncated_png_bytes() -> bytes:
    """Create a PNG whose header opens via Image.open() but raises OSError during load()."""
    img = Image.new("RGB", (180, 120))
    px = img.load()
    for y in range(120):
        for x in range(180):
            px[x, y] = ((x * 17 + y * 31) % 256, (x * 7 + y * 13) % 256, (x * 3 + y * 29) % 256)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    full = buf.getvalue()
    return full[: len(full) // 2]


def _make_board(
    path: pathlib.Path,
    *,
    width: int = 1200,
    height: int = 1800,
    tr_marker: tuple[int, int, int] | None = None,
    bl_marker: tuple[int, int, int] | None = None,
) -> pathlib.Path:
    img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.rectangle((0, 0, 343, 145), fill=(255, 102, 113, 255))
    draw.rectangle((344, 0, width - 1, 145), fill=(0, 0, 0, 255))
    draw.rectangle((500, 30, 1020, 120), fill=(255, 255, 255, 255))
    for i in range(10):
        y0 = 160 + i * 146
        if y0 >= height - 150:
            break
        draw.rectangle((20, y0, width - 20, min(y0 + 135, height - 151)), fill=(30, 32, 40, 255))
    if tr_marker is not None:
        # Visible in TR crop (x in 720..1200, y in 0..240), clear of TR prop at (1050, 30)
        draw.rectangle((760, 175, 880, 225), fill=(*tr_marker, 255))
    if bl_marker is not None:
        # Visible in BL crop (x in 0..480, y in 1560..1800), clear of BL prop at (-35, 1700)
        draw.rectangle((260, 1680, 420, 1760), fill=(*bl_marker, 255))
    img.save(path, format="PNG")
    return path


class TestParsingPresetsAndCli(unittest.TestCase):
    def test_hex_crop_and_season_parsers(self):
        self.assertEqual(pa.parse_hex_color("#4e6b8a"), (78, 107, 138))
        self.assertEqual(pa.parse_hex_color("abc"), (170, 187, 204))
        with self.assertRaises(ValueError):
            pa.parse_hex_color("#12345")
        self.assertEqual(pa.parse_crop_box("0.55,0,1,1"), (0.55, 0.0, 1.0, 1.0))
        with self.assertRaises(ValueError):
            pa.parse_crop_box("0.8,0,0.4,1")
        for alias, expected in (("spring", "spring"), ("春", "spring"), ("fall", "autumn"), ("秋", "autumn"), ("冬", "winter")):
            self.assertEqual(pa.resolve_season(alias), expected)
        with self.assertRaises(ValueError):
            pa.resolve_season("monsoon")

    def test_all_four_seasons_have_valid_two_tag_queries(self):
        for season in ("spring", "summer", "autumn", "winter"):
            queries = pa.SEASON_PRESETS[season]
            self.assertTrue(queries)
            for q in queries:
                self.assertLessEqual(len(q.split()), 2, f"Safebooru 匿名查询不得超 2 个 tag: {q}")

    def test_cli_exposes_only_four_core_subcommands(self):
        parser = pa.build_parser()
        sub_actions = [a for a in parser._actions if isinstance(a, pa.argparse._SubParsersAction)]
        self.assertEqual(set(sub_actions[0].choices.keys()), {"search-bg", "preview-bg", "split-props", "check-clearance"})


class TestSearchBgAndCjkFonts(unittest.TestCase):
    def test_filter_enforces_2500px_and_excludes_ai_and_game_assets(self):
        posts = [
            {"id": 1, "pixiv_id": 10001, "rating": "g", "image_width": 2500, "image_height": 1800, "fav_count": 300, "tag_string": "autumn sky", "source": "https://www.pixiv.net/artworks/10001"},
            {"id": 2, "pixiv_id": 10002, "rating": "g", "image_width": 2499, "image_height": 1800, "fav_count": 900, "tag_string": "autumn sky", "source": "https://www.pixiv.net/artworks/10002"},
            {"id": 3, "pixiv_id": 10003, "rating": "g", "image_width": 3840, "image_height": 2160, "fav_count": 800, "tag_string": "autumn sky ai-generated", "source": "https://www.pixiv.net/artworks/10003"},
            {"id": 4, "pixiv_id": 10004, "rating": "g", "image_width": 3840, "image_height": 2160, "fav_count": 700, "tag_string": "autumn sky ai-assisted", "source": "https://www.pixiv.net/artworks/10004"},
            {"id": 5, "pixiv_id": 10005, "rating": "g", "image_width": 3840, "image_height": 2160, "fav_count": 680, "aiType": 2, "tag_string": "autumn sky", "source": "https://www.pixiv.net/artworks/10005"},
            {"id": 6, "pixiv_id": 10006, "rating": "g", "image_width": 3840, "image_height": 2160, "fav_count": 650, "tag_string": "autumn sky game_cg visual_novel", "source": "https://www.pixiv.net/artworks/10006"},
            {"id": 7, "pixiv_id": 10007, "rating": "g", "image_width": 3840, "image_height": 2160, "fav_count": 600, "tag_string": "autumn sky", "source": "https://sozaino.site/okumono/bg01"},
        ]
        self.assertEqual([p["pixiv_id"] for p in pa.filter_pixiv_posts(posts)], [10001])

    def test_search_raises_on_safebooru_error_dict(self):
        payload = json.dumps({"success": False, "message": "You cannot search for more than 2 tags at a time."}).encode("utf-8")
        with self.assertRaises(RuntimeError) as ctx:
            pa.search_pixiv_candidates(["a b c"], fetcher=lambda _url: payload)
        self.assertIn("2 tags", str(ctx.exception))

    def test_cjk_font_renders_distinct_glyphs_and_fails_loudly_when_missing(self):
        font = pa.load_cjk_font(size=18)
        self.assertTrue(pa._font_supports_cjk(font))

        c1, c2 = Image.new("L", (64, 40), 0), Image.new("L", (64, 40), 0)
        ImageDraw.Draw(c1).text((4, 4), "紅葉絵師", fill=255, font=font)
        ImageDraw.Draw(c2).text((4, 4), "春风画师", fill=255, font=font)
        self.assertIsNotNone(ImageChops.difference(c1, c2).getbbox())

        with patch.object(pa, "_cjk_font_candidates", return_value=[]):
            with self.assertRaises(RuntimeError) as ctx:
                pa.load_cjk_font(size=16)
            self.assertIn("fonts-noto-cjk", str(ctx.exception))

        with self.assertRaises(RuntimeError):
            pa.load_cjk_font(size=16, font_path="/nonexistent/path/missing-cjk.ttc")

    def test_search_bg_handles_truncated_png_and_http_errors_without_crashing(self):
        requested: list[str] = []
        truncated = _truncated_png_bytes()
        # Sanity check: Image.open() accepts the truncated stream, only load() fails
        with Image.open(io.BytesIO(truncated)) as probe:
            with self.assertRaises(OSError):
                probe.load()

        posts = [
            {
                "id": 11, "pixiv_id": 55555, "rating": "g", "image_width": 3200, "image_height": 2200, "fav_count": 500,
                "tag_string": "autumn sky", "tag_string_artist": "紅葉絵師",
                "preview_file_url": "https://mock.local/thumb_ok.png",
                "file_url": "https://mock.local/full_should_not_fetch.png",
            },
            {
                "id": 12, "pixiv_id": 66666, "rating": "g", "image_width": 3000, "image_height": 2000, "fav_count": 450,
                "tag_string": "autumn sky", "tag_string_artist": "截断图测试",
                "preview_file_url": "https://mock.local/thumb_truncated.png",
            },
            {
                "id": 13, "pixiv_id": 77777, "rating": "g", "image_width": 3000, "image_height": 2000, "fav_count": 400,
                "tag_string": "autumn sky", "tag_string_artist": "网络错误",
                "preview_file_url": "https://mock.local/thumb_404.png",
            },
        ]

        def fake_get(url: str, timeout: int = 15) -> bytes:
            requested.append(url)
            if "posts.json" in url:
                return json.dumps(posts, ensure_ascii=False).encode("utf-8")
            if "thumb_truncated" in url:
                return truncated
            if "thumb_404" in url:
                raise OSError("simulated 404")
            return _png_bytes((200, 140), (220, 120, 50))

        with tempfile.TemporaryDirectory() as tmp:
            out_dir = pathlib.Path(tmp) / "out"
            err_buf = io.StringIO()
            with patch.object(pa, "http_get_bytes", side_effect=fake_get), contextlib.redirect_stderr(err_buf):
                pa.main(["search-bg", "--season", "autumn", "-o", str(out_dir)])

            self.assertIn("https://mock.local/thumb_ok.png", requested)
            self.assertNotIn("https://mock.local/full_should_not_fetch.png", requested)
            meta = json.loads((out_dir / "candidates.json").read_text(encoding="utf-8"))
            failed_ids = [item["pixiv_id"] for item in meta["failed_thumbnails"]]
            self.assertEqual(failed_ids, [66666, 77777])
            self.assertIn("66666", err_buf.getvalue())
            self.assertIn("77777", err_buf.getvalue())
            with Image.open(out_dir / "contact_sheet.jpg") as sheet:
                self.assertEqual(sheet.size, (360, 302))


class TestPreviewBg(unittest.TestCase):
    def test_preview_bg_single_and_four_image_comparison_sheet(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            board = _make_board(root / "red.png")
            cands = []
            for idx, col in enumerate(((230, 110, 40), (65, 120, 190), (60, 170, 95), (220, 110, 160)), 1):
                p = root / f"cand_{idx}.png"
                im = Image.new("RGB", (3000, 2000), col)
                ImageDraw.Draw(im).rectangle((200, 300, 900, 1900), fill=(25, 25, 30))
                im.save(p)
                cands.append(p)

            single_out = root / "single"
            pa.main(["preview-bg", str(cands[0]), "--ranking-png", str(board), "--crop", "0.55,0,1,1", "--header-color", "#4E6B8A", "-o", str(single_out)])
            self.assertTrue((single_out / "01_cand_1_bg.png").is_file())
            self.assertTrue((single_out / "01_cand_1_preview.jpg").is_file())

            batch_out = root / "batch"
            pa.main(["preview-bg", *[str(c) for c in cands], "--ranking-png", str(board), "-o", str(batch_out)])
            self.assertTrue((batch_out / "comparison_sheet.jpg").is_file())
            summary = json.loads((batch_out / "preview_summary.json").read_text(encoding="utf-8"))
            self.assertEqual(len(summary), 4)
            self.assertEqual([row["previewFile"] for row in summary], [f"0{i}_cand_{i}_preview.jpg" for i in range(1, 5)])

    def test_preview_bg_rejects_manifest_missing_local_path_with_clear_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            board = _make_board(root / "red.png")
            remote_only = root / "candidates.json"
            remote_only.write_text(
                json.dumps({"candidates": [{"pixiv_id": 12345, "file_url": "https://cdn.example/12345.png"}]}),
                encoding="utf-8",
            )
            with self.assertRaises(ValueError) as ctx:
                pa.main(["preview-bg", str(remote_only), "--ranking-png", str(board), "-o", str(root / "out")])
            msg = str(ctx.exception)
            self.assertIn("第 1 条", msg)
            self.assertIn("path", msg)
            self.assertIn("file_url", msg)

    def test_preview_bg_unique_output_names_prevent_overwrite_for_same_stem_and_multi_crop(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            board = _make_board(root / "red.png")
            dir_a, dir_b = root / "a", root / "b"
            dir_a.mkdir()
            dir_b.mkdir()
            img_a, img_b = dir_a / "scene.png", dir_b / "scene.png"
            # Different solid colors so any overwrite would make pixel samples match
            Image.new("RGB", (2400, 1800), (220, 40, 40)).save(img_a)
            Image.new("RGB", (2400, 1800), (30, 190, 60)).save(img_b)

            # Split image: left half blue, right half orange (for same-image multi-crop test)
            split_img = root / "split.png"
            im_split = Image.new("RGB", (2400, 1800), (30, 80, 220))
            ImageDraw.Draw(im_split).rectangle((1200, 0, 2399, 1799), fill=(235, 140, 20))
            im_split.save(split_img)

            manifest = root / "manifest.json"
            manifest.write_text(
                json.dumps([
                    {"path": str(img_a), "label": "A红"},
                    {"path": str(img_b), "label": "B绿"},
                    {"path": str(split_img), "label": "Split左", "crop": "0,0,0.5,1"},
                    {"path": str(split_img), "label": "Split右", "crop": "0.5,0,1,1"},
                ], ensure_ascii=False),
                encoding="utf-8",
            )

            out_dir = root / "out"
            pa.main(["preview-bg", str(manifest), "--ranking-png", str(board), "--save-bg", "-o", str(out_dir)])
            summary = json.loads((out_dir / "preview_summary.json").read_text(encoding="utf-8"))
            self.assertEqual(len(summary), 4)
            prev_names = [row["previewFile"] for row in summary]
            bg_names = [row["croppedBgFile"] for row in summary]
            self.assertEqual(prev_names, ["01_scene_preview.jpg", "02_scene_preview.jpg", "03_split_preview.jpg", "04_split_preview.jpg"])
            self.assertEqual(bg_names, ["01_scene_bg.png", "02_scene_bg.png", "03_split_bg.png", "04_split_bg.png"])

            # Verify each saved bg actually holds distinct expected color (no overwrite)
            expected_rgb = [(220, 40, 40), (30, 190, 60), (30, 80, 220), (235, 140, 20)]
            for row, expected in zip(summary, expected_rgb):
                self.assertTrue((out_dir / row["previewFile"]).is_file())
                with Image.open(out_dir / row["croppedBgFile"]) as bg_im:
                    self.assertEqual(bg_im.size, (1200, 1800))
                    self.assertEqual(bg_im.getpixel((600, 900)), expected)


class TestSplitProps(unittest.TestCase):
    def test_split_transparent_png_and_optional_shadow(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            sheet = root / "alpha_props.png"
            img = Image.new("RGBA", (500, 260), (0, 0, 0, 0))
            draw = ImageDraw.Draw(img)
            draw.ellipse((30, 40, 160, 170), fill=(220, 70, 50, 255))
            draw.ellipse((280, 50, 430, 200), fill=(60, 150, 95, 255))
            img.save(sheet)

            out_dir = root / "out_alpha"
            pa.main(["split-props", str(sheet), "--shadow", "-o", str(out_dir)])
            manifest = json.loads((out_dir / "props_manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(len(manifest), 2)
            self.assertTrue((out_dir / "props_contact_sheet.jpg").is_file())
            for item in manifest:
                with Image.open(out_dir / item["file"]) as prop_im:
                    self.assertEqual(prop_im.mode, "RGBA")
                    self.assertEqual(prop_im.getpixel((0, 0))[3], 0)

    def test_split_white_bg_preserves_interior_white_and_clears_exterior(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            src_jpg = root / "handdrawn.jpg"
            img = Image.new("RGB", (500, 300), (255, 255, 255))
            draw = ImageDraw.Draw(img)
            draw.ellipse((40, 40, 180, 180), fill=(210, 60, 45))
            draw.ellipse((90, 90, 130, 130), fill=(255, 255, 255))
            draw.ellipse((280, 70, 430, 220), fill=(55, 145, 95))
            img.save(src_jpg, quality=98)

            out_dir = root / "out_white"
            pa.main(["split-props", str(src_jpg), "--white-bg", "-o", str(out_dir)])
            manifest = json.loads((out_dir / "props_manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(len(manifest), 2)
            with Image.open(out_dir / "prop_01.png") as left_crop:
                self.assertEqual(left_crop.getpixel((0, 0))[3], 0)
                cx, cy = left_crop.width // 2, left_crop.height // 2
                self.assertEqual(left_crop.getpixel((cx, cy))[3], 255)


class TestCheckClearance(unittest.TestCase):
    def test_five_boards_dual_corner_shadow_zero_drift_negative_coords_and_all_five_regions(self):
        # Sorted filename order determines row 0..4 in clearance strip
        boards_spec = [
            ("01_bgm-deviation.png", (250, 30, 210), (30, 240, 190)),
            ("02_black.png", (40, 220, 40), (245, 210, 20)),
            ("03_controversy.png", (25, 120, 250), (240, 110, 30)),
            ("04_favorite.png", (245, 230, 40), (160, 50, 245)),
            ("05_red.png", (30, 225, 235), (245, 60, 135)),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            boards_dir = root / "boards"
            boards_dir.mkdir()
            for fname, tr_col, bl_col in boards_spec:
                _make_board(boards_dir / fname, tr_marker=tr_col, bl_marker=bl_col)

            bg_16_9 = root / "bg_wide.png"
            Image.new("RGB", (1600, 900), (78, 107, 138)).save(bg_16_9)
            tr = root / "tr.png"
            Image.new("RGBA", (80, 80), (245, 20, 20, 255)).save(tr)
            bl = root / "bl.png"
            Image.new("RGBA", (150, 150), (20, 210, 235, 255)).save(bl)

            out_off, out_on = root / "off.png", root / "on.png"
            base_args = [
                "check-clearance",
                "--rankings-dir", str(boards_dir),
                "--bg", str(bg_16_9),
                "--top-right-prop", str(tr), "--top-right-x=1050", "--top-right-y=30",
                "--bottom-left-prop", str(bl), "--bottom-left-x=-35", "--bottom-left-y=1700",
            ]
            pa.main([*base_args, "-o", str(out_off)])
            pa.main([*base_args, "--shadow", "-o", str(out_on)])

            with Image.open(out_off) as im_off, Image.open(out_on) as im_on:
                row_h, label_h, crop_w, col_gap = 266, 26, 480, 8
                self.assertEqual(im_off.size, (crop_w * 2 + col_gap, 5 * row_h))
                self.assertEqual(im_off.size, im_on.size)

                # 1) Verify TR prop bounding box has 0px drift with --shadow enabled
                def red_bbox(im: Image.Image) -> tuple[int, int, int, int]:
                    px = im.load()
                    xs, ys = [], []
                    for y in range(row_h):
                        for x in range(crop_w):
                            r, g, b = px[x, y]
                            if r > 220 and g < 45 and b < 45:
                                xs.append(x)
                                ys.append(y)
                    return min(xs), min(ys), max(xs), max(ys)

                self.assertEqual(red_bbox(im_off), red_bbox(im_on))

                # 2) Verify negative-coord BL prop is clipped cleanly and visible on left edge of BL panel
                self.assertEqual(im_off.getpixel((crop_w + col_gap + 10, label_h + (1700 - 1560) + 20)), (20, 210, 235))

                # 3) Assert every single one of the 5 boards' unique TR & BL visual regions appears in its own row
                for row_idx, (fname, tr_col, bl_col) in enumerate(boards_spec):
                    y_top = row_idx * row_h + label_h
                    # Board TR marker rect is at board (760..880, 175..225) -> TR crop local (40..160, 175..225)
                    tr_px = im_on.getpixel((100, y_top + 200))
                    # Board BL marker rect is at board (260..420, 1680..1760) -> BL crop local (260..420, 120..200)
                    bl_px = im_on.getpixel((crop_w + col_gap + 340, y_top + 160))
                    self.assertEqual(tr_px, tr_col, f"第 {row_idx + 1} 榜 {fname} 右上角独有区域未正确呈现")
                    self.assertEqual(bl_px, bl_col, f"第 {row_idx + 1} 榜 {fname} 左下角独有区域未正确呈现")


if __name__ == "__main__":
    unittest.main()
