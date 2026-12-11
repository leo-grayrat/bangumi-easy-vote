# EasyVote 开发历史与设计取舍

EasyVote 最初是为动漫社季度新番调查开发的[问卷辅助工具](https://github.com/leo-grayrat/bangumi-easy-vote/commit/dce1132cd31c8b69df37a82d0c0ce8bb26b4170c)。随着几次实际调查的开展，项目逐渐从单纯的题目文本生成器发展为包含问卷编辑、动画素材准备和排行榜海报制作的本地工作台。许多现有功能并非在项目建立之初就已规划，而是在使用过程中逐步形成的。

## 为什么放弃固定问卷范式，选择自由题目模板

最早的 EasyVote [内置了三种问卷范式](https://github.com/leo-grayrat/bangumi-easy-vote/blob/60794e437072f61798ecdc260362d5231d563907/docs/superpowers/plans/2026-08-23-anime-vote-generator.md)：季度最期待动画、逐部动画评分和追番状态调查。用户选择其中一种，程序便根据动画列表生成相应的问卷导入文本。

但不同季度、不同类型的调查往往需要不同的题目措辞、评分尺度和选项。例如，追番状态调查可能采用单选题，也可能采用下拉题；评分调查既可以使用五分制，也可以使用十分制。如果将这些差异都做成预设范式，每次调整问卷都可能需要修改程序。

后来，三种固定范式被统一为[可自由编辑的题目模板](https://github.com/leo-grayrat/bangumi-easy-vote/commit/7979474ae39b50d5017900e4e580e32cdd4f58d4)。用户可以自行设置题干、题型、选项和量表，并通过 `{title}`、`{index}` 等占位符引用动画名称和序号。模板支持[将每部动画展开为一道题，也支持将全部动画作为同一道题的选项](https://github.com/leo-grayrat/bangumi-easy-vote/commit/5e4f2d07defb074971e9801b9877c78c1ea8c6b1)。

原有的三种调查范式由此成为自由模板的不同用法，而不再是相互独立的功能。

## 为什么放弃矩阵评分题，选择逐部动画独立出题

在早期设计中，问卷星的评分调查[使用矩阵题](https://github.com/leo-grayrat/bangumi-easy-vote/commit/d2b69932b06a4a015bab6335daa867625752d02b)，将所有动画排列在同一个评分矩阵中。这种形式能够显著缩短问卷，也是批量收集评分时较为常见的做法。

然而，动漫调查有一个特殊需求：每部动画都需要配有视觉图或作品资料，帮助填写者辨认作品，尤其是尚未熟悉的新番。

[问卷星的矩阵题只能在整个题目层级添加图片](https://github.com/leo-grayrat/bangumi-easy-vote/blob/60794e437072f61798ecdc260362d5231d563907/docs/superpowers/specs/2026-08-23-anime-vote-generator-design.md#21-以自由模板替代固定范式)，无法为每一行分别设置对应的动画图片。因此，尽管独立出题会增加问卷长度，却能完整保留每部动画的介绍和配图。

这也是 EasyVote [批量题目生成能力](https://github.com/leo-grayrat/bangumi-easy-vote/commit/5e4f2d07defb074971e9801b9877c78c1ea8c6b1)的主要用途。几十部动画对应几十道结构相同的题目，手工创建十分繁琐，而通过模板可以一次完成。

## 为什么放弃单一文本生成页面，选择独立的题目与图片工作区

问卷星和腾讯问卷的[文本导入功能](../form-import-findings.md)能够识别题干、题型及选项，却不能同时导入图片。实际制作问卷时，需要先导入题目，再进入平台编辑器为各部动画添加图片。

早期工具将图片作为生成文本时附带的本地资源，甚至曾通过[图片文件名推断动画标题](https://github.com/leo-grayrat/bangumi-easy-vote/commit/9a5c15118f575a2fe7340591dca3f18b81ee913c)。随着图片来源和用途的增加，这种组织方式逐渐难以适应实际需求。

同一部动画可能同时拥有官方视觉图和横向资料卡，组织者需要在两者之间选择，也可能在后续编辑中更换图片。因此，图片开始作为[动画条目自身的资源](https://github.com/leo-grayrat/bangumi-easy-vote/commit/c086cf4bf43200bba9fabacdde730d3a339a4fa3)进行管理，并形成了[独立的图片工作区](https://github.com/leo-grayrat/bangumi-easy-vote/commit/b7668c525dc57b3285e2ca76ff33c6d5b069e56d)。

题目页负责问卷结构和文本生成，图片页负责[素材获取](https://github.com/leo-grayrat/bangumi-easy-vote/commit/408d4fa50c82f98824d36627e665418f85bd86c6)、预览和选择，两个页面共享同一份动画列表。

项目也曾考虑[直接在问卷平台中自动补图](https://github.com/leo-grayrat/bangumi-easy-vote/blob/60794e437072f61798ecdc260362d5231d563907/docs/superpowers/specs/2026-08-23-anime-vote-generator-design.md#42-后续阶段在平台编辑器补图)。但这需要针对不同平台的真实编辑器分别开发浏览器辅助程序，与本地的题目和图片准备属于不同的技术问题。现阶段的 EasyVote 仍以完成问卷制作所需的本地准备工作为主。

## 为什么放弃自定义界面主题，选择 Bangumi 官方控件样式

项目第一版使用 [Hallmark](https://github.com/leo-grayrat/bangumi-easy-vote/blob/dce1132cd31c8b69df37a82d0c0ce8bb26b4170c/.hallmark/log.json) 设计了一套独立的界面主题，包含[自定义配色、字体、设计变量和卡片样式](https://github.com/leo-grayrat/bangumi-easy-vote/blob/dce1132cd31c8b69df37a82d0c0ce8bb26b4170c/tokens.css)。

后来，[界面设计转向了 Bangumi 官方前端](https://github.com/leo-grayrat/bangumi-easy-vote/commit/78ca1edbcc41930cf2d499bfccf396da8f239888)。按钮、输入框、页签、选择框和文本编辑框等基础控件，均从 [Bangumi 前端的固定版本](https://github.com/bangumi/frontend/tree/b288723022873123cb8c8ccf77c2baf3c98bfb84)中提取样式，并转换为本项目使用的[普通 CSS](../bangumi-components.css)。

这一选择既与项目的动漫调查用途相契合，也为界面提供了一套成熟、统一的视觉基础。相较于重新设计整套主题，直接复用现有控件能够让开发工作更多地集中在动画列表、批量编辑和工作区布局上。

EasyVote 并未完整移植 Bangumi 的页面结构。工作台具有自己的信息组织方式，其多栏编辑布局与响应式设计仍根据实际操作需求[独立实现](https://github.com/leo-grayrat/bangumi-easy-vote/blob/60794e437072f61798ecdc260362d5231d563907/docs/superpowers/specs/2026-08-23-anime-vote-generator-design.md#5-视觉来源直接复用-bangumi-官方前端-css)。

## 为什么放弃从零设计榜单海报，选择 Anime Corner 的版式作为参考

排行榜海报工具起源于季度新番调查结果的展示需求。[Anime Corner](https://animecorner.me/) 的榜单长图为这一工作提供了现成的视觉参考：固定画布、醒目的排名色块、横向作品视觉图，以及集中排列的右侧数据区域。

早期开发通过[测量参考图的尺寸、行间距和各区域比例](https://github.com/leo-grayrat/bangumi-easy-vote/blob/60794e437072f61798ecdc260362d5231d563907/tools/ranking-poster/reference-calibration.md)，采样颜色，并[提取趋势箭头素材](https://github.com/leo-grayrat/bangumi-easy-vote/commit/4688c8e17647dc5de78abb0ed599798ae8fe8e0e)，建立了海报的基本视觉结构。

不过，社内调查与 Anime Corner 原有榜单的统计方式并不相同。除了展示动画排名，还需要体现社内评分与 Bangumi 评分之间的关系。因此，[右侧数据区经过重新设计](https://github.com/leo-grayrat/bangumi-easy-vote/commit/31f2c2eb64c34f5cc68fcf90f0a4d7349c418f9c)，将社内平均分和评分差值作为主要信息，评分人数与 Bangumi 原始评分则放在辅助栏中。

海报也采用了[透明背景输出](https://github.com/leo-grayrat/bangumi-easy-vote/commit/f6c44cb7ee0f85327bfcd6e6248e43f8961e8b4c)，以便在后续发布时与其他背景、装饰及文字组合。

最终形成的版式既保留了 Anime Corner 榜单的视觉特征，也适应了社内调查自身的统计内容和展示需求。

## 为什么放弃 Pillow 作为主要制作方式，选择交互式网页编辑器

海报工具最初使用 [Python 和 Pillow](https://github.com/leo-grayrat/bangumi-easy-vote/commit/e294b43545319b6fa9a7c5b5e941e14d99325e84) 开发。通过读取榜单数据、图片和样式配置，程序可以直接生成完整的排行榜长图。这一阶段主要用于验证参考图的版式，以及确定排名区域、图片裁切、字体和数据栏的绘制方式。

但实际制作海报时，选图和排版往往需要经过多次调整。同一张视觉图采用不同的裁切位置，可能会产生完全不同的效果；较长的动画标题也需要结合画面内容调整字号和换行。

仅通过[修改配置文件、重新运行程序和查看输出图片](https://github.com/leo-grayrat/bangumi-easy-vote/commit/7cc63469ecb2528a44fadbdd0bab055c8cfe4e5c)完成这些工作，操作成本较高。

因此，海报制作后来转向基于浏览器 Canvas 的[交互式编辑器](https://github.com/leo-grayrat/bangumi-easy-vote/commit/1a1bd116a28672b3252ff0db0d3926bb4b49cc47)。用户可以直接选择图片、拖动裁切区域、调整字体和字号，并实时观察完整海报的变化。

网页编辑器[沿用了 Pillow 原型已经确定的视觉设计](https://github.com/leo-grayrat/bangumi-easy-vote/commit/9e1f2bf75d67111e6348947328b5ed45fc2631be)，包括固定画布尺寸、榜单行结构和[趋势箭头素材](https://github.com/leo-grayrat/bangumi-easy-vote/commit/b2548ac6eebc2aa5941069ed8b8f5ae45d0fff0e)。Pillow 实现则一度作为[参考渲染器保留](https://github.com/leo-grayrat/bangumi-easy-vote/commit/068e5445fbffe8e7700778569da72431a2014875)，但此后的实际海报制作已经转移至网页工作台。随着两套实现的维护逐渐产生重复工作，旧海报渲染器最终在 1.1 版本中[被移除](https://github.com/leo-grayrat/bangumi-easy-vote/pull/32)。

## 为什么放弃通用绘图工具的设计方向，选择专用排行榜编辑器

排行榜海报通常需要在同一次调查中连续制作多张。虽然各张海报展示的指标不同，但它们应当具有相对统一的视觉风格。

因此，EasyVote 的[海报编辑能力](https://github.com/leo-grayrat/bangumi-easy-vote/blob/60794e437072f61798ecdc260362d5231d563907/docs/superpowers/specs/2026-09-03-ranking-poster-editor-design.md)主要围绕制作榜单时经常变化的内容展开：动画标题、视觉图、裁切位置、亮度、字体、字号，以及各类统计指标。

画布尺寸、榜单行结构和主要数据区域则保持相对固定。用户无需每次重新排列十行榜单，也不必手工对齐各项数据。

一些在普通图像编辑器中并不起眼的细节，在榜单制作中反而十分重要。例如，[动画标题的人工换行](https://github.com/leo-grayrat/bangumi-easy-vote/commit/de8a5f397631b84d6587d230a442f313f6aacc86)、[不同文字角色的独立字体设置](https://github.com/leo-grayrat/bangumi-easy-vote/commit/895bc6956b891d4b7f101ac329ffb1fbbfea955f)，以及数字负号的纵向位置调整，都曾成为海报编辑器的专门功能。

这种设计使工具能够保留一定的排版自由度，同时减少重复的基础布局工作。

## 为什么放弃共用一份海报编辑状态，选择各榜单独立保存

最初，红榜和黑榜主要表现为同一套海报数据的不同排序方式。但随着[喜爱榜](https://github.com/leo-grayrat/bangumi-easy-vote/commit/6b5ed986d9114c0d755692d67e51f519715639f6)、[争议榜](https://github.com/leo-grayrat/bangumi-easy-vote/commit/38c767177f0ab85e0dda1bf00c60803479ba5448)等模式的加入，榜单之间的区别已经不再局限于排序和统计指标。

不同榜单可能拥有不同的标题、作品名单、视觉图和排版调整。即使是同一部动画，在评分红榜和争议榜中也可能需要采用不同的构图。

如果切换模式只是改变当前项目的排序方式，用户此前为其他榜单完成的编辑工作就难以保留。

因此，各榜单后来拥有了[独立的项目状态](https://github.com/leo-grayrat/bangumi-easy-vote/commit/cd3244d165c41551014c3438a0cbfc2ccc1dcb74)。切换榜单时，编辑器保存当前海报，并[恢复目标榜单此前的编辑内容](https://github.com/leo-grayrat/bangumi-easy-vote/commit/0c33a8efd3b12ddf9469a37424016f4b1d04e5ce)。这样，用户可以在多张海报之间反复切换和调整，而不必等到一张海报完全制作完毕后再开始下一张。

## 为什么放弃逐榜单重复选图，选择共享视觉方案

同一部动画经常同时出现在多个榜单中。例如，一部作品可能既拥有较高的平均分，又在喜爱度调查中排名靠前。

在海报制作过程中，寻找合适的视觉图通常比录入评分数据更加耗时。选好图片后，还需要将其裁切为狭长的横向画面，并调整亮度，使动画标题能够清晰显示。如果这些工作在每张榜单中独立完成，就会产生大量重复劳动。

为此，项目引入了[视觉方案库](https://github.com/leo-grayrat/bangumi-easy-vote/commit/9a259190dac1e6c3eb1f287323f719f3783bd3e3)。一次完整的选图结果，包括原始图片、裁切参数、亮度以及作品身份和可读名称，被组织为一份[可以跨榜单复用的视觉方案](https://github.com/leo-grayrat/bangumi-easy-vote/commit/016ca9b7428a7d8337608c985696fcc9d03d6ee2)。

同一部动画可以拥有多份方案，各榜单分别选择需要的构图。当多个榜单使用同一份方案时，对该方案的后续调整也会反映在这些榜单中。

当时为了兼容原有海报项目格式，并让渲染器继续读取原有的条目数据，项目[同时保存了视觉方案引用和条目中的图片、裁切快照](https://github.com/leo-grayrat/bangumi-easy-vote/blob/60794e437072f61798ecdc260362d5231d563907/docs/superpowers/specs/2026-09-06-poster-visual-library-design.md#storage-model)。这也形成了后来[视觉方案库与海报条目之间的状态同步机制](https://github.com/leo-grayrat/bangumi-easy-vote/commit/7c75b3a884a388298bc5beed04be5fbff5671b38)。

## 为什么放弃固定箭头阈值，选择随海报项目保存的可调阈值

趋势箭头最初用于展示社内评分与 Bangumi 评分之间的差异。早期设计为红榜和黑榜[分别设置了固定阈值](https://github.com/leo-grayrat/bangumi-easy-vote/blob/60794e437072f61798ecdc260362d5231d563907/tools/ranking-poster/reference-calibration.md#红榜--黑榜的数据规则)，以考虑两类榜单本身在评分分布上的区别。

但随着不同季度调查的开展，以及喜爱排名、标准差、中期评分变化等新指标的引入，固定阈值逐渐难以适应不同的数据分布。

例如，中期到完结的评分变化通常适合围绕零值判断上涨和下降；社内评分与 Bangumi 评分的差值则需要结合当期调查整体的评分倾向进行分析。即使是同一种指标，不同季度适合采用的阈值也未必相同。

因此，在[六种榜单模式的扩展](https://github.com/leo-grayrat/bangumi-easy-vote/commit/d3bea9c8ad92dc472d5ad9affce386f42f03fa14)过程中，箭头阈值被改为随海报项目保存的[可编辑参数](https://github.com/leo-grayrat/bangumi-easy-vote/commit/095d2d24bc6c036e1386d14c5efe40bd6f0c5d78)。程序仍提供[新建项目的初始阈值](../tools/ranking-poster/README.md#箭头阈值)，组织者则可以根据当期统计结果进行调整。

原本属于绘制程序的固定判断规则，由此成为调查结果展示的一部分。

## 为什么放弃单纯的评分排名，选择多维度榜单与双分区展示

平均分可以反映一部动画的整体评价，却不能完整呈现填写者之间的意见差异、作品的喜爱程度，以及评价随时间发生的变化。

因此，项目从最初的评分红榜和黑榜，逐步扩展到[喜爱度](https://github.com/leo-grayrat/bangumi-easy-vote/commit/ce355597a631bbce70c91ebb6e9a80d58db8e519)、[争议与一致度](https://github.com/leo-grayrat/bangumi-easy-vote/commit/742a37b51095fa75f75b4300e8295101f2326424)、中期到完结的评分变化，以及社内评分与 Bangumi 评分的偏差。

这些指标并不都适合采用单向排名。例如，标准差较高的作品体现出较大的意见分歧，标准差较低的作品则体现出较高的一致性，两者都具有展示价值。评分变化与评分偏差也具有类似的双向含义。

于是，争议／一致榜、中期变化榜和 BGM 偏差榜采用了[上下两个分区、各展示五部动画的形式](https://github.com/leo-grayrat/bangumi-easy-vote/blob/60794e437072f61798ecdc260362d5231d563907/docs/superpowers/specs/2026-10-05-six-poster-modes-design.md)，在保留原有十行海报版式的同时呈现指标的两个极端。

至此，EasyVote 形成了现有的[六种排行榜海报模式](../tools/ranking-poster/README.md#六种榜单模式)。

## 为什么放弃在海报编辑器内完成调查分析，选择统计与制作相分离

排行榜海报编辑器[从建立之初便以整理完成的榜单数据作为输入](https://github.com/leo-grayrat/bangumi-easy-vote/blob/60794e437072f61798ecdc260362d5231d563907/docs/superpowers/specs/2026-09-03-ranking-poster-editor-design.md#目标)。

实际调查分析不仅涉及均分和标准差计算，还需要处理无效评分、补充问卷、评分人数门槛、历史作品匹配、外部评分来源以及榜单候选方案等问题。这些处理方式往往需要结合当期调查情况决定，很难完全固化为一套网页表单。

随着调查流程逐渐成熟，相关统计程序和经验后来[被整理](https://github.com/leo-grayrat/bangumi-easy-vote/commit/faad5a984c57ef9f35d2037fe6501311c5b9663f)为[独立的调查 Skill](../skills/anime-survey/)，用于辅助原始问卷处理、数据核查、统计分析、阈值试算和榜单数据生成。

海报工作台则继续负责视觉图、排版、项目保存和最终成图。两者通过整理后的榜单 JSON 衔接，并[共享榜单排序和箭头判断等模型逻辑](../skills/anime-survey/scripts/rankings.mjs)。

这样，调查中的统计方法可以根据实际数据不断调整，海报制作也能够保持相对稳定的工作方式。
