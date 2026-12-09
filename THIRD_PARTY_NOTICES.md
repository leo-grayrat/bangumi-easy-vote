# Third-Party Notices

## Bangumi Frontend

- Repository: https://github.com/bangumi/frontend
- Commit: `b288723022873123cb8c8ccf77c2baf3c98bfb84`
- License: BSD-3-Clause
- Source paths:
  - `packages/website/src/index.css`
  - `packages/design/components/Button/index.tsx`
  - `packages/design/components/Input/index.tsx`
  - `packages/design/components/Tab/index.tsx`
  - `packages/design/components/Select/index.tsx`
  - `packages/design/components/EditorForm/Editor.tsx`
- Modification: CSS and component style objects mechanically translated to vanilla CSS selectors used by this project.

BSD 3-Clause License

Copyright (c) 2021-2023 bgm.tv <https://github.com/bangumi>

All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

- Redistributions of source code must retain the above copyright notice, this
  list of conditions and the following disclaimer.

- Redistributions in binary form must reproduce the above copyright notice,
  this list of conditions and the following disclaimer in the documentation
  and/or other materials provided with the distribution.

- Neither the name of the copyright holder nor the names of its
  contributors may be used to endorse or promote products derived from
  this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.


## 外部数据与图片来源

### 長門番堂 / YUC Wiki

- 作者：長門有C（[長門番堂](https://yuc.wiki/)）。
- [2026 年 7 月新番表](https://yuc.wiki/202607/)及[10 月新番表](https://yuc.wiki/202610/)等原文注明 CC BY-NC-SA（未在版权声明中指明版本），转载须注明出处；以实际季度页面的声明及例外为准。
- 本工具实时读取原站内容、下载所选视觉图，并调整图文布局、裁切输出资料卡。发布时应随资料卡保留作者、原文链接、许可和改动说明，遵守非商业及相同方式共享要求。
- 原站收录的动画视觉图、标志和其他第三方素材可能另有权利人；原站文章许可不等于这些素材的独立授权。
- YUC 原始截图样例仅用于记录开发验证，不随便携版分发。

### Bangumi 番组计划

- 数据来自 [Bangumi 官方 API](https://bangumi.github.io/api/)；参见 [版权声明与开发者协议](https://bgm.tv/about/copyright)。
- 条目信息适用原站所述 CC BY-SA，第三方原有版权内容除外。调查工具使用评分频数计算均分和标准差，发布结果应标明数据来源、条目链接或对应数据说明、获取时间及计算口径。
- 原始响应仅供本地核验；不随应用或 Release 分发。用户原创评论等不因可访问而获得转载许可。

### The Movie Database (TMDB)

- [TMDB](https://www.themoviedb.org/) 提供选图功能的作品信息及图片。开发者 API 的免费非商业使用要求署名，商业使用需另行取得许可。
- This product uses the TMDB API but is not endorsed or certified by TMDB.
- [官方 API FAQ](https://developer.themoviedb.org/docs/faq)。图片版权归相应权利人；API 使用资格不意味着获得独立公开再分发图片的许可。
- 本工具由使用者提供 API 凭据，运行时获取所选素材；不随 Release 附带 TMDB 图片或凭据。

### Anime Corner

- 海报版式参考 [Anime Corner](https://animecorner.me/)，原参考图：[链接](https://static.animecorner.me/2026/08/1787917680-1d2c6970e9d66084f2f988c385fec03e.png)。
- 趋势箭头（上升、下降、持平）取自上述参考图，原素材以小尺寸透明 PNG 嵌入网页与 Pillow 渲染器。此处注明素材出处，不代表已取得额外授权。

## 便携版运行库

- Node.js：[许可](https://github.com/nodejs/node/blob/main/LICENSE)，CPython：[许可](https://docs.python.org/3/license.html)，WeasyPrint：[许可](https://github.com/Kozea/WeasyPrint/blob/main/LICENSE)。
- PyMuPDF / MuPDF：[Artifex AGPLv3 或商业许可](https://artifex.com/licensing)。公开分发前需确定许可路径及对应源码提供方式。
- Pango、GLib 等 MSYS2 UCRT64 运行库包含 LGPL 及其他许可组件，具体版本、许可文本和来源以构建清单为准。仅附许可文本不一定满足全部再分发义务。
- 本项目的许可与外部素材许可分别处理。详细发布检查见 [开发文档](docs/development.md)。

现有源码树中仍有早期 YUC 验证图片（根目录 `yuc-*-native.png`、`yuc-*-proof.png`、`yuc-key-visual-proof.jpg`）；未逐张核实其中第三方视觉图的公开再分发授权。正式发布前应复核或移除这些历史验证素材；当前便携包白名单不包含它们。
