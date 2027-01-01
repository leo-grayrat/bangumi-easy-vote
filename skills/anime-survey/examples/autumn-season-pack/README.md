# 秋季季节海报素材包范例（autumn-season-pack）

本目录是第一份可离线核验的季节海报模板参数范例，用于记录秋季发榜验证通过的选材标准、配色色值与 `postprocess.html` 后处理版式参数，不包含任何第三方版权原图。

## 关键参数摘要

- **季节标识**：`autumn`（秋番）
- **画布尺寸**：`1200 × 1800 px`（10px 卡片缝隙 + 150px 透明底栏）
- **推荐顶栏色**：`#4E6B8A`（提取自秋暮灰蓝天空，避免机械色相偏移产生的发脏土黄色）
- **脚注外描边色**：`#A87656`（配合 30px Noto Sans SC Bold、Tracking 100、行高 36px、4px 外描边纯白 2 行精炼脚注）
- **Logo 槽位**：左上品牌块 `0..344, 0..146` 严丝合缝裁切
- **对角前景装饰**：右上单枫叶（`width=70`, `x=1120, y=126`）+ 左下双枫叶大件探出画布（`width=220`, `x=-20, y=1620`），均配 `distance=0, blur=3px` 轻量紧贴投影

## 生成本地实机素材包

选定本地背景原图与手绘拆件后，在 `skills/anime-survey/` 目录运行：

```bash
python scripts/poster_assets.py build-pack \
  --bg local/autumn_bg.png \
  --logo local/club_logo.png \
  --top-right-prop local/props/prop_01.png \
  --bottom-left-prop local/props/prop_02.png \
  --season autumn \
  --header-color "#4E6B8A" \
  --stroke-color "#A87656" \
  -o local/2026-autumn-pack
```

生成的目录（含 `background.png`、`logo.png`、`prop_top_right.png`、`prop_bottom_left.png` 与 `pack-manifest.json`）可直接拖入 `postprocess.html` 一次性出齐整套 5 张成品 PNG 与分层 PSD。
