# QuietShift 1.0.0-rc.1

一次接入，后续通过 Studio 更新桌面应用。RC1 把项目配置、构建、签发和设备安装统一到 `qs` 命令。开发者维护程序与状态交接逻辑，Studio 决定哪些设备可领取版本，设备用本地信任的公钥验证更新。

**这是候选版。** 适合在受控设备上试用。应用必须配合交接，更新会启动新的应用进程。输入中、失焦、最小化、弹窗等状态可能推迟切换。系统窗口、任意进程内存和数据库结构无法自动迁移。

## 先试一次

Windows x64 用户完整解压 `quietshift-1.0.0-rc.1-win-x64.zip`，双击 **体验发布.exe**。在新开的 Studio 点击 **选择示例更新**，从同一目录下的 `示例更新` 选择 `02-分类小计.qsrelease`。点击 **先预检**，核对入口、资源及签名公钥，再按 100% **签名并发布**。切回简账，在账本或票据备忘中暂停输入片刻。原来的 48 条示例账目和未提交内容应该保留，页眉变为「分类小计」。在 Studio 查看更新监控。

体验模式仅用本机随机端口，预先签发 v1 并为此示例开启本机回报。每次启动使用独立目录，关闭简账主窗口后本次服务停止。请只填写测试数据。使用自己的项目请打开 **QuietShift Studio.exe** 或在终端运行 `qs studio --open`。常规工作区与示例完全分离。

## 安装开发工具

Windows 包自带 Node、Tk 运行时和 `qs.cmd`，在解压目录的 PowerShell 中用 `.\qs.cmd` 代替下文的 `qs`。其他环境使用 Node.js 24.5 及以上版本，在自己的工具项目中安装本地包。安装包含三个固定版本的 SDK，无需联网下载依赖。

```powershell
npm install --offline --ignore-scripts ./quietshift-rc-1.0.0-rc.1.tgz
npx --offline qs --version
npx --offline qs studio --open
```

安装到当前项目时，后续命令用 `npx --offline qs` 调用。Studio 在当前终端持续运行，请在另一终端执行其余命令。默认本机管理端口 17370，HTTPS 更新端口 17371。不要公开管理端口、控制台登录链接或会话文件。

## 将一个 Tk 项目接入 Studio

下面示例适用于包含一个可导入的 `tkinter.Tk` 子类和可选单连接 SQLite 仓库的 Python 包。安装 CPython 3.11+ 与 Tk，使用实际解释器路径。Windows 体验包可直接用 `.\python\python.exe`。扫描只做静态检查，生成目录必须是源码之外的新目录。

```powershell
qs scan ./expense_tracker --python C:\Python314\python.exe
qs init ./expense_tracker --id com.example.ledger --kind assist --out ./ledger --python C:\Python314\python.exe
```

复核 `ledger/assessment.json`、`ledger/image/adapter.py`、数据库初始化和依赖。在 `ledger/image` 里维护实际发布内容。项目内新增的资源要加入 `quietshift.project.json` 的 `files`。如已用 Assist 0.9.8 生成项目，直接在该项目上运行 `qs init ./ledger`。

```powershell
qs build ./ledger --out ./edition-1.qsrelease
qs create ./ledger --name 我的账本
qs preflight ./edition-1.qsrelease
qs publish ./edition-1.qsrelease --title 首版
qs enroll com.example.ledger --name 设备甲 --out ./a.studio.json
qs install ./a.studio.json --device ./a --runtime C:\Python314\python.exe --report
qs start ./a
```

首次安装必须通过可信渠道交付设备配置。每台设备使用一份单独的登记文件和全新目录，不能复制已经安装的设备。`--report` 是可选项，启用后才向该 Studio 发送更新结果。不要把 `.studio.json`、`.session.json`、账本、缓存或任何密钥放进代码库和上传包。

## 再发一个版本

修改 `ledger/image` 中的业务代码后运行 `qs build ./ledger --out ./edition-2.qsrelease`。在 Studio 选择对应应用，依次使用 **发布新版本 → 导入 .qsrelease → 先预检 → 签名并发布**。已安装的客户端会在后台自动检查，不用再次执行 install。导入文件的摘要只用于发现损坏，签名授权来自 Studio 的 Ed25519 密钥。只导入自己构建或已核实来源的代码。

```powershell
qs status com.example.ledger
qs inspect ./a
qs rollback com.example.ledger --from 1 --title 恢复首版功能
qs stop
```

回退使用更高序号签发历史代码。它不会撤销已经提交的业务数据。手动回退前请核实旧代码仍可读取现有数据。关闭 Studio 后，已经安装且本地资源完好的客户端可以离线启动，新的下载与结果补报要等服务恢复。

## 其他接入方式

- **Electron** 项目在 `package.json` 列明 CommonJS 入口与 `files`，包含一个 HTML 页面。主进程需导出兼容的 `createWindow`。运行 `qs init ./editor --kind electron --id com.example.editor` 并调整生成的 `quietshift-hooks.source.js`。客户端安装时用 `--runtime` 指定独立 Electron 可执行文件。
- **Tauri 2** 项目先把 `quietshift-tauri` 和前端状态钩子接入构建流程。对包含目标程序的目录运行 `qs init ./bundle --kind tauri --id com.example.notes --entry notes.exe`。安装时省略 `--runtime`。
- **自定义 Python/Tk** 入口要使用 Native 的 `quietshift_tk` 宿主协议。运行 `qs init ./notes --kind python --id com.example.notes --entry main.py --file palette.json`。多项资源重复使用 `--file`。不提供业务状态的普通脚本无法接管桌面。
- 已有 Electron 0.6 或 Native 0.7 项目可从 `quietshift/config.json` 导入文件清单。请先在副本上验证，首次接入 Studio 使用新设备目录。现有本地签名、版本序号和设备状态不会自动迁移。

## 自动保护

先完成设备登记并获得用户许可后启用结果回报。策略只作用于配置后的普通更新。以下是演练设置，两台样本中有一台出现激活、交接或健康失败即暂停分发，并将上一版重新签发。生产阈值应依据设备数量和实际基线设置。

```powershell
qs policy com.example.ledger --mode rollback --minimum 2 --threshold 50 --ack
qs publish ./edition-2.qsrelease --title 分类小计 --percent 20
qs rollout com.example.ledger --version 2 --percent 100
```

这组命令演示从 v1 开始的另一轮发布。灰度按设备固定分组，不保证小样本精确符合百分比。断网、未登记和关闭回报的设备无法及时参与判断。可用 `qs --help` 查看命令，用开发包的 `GUIDE.md`、`COMPATIBILITY.md`、`VALIDATION.md` 核对签名流程、接口契约和实测范围。
