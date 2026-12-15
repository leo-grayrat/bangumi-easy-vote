# 第三方版权与许可声明

本项目代码采用 [AGPL-3.0](LICENSE)。以下列出引用的第三方代码、外部数据和素材，以及运行环境与软件依赖。第三方内容保留其原有版权和许可。

## 引用的第三方代码

### Bangumi Frontend

- 原始仓库：[bangumi/frontend](https://github.com/bangumi/frontend)
- 参考版本：`b288723022873123cb8c8ccf77c2baf3c98bfb84`
- 许可证：BSD-3-Clause
- 引用范围：
  - `packages/website/src/index.css`
  - `packages/design/components/Button/index.tsx`
  - `packages/design/components/Input/index.tsx`
  - `packages/design/components/Tab/index.tsx`
  - `packages/design/components/Select/index.tsx`
  - `packages/design/components/EditorForm/Editor.tsx`
- 使用及修改方式：将原项目 CSS 和组件样式转换为普通 CSS 选择器，用于本项目的按钮、输入框、标签页、选择框和编辑器等界面元素。

原始版权及许可证如下：

```text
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
```

## 外部数据与素材

### 長門番堂（YUC Wiki）

- 作者：長門有C；原站：[長門番堂](https://yuc.wiki/)。
- 使用场景：从季度新番表读取动画标题、视觉图和资料，使用原站 HTML/CSS 重新排版生成横向资料卡。
- 内容许可：原站新番表声明采用 CC BY-NC-SA，转载须注明出处，遵循非商业及相同方式共享要求；具体许可版本和声明见对应季度原文，例如 [2026 年 7 月新番表](https://yuc.wiki/202607/)和 [2026 年 10 月新番表](https://yuc.wiki/202610/)。
- 出处记录：早期的 YUC 渲染验证图片来自原站，见[历史提交](https://github.com/leo-grayrat/bangumi-easy-vote/commit/7f27305510908f9bb4b752de60cc8b0f216a3daa)。转载资料卡时注明作者、原文链接及重新排版说明。

### Bangumi 番组计划

- 原站：[bgm.tv](https://bgm.tv/)；[官方 API 与开发者说明](https://bangumi.github.io/api/)。
- 使用场景：新番评分调查读取动画条目及评分频数，计算均分和标准差，与社内调查结果进行对照。
- 内容许可：条目信息采用 CC BY-SA，具体内容范围及使用要求见[原站版权声明与开发者协议](https://bgm.tv/about/copyright)。调查结果注明数据来源及获取时间。

### The Movie Database（TMDB）

- 原站：[TMDB](https://www.themoviedb.org/)；[官方 API 说明及署名要求](https://developer.themoviedb.org/docs/faq)。
- 使用场景：制作排行榜时搜索动画条目，选取海报、背景图、Logo 和近期剧照。由使用者提供 API 凭据，图片在运行时获取。
- API 许可：免费非商业使用须遵循官方署名要求。使用 TMDB API 时须按照官方要求展示 TMDB 标志和以下官方声明：

  > This product uses the TMDB API but is not endorsed or certified by TMDB.

### Anime Corner

- 原站：[Anime Corner](https://animecorner.me/)；[每周动画排行榜参考图片](https://static.animecorner.me/2026/08/1787917680-1d2c6970e9d66084f2f988c385fec03e.png)。
- 使用场景：参考其每周动画排行榜的布局、视觉风格及趋势指示图形，按社团评分调查需求调整版式和数据展示方式。网页海报中的趋势箭头取自该参考图。

动画官方视觉图、剧照、标志等素材版权归各自权利人，不适用本项目代码的 AGPL 许可。

## 软件依赖

以下清单依据 [`server/requirements.lock`](server/requirements.lock)、[`package-lock.json`](package-lock.json) 和 Windows [构建记录](https://github.com/leo-grayrat/bangumi-easy-vote/actions/runs/48847076553) 整理。新版安装包不附带 Node.js、uv、Python 或 Python 软件包。启动器复用或获取 uv、Python、Python 依赖及锁定的 MSYS2 原生库；随包的 `runtime/DEPENDENCY-LICENSES.md` 列出实际分发的原生软件包版本、许可及来源。上游许可原文优先。

### 运行环境

| 组件 | 版本（参考构建） | 用途 | 许可及来源 |
| --- | --- | --- | --- |
| Node.js | 24.24.0 | 前端开发、测试及可选调查榜单脚本（非工作台运行依赖） | [MIT 及随附第三方许可](https://github.com/nodejs/node/blob/main/LICENSE) |
| CPython | 3.13.17 | 本地服务、YUC 渲染与调查辅助脚本 | [PSF License 及随附第三方许可](https://docs.python.org/3/license.html) |
| uv | 0.13.13（缺失时下载的版本） | 管理隔离 Python 运行环境、解释器及依赖缓存 | [MIT 或 Apache-2.0](https://github.com/astral-sh/uv) |

### 浏览器依赖

| 组件 | 版本 | 用途 | 上游许可及来源 |
| --- | --- | --- | --- |
| decimal.js | 10.6.0 | 评分差值及箭头阈值的十进制比较 | [MIT](https://github.com/MikeMcl/decimal.js) |
| Cropper.js | 1.6.2 | 固定画幅的非破坏式图片裁切、拖动、缩放 | [MIT](https://github.com/fengyuanchen/cropperjs/tree/v1.6.2) |
| ag-psd | 34.2.6 | 海报后处理工作台生成多图层 PSD 及可编辑文字图层 | [MIT](https://github.com/Agamnentzar/ag-psd) |
| pako | 2.1.0 | 随 ag-psd 打包的压缩处理库 | [MIT 及 Zlib](https://github.com/nodeca/pako) |
| base64-js | 1.5.1 | 随 ag-psd 打包的 Base64 编解码辅助库 | [MIT](https://github.com/beatgammit/base64-js) |

原始发行文件和许可证保存在 `web/src/vendor/`，离线使用无需 CDN。许可原文：[decimal.js](web/src/vendor/decimal/LICENCE.md)、[Cropper.js](web/src/vendor/cropper/LICENSE)、[ag-psd](web/src/vendor/ag-psd/LICENSE)、[pako](web/src/vendor/ag-psd/LICENSE-pako)、[base64-js](web/src/vendor/ag-psd/LICENSE-base64-js)。

### Python 直接依赖

| 组件 | 版本（参考构建） | 用途 | 上游许可及来源 |
| --- | --- | --- | --- |
| WeasyPrint | 70.0 | HTML/CSS 排版与 PDF 输出 | [BSD-3-Clause](https://github.com/Kozea/WeasyPrint) |
| PyMuPDF | 1.28.2 | PDF 裁切和光栅化 | [AGPL-3.0（本项目采用的许可）](https://github.com/pymupdf/PyMuPDF) |
| lxml | 6.2.1 | 解析 YUC 原站 HTML | [BSD-3-Clause](https://pypi.org/project/lxml/) |
| Requests | 2.34.2 | HTTP 资源获取 | [Apache-2.0](https://pypi.org/project/requests/) |
| Tenacity | 9.2.1 | HTTP 请求重试策略 | [Apache-2.0](https://pypi.org/project/tenacity/9.2.1/) |
| DiskCache | 5.6.3 | 公共 CSS/字体磁盘缓存及淘汰 | [Apache-2.0](https://pypi.org/project/diskcache/) |
| Flask | 3.1.3 | 本地 HTTP API | [BSD-3-Clause](https://pypi.org/project/Flask/) |
| Waitress | 3.0.2 | 本地 WSGI 服务 | [ZPL-2.1](https://pypi.org/project/waitress/) |

PyMuPDF 使用 [MuPDF 1.28.2](https://mupdf.com/) 作为底层 PDF 引擎，采用 AGPL-3.0 许可的发行方式（参见[版本记录](https://pymupdf.readthedocs.io/en/latest/changes.html)）。MuPDF 并非单独安装的 Python 直接依赖。

### Python 间接依赖

| 组件 | 锁定版本 | 用途 | 上游许可及来源 |
| --- | --- | --- | --- |
| Pillow | 13.0.0 | WeasyPrint 图像处理及资料卡验收 | [MIT-CMU](https://pypi.org/project/Pillow/13.0.0/) |
| pydyf | 0.13.0 | PDF 文件生成 | [BSD-3-Clause](https://pypi.org/project/pydyf/0.13.0/) |
| tinyhtml5 | 2.1.0 | HTML 解析 | [MIT](https://pypi.org/project/tinyhtml5/2.1.0/) |
| tinycss2 | 1.5.1 | CSS 解析 | [BSD-3-Clause](https://pypi.org/project/tinycss2/1.5.1/) |
| cssselect2 | 0.10.1 | CSS 选择器匹配 | [BSD-3-Clause](https://pypi.org/project/cssselect2/0.10.1/) |
| webencodings | 0.6.1 | 网页编码处理 | [BSD-3-Clause](https://pypi.org/project/webencodings/0.6.1/) |
| fonttools | 4.69.1 | 字体解析及子集化 | [MIT](https://pypi.org/project/fonttools/4.69.1/) |
| brotli | 1.2.1 | 压缩及字体处理 | [MIT](https://pypi.org/project/Brotli/1.2.1/) |
| zopfli | 0.4.3 | 压缩及字体处理 | [Apache-2.0](https://pypi.org/project/zopfli/0.4.3/) |
| Pyphen | 0.19.0 | 断词及字典 | [GPL-2.0-or-later OR LGPL-2.1-or-later OR MPL-1.1](https://pypi.org/project/Pyphen/0.19.0/) |
| cffi | 2.1.1 | 调用原生运行库 | [MIT-0](https://pypi.org/project/cffi/2.1.1/) |
| pycparser | 3.12 | C 语言声明解析 | [BSD-3-Clause](https://pypi.org/project/pycparser/3.12/) |
| urllib3 | 2.8.0 | HTTP 连接管理 | [MIT](https://pypi.org/project/urllib3/2.8.0/) |
| certifi | 2026.11.20 | CA 证书集合 | [MPL-2.0](https://pypi.org/project/certifi/2026.11.20/) |
| charset-normalizer | 3.5.3 | 文本编码识别 | [MIT](https://pypi.org/project/charset-normalizer/3.5.3/) |
| idna | 3.21 | 国际化域名处理 | [BSD-3-Clause](https://pypi.org/project/idna/3.21/) |
| Werkzeug | 3.1.9 | HTTP 请求及响应工具 | [BSD-3-Clause](https://pypi.org/project/Werkzeug/3.1.9/) |
| Jinja2 | 3.1.6 | Flask 模板依赖 | [BSD-3-Clause](https://pypi.org/project/Jinja2/3.1.6/) |
| MarkupSafe | 3.0.4 | HTML 转义 | [BSD-3-Clause](https://pypi.org/project/MarkupSafe/3.0.4/) |
| click | 8.5.1 | Flask 命令行工具 | [BSD-3-Clause](https://pypi.org/project/click/8.5.1/) |
| blinker | 1.9.0 | Flask 信号 | [MIT](https://pypi.org/project/blinker/1.9.0/) |
| itsdangerous | 2.2.0 | Flask 签名工具 | [BSD-3-Clause](https://pypi.org/project/itsdangerous/2.2.0/) |
| colorama | 0.4.6 | Windows 控制台兼容 | [BSD-3-Clause](https://pypi.org/project/colorama/0.4.6/) |

表中列出各软件包自身的许可。Pyphen 附带的断词字典、Pillow 等发行包中的原生扩展及其他随附组件可能有各自的许可，详见上游对应版本及安装后的原始许可文件。

### MSYS2 UCRT64 原生运行库

WeasyPrint 使用 Pango 等库完成字体选择、文字排版及图形处理。便携包从 [MSYS2 UCRT64](https://www.msys2.org/) 收集 DLL、字体配置及许可目录。实际随包组件由构建脚本根据 DLL 的依赖链和字体配置文件确定并锁定于 `server/native-runtime.lock.json`，源码启动与正式打包均使用此清单，具体软件包名称、版本、许可证及来源见安装包内的 `runtime/DEPENDENCY-LICENSES.md`，原始许可证见 `runtime/pango/share/licenses/`。对应源码及构建材料按实际分发版本提供；上游信息见 [MSYS2 软件包索引](https://packages.msys2.org/) 和 [构建配方](https://github.com/msys2/MINGW-packages)。

### 开发、测试及可选调查依赖

以下软件包由开发环境或调查脚本按需安装，不随 Windows 安装包分发。

| 组件 | 版本 | 用途 | 上游许可及来源 |
| --- | --- | --- | --- |
| playwright-core | 1.56.1 | 浏览器裁切及页面交互验收 | [Apache-2.0](https://www.npmjs.com/package/playwright-core/v/1.56.1) |
| pefile | 2024.8.26 | 构建时分析 Windows DLL 依赖关系 | [MIT](https://pypi.org/project/pefile/2024.8.26/) |
| openpyxl | 未锁定 | 调查 Skill 的可选 Excel 文件检查 | [MIT](https://pypi.org/project/openpyxl/) |
| et_xmlfile | 随 openpyxl 安装 | Excel XML 处理 | [MIT](https://pypi.org/project/et-xmlfile/) |

## 许可证与对应源码

| 文件或目录 | 内容 |
| --- | --- |
| `LICENSE` | 项目 AGPLv3 许可证全文 |
| `THIRD_PARTY_NOTICES.md` | 本声明 |
| `web/src/vendor/` 下各库的 LICENSE / LICENCE 文件 | 随浏览器应用分发的第三方代码原始许可证 |
| `runtime/tools/` | 安装脚本下载 uv 时保留的随附许可文件（如需下载） |
| `runtime/managed-python/` | uv 管理的 CPython 发行包及许可（如需下载） |
| `runtime/uv-cache/` 内的 `*.dist-info/` | uv 缓存的 Python 发行包许可文件和元数据 |
| `runtime/pango/share/licenses/` | MSYS2 软件包随附许可文件 |
| `runtime/DEPENDENCY-LICENSES.md` | 构建时生成的随包原生库版本、许可及来源索引 |
| `runtime/SOURCES.json` | 对应源码文件、来源 URL 和 SHA256 |
| `Bangumi-Easy-Vote-corresponding-source.zip` | 同一发布页面提供的项目源码及随包原生库对应源码、构建材料 |

发布与构建方式见 [开发文档](docs/development.md)。
