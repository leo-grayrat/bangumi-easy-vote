"""Unit tests for skills/anime-survey/scripts/poster_assets.py."""
from __future__ import annotations

import contextlib
import io
import json
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import patch

from PIL import Image, ImageDraw

SKILL_DIR = pathlib.Path(__file__).resolve().parents[1]
SCRIPTS_DIR = SKILL_DIR / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import poster_assets as pa


def _png_bytes(size: tuple[int, int], rgb: tuple[int, int, int]) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, rgb).save(buf, format="PNG")
    return buf.getvalue()


def _make_board(path: pathlib.Path, width: int = 1200, height: int = 1800) -> pathlib.Path:
    img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.rectangle((0, 0, 343, 145), fill=(255, 102, 113, 255))
    draw.rectangle((344, 0, width - 1, 145), fill=(0, 0, 0, 255))
    draw.rectangle((500, 30, 1140, 120), fill=(255, 255, 255, 255))
    for i in range(10):
        y0 = 160 + i * 146
        if y0 >= height - 150:
            break
        draw.rectangle((20, y0, width - 20, min(y0 + 135, height - 151)), fill=(30, 32, 40, 255))
    img.save(path, format="PNG")
    return path


class TestParsingAndPresets(unittest.TestCase):
    def test_hex_and_crop_parsers(self):
        self.assertEqual(pa.parse_hex_color("#4e6b8a"), (78, 107, 138))
        self.assertEqual(pa.parse_hex_color("abc"), (170, 187, 204))
        self.assertEqual(pa.format_hex_color((78, 107, 138)), "#4E6B8A")
        with self.assertRaises(ValueError):
            pa.parse_hex_color("#12345")
        self.assertEqual(pa.parse_crop_box("0.55,0,1,1"), (0.55, 0.0, 1.0, 1.0))
        with self.assertRaises(ValueError):
            pa.parse_crop_box("0.8,0,0.4,1")

    def test_all_four_seasons_have_valid_two_tag_queries(self):
        for season in ("spring", "summer", "autumn", "winter"):
            self.assertIn(season, pa.SEASON_PRESETS)
            queries = pa.SEASON_PRESETS[season]
            self.assertTrue(queries)
            for q in queries:
                self.assertLessEqual(len(q.split()), 2, f"Safebooru 匿名查询不得超 2 个 tag: {q}")


class TestSearchFilteringAndContactSheet(unittest.TestCase):
    def test_filter_enforces_2500px_and_excludes_ai_and_game_assets(self):
        posts = [
            {
                "id": 1,
                "pixiv_id": 10001,
                "rating": "g",
                "image_width": 2500,
                "image_height": 1800,
                "fav_count": 300,
                "tag_string": "autumn sky scenery clouds",
                "source": "https://www.pixiv.net/artworks/10001",
            },
            {
                "id": 2,
                "pixiv_id": 10002,
                "rating": "g",
                "image_width": 2499,
                "image_height": 1800,
                "fav_count": 900,
                "tag_string": "autumn sky scenery",
                "source": "https://www.pixiv.net/artworks/10002",
            },
            {
                "id": 3,
                "pixiv_id": 10003,
                "rating": "g",
                "image_width": 3840,
                "image_height": 2160,
                "fav_count": 800,
                "tag_string": "autumn sky ai-generated",
                "source": "https://www.pixiv.net/artworks/10003",
            },
            {
                "id": 4,
                "pixiv_id": 10004,
                "rating": "g",
                "image_width": 3840,
                "image_height": 2160,
                "fav_count": 700,
                "tag_string": "autumn sky ai-assisted",
                "source": "https://www.pixiv.net/artworks/10004",
            },
            {
                "id": 5,
                "pixiv_id": 10005,
                "rating": "g",
                "image_width": 3840,
                "image_height": 2160,
                "fav_count": 650,
                "tag_string": "autumn sky game_cg visual_novel",
                "source": "https://www.pixiv.net/artworks/10005",
            },
            {
                "id": 6,
                "pixiv_id": 10006,
                "rating": "g",
                "image_width": 3840,
                "image_height": 2160,
                "fav_count": 600,
                "tag_string": "autumn sky",
                "source": "https://sozaino.site/okumono/bg01",
            },
        ]
        result = pa.filter_pixiv_posts(posts)
        self.assertEqual([p["pixiv_id"] for p in result], [10001])

    def test_search_raises_on_safebooru_error_dict(self):
        error_payload = json.dumps(
            {"success": False, "message": "You cannot search for more than 2 tags at a time."}
        ).encode("utf-8")
        with self.assertRaises(RuntimeError) as ctx:
            pa.search_pixiv_candidates(["a b c"], fetcher=lambda _url: error_payload)
        self.assertIn("2 tags", str(ctx.exception))

    def test_search_bg_records_failed_thumbnails_and_prefers_preview_url(self):
        requested: list[str] = []
        posts = [
            {
                "id": 11,
                "pixiv_id": 55555,
                "rating": "g",
                "image_width": 3200,
                "image_height": 2200,
                "fav_count": 500,
                "tag_string": "autumn sky clouds",
                "tag_string_artist": "紅葉絵師",
                "preview_file_url": "https://mock.local/thumb_ok.png",
                "file_url": "https://mock.local/full_should_not_fetch.png",
            },
            {
                "id": 12,
                "pixiv_id": 66666,
                "rating": "g",
                "image_width": 3000,
                "image_height": 2000,
                "fav_count": 400,
                "tag_string": "autumn sky clouds",
                "tag_string_artist": "失败测试",
                "preview_file_url": "https://mock.local/thumb_broken.png",
            },
        ]

        def fake_get(url: str, timeout: int = 15) -> bytes:
            requested.append(url)
            if "posts.json" in url:
                return json.dumps(posts, ensure_ascii=False).encode("utf-8")
            if "thumb_broken" in url:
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
            self.assertEqual(len(meta["failed_thumbnails"]), 1)
            self.assertEqual(meta["failed_thumbnails"][0]["pixiv_id"], 66666)
            self.assertIn("66666", err_buf.getvalue())
            self.assertTrue((out_dir / "contact_sheet.jpg").is_file())


class TestPreviewSplitClearanceAndPack(unittest.TestCase):
    def test_preview_bg_single_and_batch_modes(self):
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

            # Single image with manual crop
            single_out = root / "single"
            pa.main(["preview-bg", str(cands[0]), "--ranking-png", str(board), "--crop", "0.55,0,1,1", "--header-color", "#4E6B8A", "-o", str(single_out)])
            self.assertTrue((single_out / "cand_1_bg_1200x1800.png").is_file())
            self.assertTrue((single_out / "cand_1_preview.jpg").is_file())

            # Batch 4 images auto scenic corner
            batch_out = root / "batch"
            pa.main(["preview-bg", *[str(c) for c in cands], "--ranking-png", str(board), "-o", str(batch_out)])
            sheet = batch_out / "comparison_sheet.jpg"
            self.assertTrue(sheet.is_file())
            summary = json.loads((batch_out / "preview_summary.json").read_text(encoding="utf-8"))
            self.assertEqual(len(summary), 4)

    def test_split_white_bg_preserves_interior_white_and_clears_exterior(self):
        img = Image.new("RGB", (500, 300), (255, 255, 255))
        draw = ImageDraw.Draw(img)
        # Left piece with white hole/highlight inside
        draw.ellipse((40, 40, 180, 180), fill=(210, 60, 45))
        draw.ellipse((90, 90, 130, 130), fill=(255, 255, 255))
        # Right piece
        draw.ellipse((280, 70, 430, 220), fill=(55, 145, 95))

        parts = pa.split_transparent_components(img, min_pixels=400)
        self.assertEqual(len(parts), 2)
        left_crop = parts[0][1]
        # Outer corners transparent
        self.assertEqual(left_crop.getpixel((0, 0))[3], 0)
        # Center highlight pixel remains opaque white!
        cx, cy = left_crop.width // 2, left_crop.height // 2
        self.assertEqual(left_crop.getpixel((cx, cy))[3], 255)

    def test_check_clearance_shadow_zero_drift_and_negative_coords(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            boards_dir = root / "boards"
            boards_dir.mkdir()
            for name in ("red.png", "black.png", "favorite.png", "controversy.png", "bgm-deviation.png"):
                _make_board(boards_dir / name)

            bg_16_9 = root / "bg_wide.png"
            Image.new("RGB", (1600, 900), (78, 107, 138)).save(bg_16_9)
            tr = root / "tr.png"
            Image.new("RGBA", (80, 80), (245, 20, 20, 255)).save(tr)
            bl = root / "bl.png"
            Image.new("RGBA", (150, 150), (20, 210, 235, 255)).save(bl)

            out_off = root / "off.png"
            out_on = root / "on.png"
            pa.main([
                "check-clearance",
                "--rankings-dir", str(boards_dir),
                "--bg", str(bg_16_9),
                "--top-right-prop", str(tr), "--top-right-x=1050", "--top-right-y=30",
                "--bottom-left-prop", str(bl), "--bottom-left-x=-35", "--bottom-left-y=1700",
                "-o", str(out_off),
            ])
            pa.main([
                "check-clearance",
                "--rankings-dir", str(boards_dir),
                "--bg", str(bg_16_9),
                "--top-right-prop", str(tr), "--top-right-x=1050", "--top-right-y=30",
                "--bottom-left-prop", str(bl), "--bottom-left-x=-35", "--bottom-left-y=1700",
                "--shadow",
                "-o", str(out_on),
            ])
            with Image.open(out_off) as im_off, Image.open(out_on) as im_on:
                self.assertEqual(im_off.size, im_on.size)
                # Verify bright red TR prop stays at identical coordinates (0px drift)
                def red_bbox(im: Image.Image) -> tuple[int, int, int, int]:
                    px = im.load()
                    xs, ys = [], []
                    for y in range(266):
                        for x in range(480):
                            r, g, b = px[x, y]
                            if r > 220 and g < 45 and b < 45:
                                xs.append(x)
                                ys.append(y)
                    return min(xs), min(ys), max(xs), max(ys)

                self.assertEqual(red_bbox(im_off), red_bbox(im_on))

    def test_build_pack_and_autumn_example(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            bg = root / "bg.png"
            im = Image.new("RGB", (2800, 1900), (78, 107, 138))
            ImageDraw.Draw(im).rectangle((0, 900, 2799, 1899), fill=(210, 115, 55))
            im.save(bg)
            logo = root / "logo.png"
            Image.new("RGBA", (344, 146), (255, 102, 113, 255)).save(logo)
            tr = root / "tr.png"
            Image.new("RGBA", (70, 70), (220, 60, 40, 255)).save(tr)
            bl = root / "bl.png"
            Image.new("RGBA", (180, 180), (200, 110, 35, 255)).save(bl)

            pack_dir = root / "pack"
            pa.main([
                "build-pack",
                "--bg", str(bg),
                "--logo", str(logo),
                "--top-right-prop", str(tr),
                "--bottom-left-prop", str(bl),
                "--season", "autumn",
                "-o", str(pack_dir),
            ])
            manifest = json.loads((pack_dir / "pack-manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(manifest["season"], "autumn")
            self.assertEqual(manifest["target"], "postprocess.html")
            self.assertRegex(manifest["palette"]["recommendedHeaderColor"], r"^#[0-9A-F]{6}$")
            self.assertRegex(manifest["palette"]["recommendedStrokeColor"], r"^#[0-9A-F]{6}$")
            for rel in manifest["assets"].values():
                self.assertTrue((pack_dir / rel).is_file())

        # Also validate bundled synthetic autumn example manifest
        example_manifest = SKILL_DIR / "examples" / "autumn-season-pack" / "pack-manifest.json"
        self.assertTrue(example_manifest.is_file())
        ex = json.loads(example_manifest.read_text(encoding="utf-8"))
        self.assertEqual(ex["season"], "autumn")
        self.assertEqual(ex["palette"]["recommendedHeaderColor"], "#4E6B8A")
        self.assertEqual(ex["palette"]["recommendedStrokeColor"], "#A87656")


if __name__ == "__main__":
    unittest.main()
