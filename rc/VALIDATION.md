# QuietShift RC1 验收记录

**范围**　Windows x64 本机、隔离 Win32 桌面、真实进程与回环 HTTPS。可直接打开 [交互回放](replay.html)。截图、匿名化回执和签名清单位于 `evidence/`。这里区分了客户端自身恢复和平台面向整个项目的回退。

## 三个已安装客户端，共用一个发布源

[首轮记录](evidence/fleet.json) 使用 Assist 生成的 Tkinter Expense Tracker 接入同一 Studio。三份登记、三个监督进程、三个 Win32 桌面、三套缓存与数据库。程序在真实 Tk 窗口中接收测试键盘消息，输入和提交由宿主自身逻辑处理。读取 SQLite 验证金额，不向库中直接插入测试结果。更新入口没有额外的测试命令。

| 时刻 | 设备 A | 设备 B | 设备 C |
|---|---|---|---|
| 基线 v1 | 输入 23.60 | 输入 42.80 | 输入 91.35 |
| v2 灰度 62% | v2 | v2 | 保留原进程 v1 |
| 扩至 100% | 入账 23.60 | 入账 42.80 | 入账 91.35 |
| v3 灰度，停止 Studio | 通过观察，成功待报 | 主动结束试用进程，回到 v2，失败待报 | 未获配 v3 |
| 恢复 Studio | 三台都收到 v4，提交 24.83 | v4，提交 44.03 | v4，提交 92.58 |

分组值为 896、6110、6786，灰度阈值为 6200。为覆盖两台入选和一台留在原版，脚本先按 Studio 实际生成的身份选取三个不同的百分位，再确定比例。没有篡改身份或强制给某台设备推送。测试验证分组和阶段规则，不能用来推断大样本分布。

- v3 生效前已有第二笔草稿。Studio 停止后，测试终止 B 的试用进程 4304。B 在观测到故障前取样至再次检测可用窗口之间用时 **406 ms**，恢复到先前的 v2 进程 12580 和原 HWND。此时 Studio 尚未恢复。该值包含探针调度。
- 离线时 A、B 本地各有一条待报，服务端没有收到 v3 结果。重新启用同一个 HTTPS 端口后补报成功。最低 2 台、失败率 50% 的条件满足，Studio 冻结 v3，用 v2 内容重签全量 v4。三台设备均确认 v4，无拒收或积压。C 从未收到 v3。
- 8 次更新中 7 次成功，1 次为人为注入的健康失败。三台设备各有两笔正确且仅提交一次的记录。v4 三台均复用本机内容，资源块新下载 0 字节。发布清单、请求头、TLS 等网络开销不计入资源块。
- [安装包复验](evidence/installed.json) 使用最终 npm 包、另一个工作区和签名密钥。分组为 5308、5458、8398，灰度 55%。B 从试用进程 41524 回到 v2 进程 37844，测得 **286 ms**。同样完成补报、暂停及 v4 收敛。两次是单独样本。
- [管理页面追发](evidence/browser.json) 使用第一轮已安装的 C，重新打开其 v4，在窗口内输入 18.55。浏览器选择 `edition5.qsrelease`、预检并签名发布，原监督进程 43852 收到 v5，宿主从 11144 切至 29108，输入只入账一次，最终记录为 91.35、92.58、18.55。该轮只有 C 继续运行，未对 A 和 B 的 v5 生效情况作结论。

可查看[选择文件](evidence/rc-upload.png)、[预检结果](evidence/rc-preview.png)、[签发页面](evidence/rc-signed.png)、[发布保护](evidence/rc-health.png)、[监控](evidence/rc-dash.png)和[便携示例](evidence/rc-demo.png)。管理网页通过真实浏览器操作。桌面窗口测试使用独立桌面和测试输入，未进行长时间人工编辑。

## SDK、便携包与旧版回归

[框架记录](evidence/frameworks.json) 使用已安装 SDK。各自独立发布 v1、v2，再将 v1 内容重签为 v3。三个宿主均保留 Unicode 草稿、选区方向和窗口位置，状态恢复后有实际焦点，关闭 Studio 后均从已确认 v3 离线重开。表中每行的成功数包括一次更新和一次重签。

| 宿主 | v1 → v2 → v3 进程号 | 离线重开 | 成功 | 新下载 / 复用资源字节 |
|---|---|---:|---:|---:|
| Electron 44.8.0 | 43868 → 45904 → 47668 | 43656 | 2/2 | 1,924 / 228,531 |
| Tauri 2.13.0 | 31752 → 39652 → 42948 | 43792 | 2/2 | 7 / 15,164,423 |
| Python/Tk | 48044 → 43400 → 45372 | 28316 | 2/2 | 7 / 17,271 |

Electron 在测试副本中切换字节数和行数功能，同时验证编辑与预览的滚动位置。Tauri 和自定义 Tk 的 v2 修改一个 7 字节资源，验证签发、分块、原生进程和状态交接。同一组试验没有替换 WebView2、Electron 运行时或 Python 解释器。

- 便携包测试限制 PATH，使用独立的临时用户数据，运行 `qs.cmd`、`QuietShift Studio.exe` 和 `体验发布.exe`。自动测试以 `--no-browser` 启动，避免改动用户默认桌面。另一次将浏览器连接到真实示例服务，选择 14 个文件的「02-分类小计」并预检签发。两种方式都核对 v1、v2、重签 v1 的 v3、主窗口和票据备忘的位置、48 笔记录和备忘原始字节、写锁及关闭清理。自动调起系统默认浏览器的文件关联仍取决于目标 Windows。
- Windows Node 24.22.3 与 WSL2 Node 24.5.0 分别通过 8 个离线安装后的测试。使用空 npm 缓存、禁用安装脚本，核对 7 个公共导出、命令、构建、故障、旧项目导入、登记和签名轮换。旧配置拒绝新签名，新配置保留登记，错误设备和过早撤掉基线公钥均被拒绝。Windows 另用 TypeScript 5.9.3 与 `@types/node` 24.19.2 进行严格类型检查。
- 旧项目单独运行 108 项回归。包括组件 Node 23 项、Python 25 项、桌面 14 项、对话 14 项、装配 6 项、镜像与通道 13 项、传输 13 项。另运行 Studio 服务 31 项，以及组件兼容、实际安装、TLS、历史迁移与已有交付验收。未在 Linux 或 macOS 验证桌面接管。

## 独立核对与复现

开发包根目录直接执行以下命令。原始安装只用本地 tgz。附加 `--types` 需要缓存 TypeScript 和类型依赖。

```powershell
python -B -X utf8 tests/install.py quietshift-rc-1.0.0-rc.1.tgz
```

以下命令从**源码包根目录**执行。需要 Python 3.11+、cryptography、Node 24.5+ 和 npm。Windows 使用系统 PowerShell 生成本机证书，Linux 需要 OpenSSL 3。记录验证以 Python 3.14.2 和 cryptography 46.0.4 运行。

```powershell
python -B -X utf8 rc/deps.py
python -B -X utf8 rc/package.py
python -B -X utf8 rc/tests/install.py dist/quietshift-rc-1.0.0-rc.1.tgz
python -B -X utf8 rc/tests/audit.py
python -B -X utf8 rc/tests/report.py --verify
```

`audit.py` 对 18 份签名清单独立完成 Ed25519 验签，并复算上传摘要、资源哈希、窗口与进程连续性、金额、分组、回报统计和回退决策。修改签名、收据、进程、选择状态、金额、结果或顺序的 47 个独立反例均被拒绝。真实演练还对采集时的 Tauri 可执行文件逐块核对。源码包不携带该临时二进制，默认按签名内的完整摘要、长度及块清单核对，使用新生成的记录时应同时提供与该记录对应的可执行文件。签名证明应用内容与密钥匹配，不能单靠签名证明截图或测试环境真实。

### 重做 Windows 实验

先完整解压 Windows 便携包。将 `$app` 设为包含两个 EXE 的实际目录。使用自己安装的完整 Python 运行测试，便携 Python 只用于启动客户端。每轮输出选择新的文件名。测试工具自行创建隔离桌面或检查是否已由 `isolate.py` 包装，不要移除这些检查。

```powershell
$app = (Resolve-Path .\dist\QuietShift-1.0.0-rc.1-win-x64).Path
$env:QS_PYTHON = Join-Path $app 'python\python.exe'
python -B -X utf8 rc/tests/fleet.py --report .\run.json --python $env:QS_PYTHON
python -B -X utf8 rc/tests/audit.py --fleet .\run.json
python -B -X utf8 integration/tests/isolate.py python -B -X utf8 rc/tests/portable.py $app
```

三框架重跑还需 Electron 44.8.0、Rust 与已缓存的 Tauri 依赖、Windows 构建工具和 WebView2。`studio/tests/tauri.py` 在临时副本中升级示例适配器并执行离线锁定构建。请替换 Electron 的实际路径。示例脚本仅把测试驱动放入临时构建。

```powershell
$env:QS_ELECTRON = 'C:\Tools\electron\electron.exe'
python -B -X utf8 studio/tests/tauri.py --target .\target
python -B -X utf8 integration/tests/isolate.py node rc/tests/frameworks.cjs .\hosts.json .\target\release\quietshift-weave.exe
python -B -X utf8 rc/tests/audit.py --hosts .\hosts.json --tauri .\target\release\quietshift-weave.exe
```

### 重建 Windows 包与发行归档

使用同一 Windows x64 工具链、Rust 1.93.1、Windows SDK、MSVC 和原始便携运行时。上面的 `rc/package.py` 先生成 tgz。`--runtime` 指向解压的同版便携包或 Assist 0.9.8 目录，脚本只复用经固定整体摘要核验的 990 个运行时和许可文件。新输出路径不能已存在。

```powershell
python -B -X utf8 rc/desktop.py --runtime $app --out .\rebuilt
Copy-Item .\dist\quietshift-rc-1.0.0-rc.1.tgz .\rebuilt\
python -B -X utf8 rc/release.py archive --out .\rebuilt
python -B -X utf8 rc/release.py verify --out .\rebuilt
```

`archive` 和 `verify` 逐项比对 npm、示例项目、运行时、两个启动器、三个上传包、发行 ZIP 以及 SHA-256 清单。用其他 Python、压缩库或 Rust 工具链重新构建时，二进制与 ZIP 摘要可能变化。始终核对实际要部署的那一份。
