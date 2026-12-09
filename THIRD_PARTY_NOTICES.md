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

## 外部数据与素材

### 長門番堂 / YUC Wiki

季度新番表作者为長門有C，原站：[yuc.wiki](https://yuc.wiki/)。原文采用 CC BY-NC-SA（具体以季度页面声明为准）。本项目获取动画标题、视觉图及资料卡，并使用原站样式重新排版。导出目录中的出处说明记录原文链接、作者及改动。根目录的 YUC 验证图同样来自原站。

### Bangumi 番组计划

评分对照数据来自 [Bangumi API](https://bangumi.github.io/api/)，条目信息的 CC BY-SA 许可及使用要求见 [版权声明与开发者协议](https://bgm.tv/about/copyright)。

### The Movie Database (TMDB)

作品信息、海报、背景图、Logo 及剧照来自 [TMDB](https://www.themoviedb.org/)，非商业 API 使用与署名要求见 [官方 FAQ](https://developer.themoviedb.org/docs/faq)。

This product uses the TMDB API but is not endorsed or certified by TMDB.

### Anime Corner

榜单版式与趋势箭头参考 [Anime Corner](https://animecorner.me/) 的每周动画排行榜（[参考图片](https://static.animecorner.me/2026/08/1787917680-1d2c6970e9d66084f2f988c385fec03e.png)）。

动画官方视觉图、剧照、标志等第三方素材版权归各自权利人，不适用本项目代码的 AGPL 许可。

## 便携版运行库

| 组件 | 许可与来源 |
| --- | --- |
| Node.js | [MIT 及第三方许可](https://github.com/nodejs/node/blob/main/LICENSE) |
| CPython | [PSF License 及第三方许可](https://docs.python.org/3/license.html) |
| WeasyPrint | [BSD-3-Clause](https://github.com/Kozea/WeasyPrint) |
| PyMuPDF / MuPDF | [AGPL-3.0](https://artifex.com/licensing) |
| Pango、GLib 等 | [MSYS2 UCRT64 软件包](https://packages.msys2.org/)，按各组件许可 |
| 其他 Python 依赖 | 各发行包的许可文件及元数据 |

便携包附带实际版本的运行库许可和依赖清单；对应源码与便携包在同一发布页面提供。详见 [开发文档](docs/development.md)。
