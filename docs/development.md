# 从源码运行与发布

以下开发、测试与打包命令在完整源码仓库中运行。Windows 安装包提供工作台和调查 Skill，不包含开发测试与构建脚本；完整源码可从 [GitHub 仓库](https://github.com/leo-grayrat/bangumi-easy-vote) 或同版本的对应源码包获取。

## Windows 开发环境

Windows x64 日常运行与测试可直接双击源码目录中的 Start.bat。启动器沿用 uv 自动安装 Python 及其依赖，并在缺少原生排版库时按 `server/native-runtime.lock.json` 从 MSYS2 官方软件包仓库下载、校验 SHA256 后只解压所需 DLL、字体配置和原始许可文件。不会覆盖当前源码或本地数据。锁定清单一致且文件齐全的原生库直接复用。

仅在更新原生依赖锁定清单或使用自行安装的 Pango 开发时需要 [MSYS2](https://www.msys2.org/) UCRT64（Node.js 只用于前端开发测试）。在 MSYS2 UCRT64 终端安装：

```bash
pacman -S --needed mingw-w64-ucrt-x86_64-pango
```

在 CMD 中设置 DLL 路径并启动：

```bat
set "WEASYPRINT_DLL_DIRECTORIES=C:\msys64\ucrt64\bin"
uv run --no-project --python 3.13 --with-requirements server/requirements.lock python server/app.py
```

默认地址为 <http://127.0.0.1:4173/>，修改端口可设置 BANGUMI_VOTE_PORT。无需安装 Node.js 即可运行正式服务。

## 目录与功能边界

`web/` 包含网页、`css/` 样式、内置榜单样例，以及按题目、图片、海报工作台组织的 `src/` 模块。`server/` 为本地 HTTP 服务，YUC 导入与渲染位于 `server/yuc/`。开发与发行工具位于 `scripts/`，调查辅助程序位于 `skills/`；测试按 `tests/unit/`、`tests/integration/` 和 `tests/release/` 分组。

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
python -m unittest discover -s tests/unit
python tests/integration/test_yuc_renderer.py
node tests/integration/yuc-live-validation.mjs 202607 sample
```

浏览器场景验收：`node --test tests/integration/workspace-browser.mjs`（需要 Chrome；默认通过 `fc-match` 查找 DejaVu Sans；Windows 等未安装 `fc-match` 的环境必须将 `BANGUMI_VOTE_TEST_FONT` 设为有效的本地字体文件路径）。

问卷素材按内容保存；同一次运行期间不删除素材，下次启动时才回收未引用的图片。旧页面保存使用版本检查，冲突时提示刷新。请不要同时启动同一程序目录的多个服务进程。

联网验证会写入 `.local/questionnaire-assets/` 和 `validation-results/`。设置 BANGUMI_VOTE_YUC_PROFILE=1 可查看 YUC 请求与阶段耗时。实现细节见 server/yuc/renderer.py 和 server/http_client.py。

## Windows 安装包

Release 包包含应用和原生排版库。双击 Start.bat，首次确认后复用本机 uv，缺失时下载官方固定版本并校验 SHA256。uv 使用项目内 runtime/uv-cache 和 runtime/managed-python 管理隔离环境、选择 Python 3.13 x64、安装锁定依赖，直接运行 Python 服务。无需 Node.js，不修改全局 PATH 或 Python 环境，也不覆盖已有 .venv。后续启动复用 uv 缓存；Start.bat --repair 刷新依赖并实际检查排版环境；缺失原生库会自动安装，已有原生库未通过渲染检查时按锁定清单恢复后再检查。

Windows Actions 与源码启动器使用同一份 MSYS2 原生依赖锁定清单。构建时预置 DLL、字体配置和许可，并提供对应源码和 SHA256。更新锁定清单时，在装好 MSYS2 UCRT64 Pango 及 pefile 的环境中执行 `python scripts/release/stage_pango.py --msys-root C:\\msys64 --runtime native-probe --lock-output server/native-runtime.lock.json`，提交生成的清单并运行完整 Windows 验收。MSYS2 旧软件包会定期清理，历史提交可能无法重新下载已移除的版本。package.json 版本号更新并合入 master、构建与验证通过后自动发布，已发布版本不重复发布。旧版本已下载的 Node 和 .venv 可以保留，新启动器不再使用它们。更新时只保留 `.local/` 和 `runtime/uv-cache/`、`runtime/managed-python/`，新版自带的 Pango 和来源及许可清单不应被旧文件覆盖。

## 批量重构验收

子 PR 可以先合入临时集成分支。快速检查在 Linux 上运行工作台单元测试、Python 语法、本地模拟 YUC 渲染和真实浏览器交互；调查 Skill 的统计测试单独运行。Windows YUC 联网验收负责两个真实季度的完整导入和图片检查，不重复运行通用单元测试。Windows 发行验收负责原生库及对应源码、首次安装、离线重启、安装目录内的后端存储与渲染，实际解压包中三个工作台的浏览器启动与海报绘制，以及一次小规模真实导入。浏览器验收使用测试机已安装的 Chrome；不将浏览器或 Playwright 打入安装包。完整 Windows 打包和 YUC 实际季度导入仅在 master、手动运行或推送 `validate/**` 验收分支时执行。验收分支应指向待验收的集成提交；该分支不会发布 Release。最终通过后再合入 master。CodeRabbit 按需手动触发，不修改仓库自动审查设置。


### 浏览器依赖

固定版本的 decimal.js 和 Cropper.js 发行文件及许可证位于 `web/src/vendor/`，源码启动和便携包无需 npm 或 CDN。开发者更新依赖时执行 `npm install`、`npm run vendor`，提交锁文件与生成的发行文件；运行测试前执行 `npm ci`。
