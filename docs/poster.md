# 排行榜长图

六种榜单的数据样例位于 [`web/samples/`](../web/samples/)。海报统一通过 EasyVote 工作台的“排行榜海报”页面（`poster.html`）编辑与导出。

当前包含：

- `sample.json`：完结评分红榜；
- `sample-black.json`：完结评分黑榜；
- `sample-favorite.json`：完结喜爱度榜；
- `sample-controversy.json`：完结争议 / 一致榜；
- `sample-midseason-change.json`：中期到完结涨跌榜；
- `sample-bgm-deviation.json`：社内 / Bangumi 评分偏差榜。

参考画布为 **1200×1800**。榜单单行拆成 110 px 名次区、699 px 视觉图区和 345 px 数据区。横版视觉图按 cover 方式裁切，工作台保存 `zoom / offsetX / offsetY` 非破坏裁切参数。

## 六种榜单模式

`poster.html` 现在支持：

- `red`：评分红榜 TOP 10；
- `black`：评分黑榜 BOTTOM 10；
- `favorite`：喜爱度 TOP 10；
- `controversy`：标准差最高 5 部 + 最低 5 部；
- `midseason-change`：中期到完结涨幅最高 5 部 + 跌幅最大 5 部；
- `bgm-deviation`：相对 Bangumi 偏高最多 5 部 + 偏低最多 5 部。

后三种双分区榜单都使用独立的 1～5 名次，上下分区不会重复同一条目。

## 浏览器编辑器

Windows 用户双击仓库根目录的 `Start.bat`，源码运行方式见[开发文档](development.md)。然后从顶部进入 **“排行榜海报”**。工作台可以：

- 在六种榜单之间切换，每种模式保存自己的本地编辑状态；
- 载入六份内置榜单或整理后的项目 JSON；
- 逐项修改当前模式需要的均分、人数、BGM 分数、标准差、喜爱分、排名或中期数据；
- 在页面上直接调整当前模式的 ↓ / ↑ 箭头阈值；
- 给每一项导入本地视觉图，并在 699×136 视窗里拖动、缩放裁切；
- 复用视觉方案、使用 TMDB 选图、修改字体和字号；
- 实时预览并导出 1200×1800 透明 PNG；
- 下载不含图片和字体二进制的海报项目 JSON。

## 本地保存与视觉方案

排行榜海报不依附问卷项目。六种榜单各自保留最近一次编辑状态，所有榜单共用视觉方案库：

- `.local/poster-assets/`：本地导入或 TMDB 选中的原始图片，按内容标识保存，同一原图可供多个方案复用。
- `.local/poster-visuals.json`：全局视觉方案库，保存作品匹配、图片引用、裁切、缩放、亮度及显示名称。
- `.local/poster-projects/<榜单>.json`：各榜单的标题、样式、评分数据与所选视觉方案 ID。
- `.local/poster-postprocess.json`：跨榜单共享的后处理包装配置（标题栏背景色、背景、Logo、可选前景装饰与脚注排版参数）以及按榜单独立保存的右下描述文案。

切换榜单不会自动替换选图。同一作品可以从“已有视觉方案”复用此前调好的图片；修改共享方案后，其他引用它的榜单再次打开时使用新参数。

导出的海报 JSON 包含当前视觉参数，但不内嵌图片、字体或 TMDB 凭据。重新导入时使用现有视觉方案；旧版存档不再读取。

这些本地状态以及原始问卷 Excel 都不应提交到仓库。

## 各模式信息结构

### 评分红榜 / 黑榜

- 主值：`AVERAGE SCORE`
- 对比：`VS BANGUMI`
- 底栏：`投票数 N / BGM x.xx`

排序：红榜按均分降序，黑榜按均分升序；同分时均由评分人数更多者优先。

### 喜爱度

- 主值：`FAVORITE PTS`
- 对比：`VS SCORE RANK`
- 底栏：`TOP5 N / SCORE #排名`

喜爱排名按喜爱分降序，同分时由进入 Top5 次数更多者优先。右侧排名差为 `社内评分排名 - 喜爱排名`。

### 争议 / 一致

- 上半：`MOST CONTROVERSIAL`
- 下半：`MOST CONSISTENT`
- 主值：`STD. DEV.`
- 对比：`VS BANGUMI`
- 底栏：`AVG x.xx · N人数 / BGM SD x.xx`

右侧差值为 `社内标准差 - BGM 标准差`，上下分区使用同一套箭头阈值。

### 中期 → 完结

- 上半：`MOST IMPROVED`
- 下半：`MOST DECLINED`
- 主值：完结 `AVERAGE SCORE`
- 对比：`VS MID-SEASON`
- 底栏：`MID N<中期评分人数> / MID <中期均分>`

变化量为 `完结均分 - 中期均分`。输入数据中的 `midseasonVoters` 明确表示中期评分人数，不是完结人数。

### BGM 偏差

- 上半：`MOST ABOVE BANGUMI`
- 下半：`MOST BELOW BANGUMI`
- 主值：`AVERAGE SCORE`
- 对比：`VS BANGUMI`
- 底栏：`投票数 N / BGM x.xx`

按 `社内均分 - BGM` 的差值分别取最高 5 部和最低 5 部。

## 箭头阈值

箭头使用从参考图提取的透明小素材。阈值是**海报项目数据的一部分**，浏览器编辑器可以直接修改；下面只是在新项目中的默认值，不代表以后调查必须继续沿用。

```text
评分 vs BGM：scoreBgmDown = 0.0，scoreBgmUp = 0.7
喜爱排名差：favoriteDown = 0，favoriteUp = 5
标准差差值：controversyDown = -0.5，controversyUp = 0.5
中期变化：midseasonDown = 0.0，midseasonUp = 0.0
```

具体判断：

```text
评分 vs BGM：delta < down -> down；delta >= up -> up；其余 flat
喜爱排名差：delta < down -> down；delta >= up -> up；其余 flat
标准差差值：delta <= down -> down；delta >= up -> up；其余 flat
中期变化：delta < down -> down；delta > up -> up；其余 flat
```

`red`、`black`、`bgm-deviation` 共用 `scoreBgmDown / scoreBgmUp`。旧项目中的 `redDown/redUp` 或 `blackDown/blackUp` 会按项目原模式读取；旧争议榜上下半区的两套阈值不再沿用，新项目统一使用一套标准差差值阈值。

## 透明输出与海报后处理（分层 PSD）

`poster.html` 导出的 Canvas PNG 保持透明底层。页头、名次块、视觉图、数据区等榜单组件仍然是不透明的。

如需为同一期多张榜单统一装配发布素材，可进入独立的 **“海报后处理”**（`postprocess.html`）：

- **共享包装参数**：背景图（支持铺满裁切、完整适应、原始尺寸，支持直接在大图预览画布上拖拽平移与滚轮缩放裁取风景一角并放开大幅偏移范围）、社团 Logo（默认贴合左上角 `344×146` 粉色品牌块并以无损图层蒙版裁切）、对角双前景装饰（左下主装饰与右上角点缀，均支持紧贴外投影 `distance=0, choke=2, size=3px`），以及 **标题栏背景色**（仅重绘顶部右侧 `x: 344..1200, y: 0..146` 共 `856×146` 像素标题色条，上传背景后自动采样推荐 4–6 个避开脏黄与 `#FF6671` 品牌粉撞色的高对比色块）。
- **按榜单独立的右下描述文案**：
  - 默认样式对齐原 PSD 模板：`Noto Sans SC Bold` `30px`、`Tracking 100` 宽字距、`36px` 行高、左对齐块整体右缘收边、纯白填色配 `4px` 浅柔外描边（支持「取底栏柔彩」从当前背景底栏取推荐描边色）；
  - 红榜、黑榜、喜爱榜、BGM 偏差榜预设均为 2 行精炼短句并动态代入当前项目的真实阈值；争议 / 一致榜提供 2 行简明统计口径预设；中期→完结变化榜初始留空、可按需手填；
  - 手动修改任一榜单文案后，切换榜单再切回会恢复该榜单自己的文案，也可随时一键恢复当前榜单预设。
- **跨榜防撞核验、批量 ZIP 导出与 1200×1800 分层 PSD**：预览区支持开启仅预览显示的跨榜安全区参考框及**五榜右上角防撞联动检查**（覆盖最长副标题的 `BGM 偏差榜` 与较宽右列头的 `喜爱榜`）；支持选择已保存榜单一键打包导出单个 `.zip`（含 `1200×1800` 成品 PNG，可选附带分层 PSD）；分层 `.psd` 按底到顶顺序写入 `背景`、`榜单`、`Logo`（含无损品牌块蒙版）、可选 `前景装饰` / `右上前景装饰`（含投影图层样式）和 `右下描述文案`（Photoshop `TySh` 可编辑文字图层 + 4px 外描边样式）。
