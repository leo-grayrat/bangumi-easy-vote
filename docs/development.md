# 从源码运行与发布

## Windows 开发环境

安装 Node.js 20+（建议使用 24 LTS）。在仓库目录运行：

```powershell
npm run dev
```

如需 YUC 导入，再安装 Python 3.10+ 和 [MSYS2](https://www.msys2.org/)，在 MSYS2 UCRT64 终端运行：

```bash
pacman -S --needed mingw-w64-ucrt-x86_64-pango
```

首次安装 Python 依赖（如果 Python 不在 PATH 中，将第一行右侧替换为解释器完整路径）：

```powershell
$env:BANGUMI_VOTE_PYTHON = (Get-Command python).Source
& $env:BANGUMI_VOTE_PYTHON -m pip install -r scripts/yuc-renderer-requirements.txt
```

日常启动（DLL 路径按实际安装目录调整）：

```powershell
$env:WEASYPRINT_DLL_DIRECTORIES = 'C:\msys64\ucrt64\bin'
$env:BANGUMI_VOTE_PYTHON = (Get-Command python).Source
npm run dev
```

如果 Python 不在 PATH 中，日常启动时也使用上面安装依赖时指定的解释器完整路径。首次安装完成后无需重复运行 pip；可执行 `& $env:BANGUMI_VOTE_PYTHON -m weasyprint --info` 检查安装。参见 [WeasyPrint 安装文档](https://doc.courtbouillon.org/weasyprint/stable/first_steps.html#windows)。

默认监听 `127.0.0.1:4173`。如果出现 `EADDRINUSE`，说明端口被其他程序占用，可以改用 4174：

```powershell
$env:BANGUMI_VOTE_PORT=4174
npm run dev
```

然后打开 <http://127.0.0.1:4174/>。浏览器数据按地址隔离，例如在 4174 创建的项目不会自动出现在 4173。修改代码后需重启服务。

## YUC 资料卡渲染

资料卡由 WeasyPrint 使用实时获取的 YUC HTML、CSS 和所选视觉图排版生成，仅调整图文并排布局及确实为空的播放平台行，无需安装 Chrome 或 Chromium。

渲染错误会明确报告。

首组最多 6 张，后续每组最多 24 张；每张图片生成后即返回，后续组失败不会撤销已经导出的图片。

资源缓存在本次导入的临时目录中，单个下载资源上限 16 MiB，整个下载缓存上限 256 MiB，结束后自动清理。

公共样式和所需字体通过 HTTP 缓存策略复用，保存在 `.local/yuc-public-resources/`（仅缓存直接通过 HTTPS 返回的公开 CSS/字体响应），最长缓存 24 小时后检查更新，缓存内容上限 64 MiB；视觉图与季度 HTML 不做跨次缓存。

已知 YUC 模板中的图标与图片浏览器样式在无相关标记时跳过，出现未知样式表或结构则保留全部样式；必要样式下载失败会报告错误。

同一 PDF 页的绘制记录供所有裁切复用。

设置 `BANGUMI_VOTE_YUC_PROFILE=1` 可在终端查看每次请求及各阶段耗时。

## 测试与调试

在新的 PowerShell 会话中，先重新设置上文的 `WEASYPRINT_DLL_DIRECTORIES` 和 `BANGUMI_VOTE_PYTHON`；Python 不在 PATH 中时，直接将 `BANGUMI_VOTE_PYTHON` 设为解释器完整路径。

```powershell
npm test
node --test tests/yuc-source-renderer.integration.mjs
& $env:BANGUMI_VOTE_PYTHON tests/yuc-renderer-unit.py
node tests/yuc-live-validation.mjs 202607 sample
```

联网验证会写入 exports/ 和 validation-results/。设置 BANGUMI_VOTE_YUC_PROFILE=1 可查看 YUC 请求与阶段耗时。实现细节见 scripts/yuc-renderer.py 和 scripts/yuc_public_cache.py。

## Windows 安装包

Release 包只包含应用文件和 WeasyPrint 所需的原生 DLL 依赖链、字体配置、许可材料，不预装 Node.js、Python、uv 或 Python 第三方包。双击 Start.bat，首次启动或依赖变更时确认安装计划后复用本机 Node.js 20+、CPython 3.13 x64 和兼容 uv；缺少时使用官方发行包和 uv 的 Python 管理功能，安装位置为 runtime/。Python 依赖按 scripts/yuc-renderer-requirements.lock 同步到本项目创建的 .venv。不会覆盖已有的非本项目虚拟环境，不修改全局 PATH。环境就绪后 Start.bat 直接启动，不重复安装；如需手动修复，运行 `Start.bat --repair`。

启动入口仅负责获取 Node.js；后续逻辑由 `scripts/launch.mjs` 和 uv 完成。构建与验证分别由 `scripts/build-windows.py`、`scripts/verify-windows.py` 完成。

构建：Windows Actions 安装 MSYS2 UCRT64 Pango，使用构建专用 pefile 检查 DLL 依赖，按实际收集的原生软件包提供对应源码。在 package.json 中更新版本号并合入 master 后，构建与验证通过时自动创建对应版本标签和正式 Release；已发布的版本不会重复发布。也可在 Actions 中手动重新运行发布工作流，无需另行填写版本号。安装包及对应源码包分别发布，并提供 SHA256 校验值。

项目采用 AGPL-3.0。随包原生库的实际版本及许可见 runtime/DEPENDENCY-LICENSES.md，对应源码见 runtime/SOURCES.json。Python、Node.js、uv 由使用者直接从上游获取或复用；Python 软件包许可保留在安装后的 .venv 中。

更新时保留原目录的 .venv、runtime 中已下载的运行环境、.local 和 exports。移动目录或升级依赖后直接启动即可；如需手动同步或修复依赖，可运行 `Start.bat --repair`。

## 批量重构验收

子 PR 可以先合入临时集成分支，快速检查覆盖单元测试与 Python 语法。完整 Windows 打包和 YUC 实际季度导入仅在 master、手动运行或推送 `validate/**` 验收分支时执行。验收分支应指向待验收的集成提交；该分支不会发布 Release。最终通过后再合入 master。CodeRabbit 按需手动触发，不修改仓库自动审查设置。
