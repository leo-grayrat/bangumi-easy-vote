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

首次安装 Python 依赖：

```powershell
python -m pip install -r scripts/yuc-renderer-requirements.txt
```

日常启动（DLL 路径按实际安装目录调整）：

```powershell
$env:WEASYPRINT_DLL_DIRECTORIES = 'C:\msys64\ucrt64\bin'
$env:BANGUMI_VOTE_PYTHON = (Get-Command python).Source
npm run dev
```

如果 Python 不在 PATH 中，将 BANGUMI_VOTE_PYTHON 设为解释器完整路径。可以用该解释器执行 -m weasyprint --info 检查安装。参见 [WeasyPrint 安装文档](https://doc.courtbouillon.org/weasyprint/stable/first_steps.html#windows)。

默认监听 127.0.0.1:4173，若端口被占用，可设置 BANGUMI_VOTE_PORT=4174。注意浏览器数据按地址隔离。修改代码后需重启服务。

## 测试与调试

```powershell
npm test
node --test tests/yuc-source-renderer.integration.mjs
python tests/yuc-renderer-unit.py
node tests/yuc-live-validation.mjs 202607 sample
```

联网验证会写入 exports/ 和 validation-results/。设置 BANGUMI_VOTE_YUC_PROFILE=1 可查看 YUC 请求与阶段耗时。实现细节见 scripts/yuc-renderer.py 和 scripts/yuc_public_cache.py。

## Windows 便携版

在 GitHub Actions 的 Windows portable release 工作流中，可以手动构建，或在版本标签 v* 推送时构建。工作流组装 Node、Python 嵌入式运行环境、Python 依赖及 MSYS2 UCRT64 排版库，解压后使用随包运行库验证启动、页面、样例及 YUC 渲染。构建产物包括 ZIP、SHA256 校验文件及依赖清单；版本标签触发的发布先创建草稿，审核后再公开。

运行库不依赖系统安装的 Node/Python；用户仍需系统默认浏览器、系统字体及访问 YUC/TMDB 等服务的网络。问卷统计 Skill 的额外依赖见其自身文档。

### 发布前检查

PyMuPDF/MuPDF 采用 AGPLv3 或商业许可。当前项目未在此步骤改变自身许可。公开再分发前，维护者需确认项目许可和对应源码提供方式符合所选许可，并核对原生 DLL 的许可和对应源码（包含 MSYS2 构建配方）。构建产物保留 Python 依赖的发行元数据、Node/Python 许可、MSYS2 许可目录和精确依赖版本；这些清单不能替代许可合规检查。草稿 Release 不应在此检查完成前公开。

公开仓库的 Actions 构件也可由有读取权限的 GitHub 用户下载。因此，便携包构建及成品测试照常运行，但在维护者完成上述许可核查并设置仓库 Actions 变量 `PORTABLE_LICENSE_REVIEWED=true` 前，不上传 ZIP 构件、不创建 Release。

若不采用 AGPL 或商业许可，可单独评估 Apache-2.0/BSD-3-Clause 的 pypdfium2/PDFium 替代现有 PyMuPDF；不能直接替换已经验证的 PDF 裁切实现，须先比较几何尺寸、文字与颜色、速度及全部实际图片，再决定是否迁移。即使替换，也仍需处理 Pango/GLib 等 LGPL 库的对应源码及其他分发要求。
