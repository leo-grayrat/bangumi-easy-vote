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

在 GitHub Actions 的 Windows portable release 工作流中，可以手动构建，或在版本标签 v* 推送时构建。工作流组装 Node、Python 嵌入式运行环境、Python 依赖及 MSYS2 UCRT64 排版库，解压后使用随包运行库验证启动、页面、样例及 YUC 渲染。构建产物包括便携版 ZIP、对应源码 ZIP、SHA256 校验文件及依赖清单；版本标签触发的发布先创建草稿，审核后再公开。

运行库不依赖系统安装的 Node/Python；用户仍需系统默认浏览器、系统字体及访问 YUC/TMDB 等服务的网络。问卷统计 Skill 的额外依赖见其自身文档。

### 许可与源码

项目代码采用 AGPL-3.0。发布包附带 LICENSE、THIRD_PARTY_NOTICES.md、运行库许可及实际依赖版本清单。发布工作流同时提供对应源码包（项目、PyMuPDF/MuPDF 及 MSYS2 原生库的版本对应源码和构建材料），无需额外收费。

第三方运行库保留各自许可；数据与图片的来源见第三方声明。
