# 从源码运行与发布

## Windows 开发环境

源码开发需要 Python 3.13、uv 和 [MSYS2](https://www.msys2.org/) 的 UCRT64 Pango（Node.js 只用于前端开发测试）。在 MSYS2 UCRT64 终端安装：

```bash
pacman -S --needed mingw-w64-ucrt-x86_64-pango
```

在 CMD 中设置 DLL 路径并启动：

```bat
set "WEASYPRINT_DLL_DIRECTORIES=C:\msys64\ucrt64\bin"
uv run --no-project --python 3.13 --with-requirements server/yuc-renderer-requirements.lock python server/server.py
```

默认地址为 <http://127.0.0.1:4173/>，修改端口可设置 BANGUMI_VOTE_PORT。无需安装 Node.js 即可运行正式服务。

## 目录与功能边界

`public/` 为网页、样式与内置样例；`src/` 为浏览器端代码与固定版本的浏览器依赖；`server/` 为本地 HTTP 服务、素材存储、网络获取及 YUC 渲染；`scripts/` 为开发和发布工具；`skills/` 为调查辅助程序；`tests/` 为验收；`docs/` 为说明与实测记录。浏览器工作台访问路径、项目作用域和本地数据目录不因源码目录整理而改变。

题目文本生成以[平台实测记录](form-import-findings.md)为准，题目级图片与文本导入是两个阶段。需要为每部动画单独配图时不使用矩阵题；未经真实平台编辑器验证，不新增自动上传入口或无人消费的任务清单。海报仅消费整理后的榜单数据，原始问卷不进入仓库；海报的六种模式、视觉方案与现有版式见[海报文档](poster.md)。

## YUC 资料卡渲染

资料卡由 WeasyPrint 使用实时获取的 YUC HTML、CSS 和所选视觉图排版生成，仅调整图文并排布局及确实为空的播放平台行，无需安装 Chrome 或 Chromium。

渲染错误会明确报告。

首组最多 6 张，后续每组最多 24 张；每张图片生成后即返回，后续组失败不会撤销已经导出的图片。

资源缓存在本次导入的临时目录中，单个下载资源上限 16 MiB，整个下载缓存上限 256 MiB，结束后自动清理。

公共 CSS 和字体通过 DiskCache 跨次复用，目标容量 64 MiB，有效期最长 24 小时；仅缓存成功下载的匿名 HTTPS 静态资源，尊重禁止缓存的响应。旧缓存文件不再读取，无需手动迁移。

已知 YUC 模板中的图标与图片浏览器样式在无相关标记时跳过，出现未知样式表或结构则保留全部样式；必要样式下载失败会报告错误。样式与视觉图仍分批预取，字体及 @import 由 WeasyPrint 解析加载，统一通过资源缓存复用。

同一 PDF 页的绘制记录供所有裁切复用。

设置 `BANGUMI_VOTE_YUC_PROFILE=1` 可在终端查看每次请求及各阶段耗时。

## 测试与调试

运行以下检查（Python 环境需安装上文锁定依赖）：

```bat
npm test
python tests/yuc-renderer-unit.py
python tests/python-server-unit.py
python tests/yuc-renderer-integration.py
node tests/yuc-live-validation.mjs 202607 sample
```

联网验证会写入 exports/ 和 validation-results/。设置 BANGUMI_VOTE_YUC_PROFILE=1 可查看 YUC 请求与阶段耗时。实现细节见 server/yuc_renderer.py 和 server/http_client.py。

## Windows 安装包

Release 包包含应用和原生排版库。双击 Start.bat，首次确认后复用本机 uv，缺失时下载官方固定版本并校验 SHA256。uv 使用项目内 runtime/uv-cache 和 runtime/managed-python 管理隔离环境、选择 Python 3.13 x64、安装锁定依赖，直接运行 Python 服务。无需 Node.js，不修改全局 PATH 或 Python 环境，也不覆盖已有 .venv。后续启动复用 uv 缓存；Start.bat --repair 刷新依赖并检查排版环境。

Windows Actions 使用 MSYS2 UCRT64 Pango 和 pefile 构建安装包，提供原生库对应源码和 SHA256。package.json 版本号更新并合入 master、构建与验证通过后自动发布，已发布版本不重复发布。旧版本已下载的 Node 和 .venv 可以保留，新启动器不再使用它们。更新时保留 .local、exports 和 runtime 中的运行环境。

## 批量重构验收

子 PR 可以先合入临时集成分支，快速检查覆盖单元测试与 Python 语法。完整 Windows 打包和 YUC 实际季度导入仅在 master、手动运行或推送 `validate/**` 验收分支时执行。验收分支应指向待验收的集成提交；该分支不会发布 Release。最终通过后再合入 master。CodeRabbit 按需手动触发，不修改仓库自动审查设置。


### 浏览器依赖

固定版本的 idb、decimal.js 和 Cropper.js 发行文件及许可证位于 `src/vendor/`，源码启动和便携包无需 npm 或 CDN。开发者更新依赖时执行 `npm install`、`npm run vendor`，提交锁文件与生成的发行文件；运行测试前执行 `npm ci`。
