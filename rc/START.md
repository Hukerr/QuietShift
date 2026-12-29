# QuietShift RC1 · Windows x64

请将压缩包完整解压到本地普通目录。以下两个入口有各自的工作区，无需安装 Node 或 Python。

## 想看应用自己升级

1. 双击 **体验发布.exe**。等待浏览器、简账和票据备忘窗口打开。只使用演示数据。
2. 简账里有 48 笔示例，另有一笔 23.60 元还没提交。可以在备注里再输入几个字。
3. 在浏览器的 Studio 点 **选择示例更新**，从解压目录的 `示例更新` 选 `02-分类小计.qsrelease`。也可以点「发布新版本」再选「导入 .qsrelease」。
4. 点击 **先预检**，确认入口是 `image/adapter.py`，保留 100%，点击 **签名并发布**。
5. 切回简账，让窗口保持在前台，暂停输入片刻。标题从 v1 换成 v2，分类金额出现，未提交的内容和票据备忘仍在。等几秒后去 Studio 查看「更新监控」。
6. 可再发布 `03-单笔分析.qsrelease`，或在「版本管理」回退至 v1。回退会产生新的序号。关闭简账主窗口即停止此次体验。

每次体验单独生成签名密钥、HTTPS 证书、端口、账本及设备配置。示例客户端只向本机上报版本、结果和传输统计。运行文件保存在 `%LOCALAPPDATA%\QuietShift\RC1-Demo\run-*`，不会自动覆盖前一次的账本。请勿将此目录发送给他人。

## 想接入自己的项目

双击 **QuietShift Studio.exe**，或在本目录的 PowerShell 运行 `.\qs.cmd studio --open`。工作区位于 `%LOCALAPPDATA%\QuietShift\RC1`，管理端口 17370，HTTPS 更新端口 17371。浏览器关闭后服务仍在运行，用页面内的「停止服务」或 `.\qs.cmd stop` 关闭。请保护此目录和控制台链接。

```powershell
.\qs.cmd --version
.\qs.cmd --help
.\qs.cmd build .\简账项目 --out .\我的更新.qsrelease
```

「简账项目」是 v1 的一份完整样例。修改副本中的 `image/edition.py` 即可再构建。正式项目请使用自己的应用 ID、密钥和全新安装目录。详见 `rc/README.md`。本包与 npm 包属于候选版，Windows 启动器未做 Authenticode 签名。使用前请核对独立取得的 SHA-256 清单。

## 组件与来源

内置 QuietShift Studio 0.9.0、Assist 0.9.8、Core 与 Electron 0.6.0、Native 0.7.0 的固定组件，附 RC1 配置和命令层。附带的 Node 24.22.3、CPython 3.14.2、Tcl/Tk 8.6.15 与 Rust 相关声明见 `licenses`。简账基于 raghul1822/Tkinter_Expense_Tracker 的 MIT 许可源码，提交 `fb1e55d2a39f7044163947c32373928628bbc6eb`，六个上游模块未修改，许可在 `licenses/Expense-Tracker.txt`。内置折页示例的 Markdown-it 许可位于 `rc/engine/studio/sample/vendor/LICENSE`。本包未附 Electron 运行时或整个 Rust 构建环境。
