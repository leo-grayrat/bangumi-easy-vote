# 排行榜长图

六种榜单的数据样例位于 [`public/samples/`](../public/samples/)，参考图实测记录位于 [`poster-reference/`](poster-reference/)。海报统一通过 EasyVote 工作台的“排行榜海报”页面（`poster.html`）编辑与导出。

当前包含：

- [`layout-calibrated.json`](poster-reference/layout-calibrated.json)：机器可读的实测版式参数；
- [`reference-calibration.md`](poster-reference/reference-calibration.md)：参考图测量记录；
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

排行榜海报的本地数据分成三类：

- `.local/poster-assets/<作用域>/`：本地导入或 TMDB 选中的原始图片。内部文件名可以使用 UUID，不需要手工查找。
- `.local/poster-visuals/<作用域>.json`：跨榜单共享的视觉方案索引，记录作品、图片引用、裁切、缩放、亮度和显示名称。
- `.local/poster-projects/<作用域>--<榜单>.json`：六种榜单各自独立的完整编辑状态。

各榜单独立保存榜单数据、样式和所选视觉方案。切换榜单不会自动替换选图；同一作品也可以从“已有视觉方案”中复用之前调好的成图。如果多个榜单引用同一份视觉方案，在其中一个榜单修改裁切、缩放或亮度，其他引用该方案的榜单重新加载时也会使用更新后的参数。

旧版已经保存了图片引用和裁切参数的项目，在读取时会兼容为视觉方案。

海报项目 JSON 会保存榜单数据、阈值、样式、视觉方案引用、裁切参数、已确认的 TMDB 条目 ID，以及本地图片缓存引用；**不内嵌图片、字体或 TMDB 凭据**。重新导入 JSON 时，会优先使用当前共享视觉方案中的图片和裁切参数；如果共享方案后来被修改，旧 JSON 不一定能恢复当时的裁切和亮度。备份或迁移项目时，请同时保留对应的 `.local/poster-assets/`、`.local/poster-visuals/` 和项目 JSON；只复制 JSON 不会迁移图片，也不能完整保留旧视觉方案。

迁移问卷关联的海报时，还需记录原问卷项目 ID：原图目录为 `.local/poster-assets/project-<ID>/`，视觉方案索引为 `.local/poster-visuals/project-<ID>.json`。迁移后通过 `poster.html?project=<ID>` 打开编辑器，以读取原作用域下的视觉方案。独立海报工作区则保留 `standalone` 作用域对应的文件。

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

## 透明输出

工作台导出的 Canvas PNG 保持透明底层。页头、名次块、视觉图、数据区等榜单组件仍然是不透明的，可以把导出的 PNG 叠到其他背景上继续排版。
