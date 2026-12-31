# QuietShift Auto 验证记录

## 1.2.0 · 应用保持不变与构建自动更新

发布前测试使用临时 Ed25519 密钥、本地 Git 仓库、回环 HTTPS 源和 Windows 私有桌面。1.2.1 至 1.2.5 均为模拟后续版本。测试未修改应用项目、向真实用户安装程序或请求 UAC。

| 核验对象 | 观察到的结果 |
| --- | --- |
| [历史入口](tests/compatibility.cjs) | 用 RC4、RC6、1.0.0、1.1.0 原工具生成桥，在测试信任下实际调用旧 loader 接入 1.2.0。应用版本和内置版本不变。新检查返回 `distinctBytes=21`。停源后得到相同结果 |
| [冻结项目](tests/tools.test.cjs) | 固定应用源码和 CLI，发布前后逐文件比对。测试工具将同一份 512 KiB 输入的单块改为四个 128 KiB 块，双清单均验签，整文件摘要不变。用真实临时 Git 远端从单包升级至双包 |
| 构建与安全 | Windows Node 24.22.3 通过 90 项，Ubuntu 24.04 Node 24.5.0 通过 89 项，跳过仅 Windows 的 Authenticode 检查。覆盖签名串用、精确锁定、并发、离线、同版冲突、探测失败、源文件摘要复核、Git 交付及 Electron 与 Python 初始化 |
| 模板和运行时试用 | 签名正常但入口函数缺失、运行时缺组件引擎、缺桌面函数、自检不回报、客户端依赖构建专用模块时拒绝候选。确认继续使用上版并可恢复到下一份健康版本 |
| 构建下载 | 另用回环 HTTPS 和临时证书直连构建解析器。依次验证 200、带 ETag 的 304、503、损坏内容和新签名版本，关闭本地服务器后 CLI 构建仍采用已确认的 1.2.2 |
| [原生构建](tests/native.py) | 通过 `tools prepare` 导出带编译标记的测试版 1.2.1 源码和桥，移除更新源后继续构建 Rust。实际编译并运行 Go、Rust，客户端独立升级到 1.2.2。另通过 25 项跨语言向量和 11 项便携测试 |
| [双时钟](tests/pipeline.py) | 私有桌面中应用检查关闭时，SDK 继续更新。验证同一个窗口和草稿、断线恢复、条件请求、错误签名和试运行。测试版 1.2.5 冷启动失败后离线恢复到 1.2.4 |
| [组件桌面](tests/component-windows.cjs) | 正在运行的组件桌面使用新版 SDK，验证健康回退与成功接管。下载新增的 7,326,210 字节，覆盖断点恢复。用独立脚本复核实测记录和 44 种篡改 |

按[贡献指南](../CONTRIBUTING.md)执行全套 Node 与原生测试。准备好四份经过校验的旧工具包后，依次将解压的工具目录作为参数传给 `node auto/tests/compatibility.cjs`，顺序是 RC6、1.0.0、RC4、1.1.0。`python -B -X utf8 auto/tests/sdk_audit.py` 独立核对 52 份运行时和 91 份构建文件。正式签发时再添加 [`--signed` 和 `--tools`](maintainer/README.md)。生产 GitHub 触发、各应用的业务交接与安装授权需另行验收。

## 1.1.0 · 便携版和受保护组件

正式 SDK 保留 API 1。使用已校验的 1.0.0 工具包比对 49 个运行时文件，除 `package.json` 中的版本号外，其余字节一致。固定启动脚本和 SDK 信任配置保持原样。旧版引导器的 `compatible` 和精确指定 1.1.0 都接受本版，`off`、`patch` 和精确锁定 1.0.0 均不接收。用 1.1.0 的 Doctor 核对旧桥时，保留 `LEGACY_VERIFIER` 提示，并报告 `TOOL_VERSION`，避免将旧桥当成同版产物。

本版在 Windows 和 Ubuntu 上复跑下列协议、原生和发布测试。隔离桌面的 SDK 试验按内置版本递增补丁号，使用临时信任。测试版 1.1.2 健康检查失败，保留 1.1.1。1.1.5 启动失败，离线回到 1.1.4。上述补丁号仅用于故障注入。正式版验收另用 `node auto/maintainer/pack.cjs check ../auto-v1.qsu v1.1.0` 和 `python -B -X utf8 auto/tests/sdk_audit.py --signed ../auto-v1.qsu` 复核公开附件。

### 1.0.0+native.1 开发批次的详细记录

[便携迁移与接口](native/portable.md) · [可编译的预检例子](native/examples/verify.go) · [Doctor](../docs/doctor.md) · [验证脚本](tests/portable-native.py)

以下为 1.1.0 发布前的本地开发批次。`+native.1` 用于区分当时的开发包，内置运行时为 1.0.0。该批次未签发新运行时或更改生产更新源。下面逐项记录验收范围。测试密钥、应用目录、Git 远端和 HTTPS 服务均用于隔离验证。

| 编号 | 验收项 | 实测与边界 |
| --- | --- | --- |
| 1 | 旧清单迁移 | 取 AirPane 两份旧 EXE 作块源，分别编译 v1.5.0、v1.5.1 的原更新代码并用新工具签发的 `latest.qsu` 还原 v1.5.2。v1.5.2 原校验器与 Go 新接口均接受同批文件。未运行生产客户端覆盖安装 |
| 2–3 | 同一 EXE、两份签名、共用块 | 临时构建的 AirPane v1.5.2 为 59,334,656 字节，SHA-256 为 `ef4d2d6b28596bf65fc0881e6da5530dcc7d63d2cbbf07070a7b68eef87da7d3`。两个旧版本各复用 34,782,971 字节，约 58.62%，从本地测试源补齐 71 块共 24,551,685 字节。仅统计 EXE 重建。另测主程序、管理员和服务三个逻辑路径的内容在 Git 树内各块只有一份 |
| 4–6 | 同步提交、重复发布和中断 | 用实际 Git 的临时裸仓库执行发布逻辑。拒绝推送时分支不动，成功时只增加一份提交，重签相同输入不推进。倒退、同版本改写、错误签名或镜像不一致无法覆盖原更新。模拟本地目录写失败恢复双指针，真实进程退出 76 后重试可修复。没有向 GitHub 生产仓库推送测试更新 |
| 7 | 签名与内容 | 分别验证应用、旧投影、受保护目录授权、文件及每块。错身份、错误平台、损坏的授权与块、附加数据和非预期路径被拒 |
| 8 | 主程序和底层组件 | Go 测试编译五个普通用户程序。Windows Tauri 在隔离桌面用实际启动器、应用和资源切换，PID 65660 → 19996，离线重启为 46304。另一组自动检测从 53304 切到 61804。测试启动器与主程序使用相同便笺程序，未注册系统服务 |
| 9–10 | 最低依赖、权限和回执 | 低于依赖、角色或范围变化、缺少回执、旧服务、错误文件摘要、额外 DLL 均被拒。受保护状态在新窗口启动前、确认前和冷启动重新核对。Windows 只读核验系统目录 ACL、活动进程、共享宿主服务拒绝和实际占用锁。授权、角色选择和服务切换使用模拟控制端 |
| 11–12 | 失败回退与恢复 | 新 Go 程序返回 19，恢复旧入口并隔离失败版。试用中的监督进程直接退出 71，新的进程离线恢复，两次恢复无重复副作用。连续三次成功升级后保留两份恢复备份，可回退到上一版再回到基线。Tauri 故障试验 31512 → 39428 → 31512，保留试用期间编辑，离线重开 45960。另验服务还原失败后可重试及拒绝授权后不反复请求 |
| 13 | 同一语料 | [生成器](tests/vectors.cjs) 输出平台对应的 25 组公开测试向量。JavaScript、Go、Rust 各自验签、比对版本和文件，全部与预期相符。包含外层签名有效而内层授权错误。其他语言可用该生成器输出的 JSON 对照 |
| 14 | 两个时钟 | 重跑真实隔离桌面双通道、Electron、Tk 和原生 Go / Rust 计划。关闭应用检查时仍可更新已授权的测试 SDK。未向普通应用设置添加 SDK 入口 |
| 15–16 | Doctor | 只读复查 AirPane 七份宿主文件，`app.js` 的 `checkChoices` 和 `index.html` 的六小时选项不再报错，保留未提供适配器证据的提醒。合成错误用例仍报告 SDK 硬编码、重复定时器、应用开关联动、每次应用检查都刷新 SDK 和前端日志暴露 |
| 17 | 既有接入 | 原版 RC6 和 v1.0.0 的单清单读者均能核验新投影，v1.0.0 组件读者能核验完整集合。保留原版桥接文件组合检测，混装验证器拒绝。对照正式工具包逐字节确认 49 个运行时文件、启动脚本和信任配置不变。原 WinDeck v0.2.10、v0.2.14 解析器继续通过独立迁移宿主回归 |

Windows x64 Node 24.22.3 通过 81 项 Auto 测试，WSL2 Ubuntu 24.04 Node 24.5.0 通过 80 项，跳过 Windows Authenticode。Go 1.26.1 便携事务 Windows 11 项、Linux 10 项，Windows 另有 2 项只读系统测试。Rust 1.93.1，Python 3.14.2。原有 108 项组件和跨版本回归通过。独立窗口复验按 [components_audit.py](tests/components_audit.py) 校验，历史 `evidence/components.json` 保持原样。

### 本地复现

先按[贡献指南](../CONTRIBUTING.md)执行基础和原生测试。下面第三条需要两份核过对应 SHA256SUMS 的原始 kit，第四条可选，要求 Windows x64、指定提交、已核验的旧版 AirPane EXE、PowerShell 7 和本地构建依赖。AirPane 脚本从仓库归档指定提交，在临时目录执行其构建，务必先审阅代码。所有测试只使用临时签名身份。

```sh
python -B -X utf8 auto/tests/conformance.py
python -B -X utf8 auto/tests/portable-native.py
node auto/tests/compatibility.cjs ../rc6/quietshift-auto ../stable/quietshift-auto
python -B -X utf8 auto/tests/airpane.py ../airpane
```

Go 的本机 TLS 用例截断第一个块，确认下一次从第 97 字节续传。Windows Tauri 测试在第 32,769 字节中断，补齐 7,293,441 字节。两组独立，不把本机数据当作公网测量。

**尚未验证**真实 UAC、跨账户、安装器、系统服务注册与切换、真实断电、线上 GitHub 运行器与 CDN，以及 AirPane 的用户配置、配对、身份密钥、远控和传输会话。对原版 AirPane 的测试只读旧包及已固定的提交，校验原始文件重建与新旧解析，不访问用户数据。系统权限及业务状态仍需接入项目在专用环境验收。

## 1.0.0 · 首个正式版

运行时沿用 RC7 的 API 1、文件清单和信任公钥。正式签发前对照标签逐字节核对清单内 49 个文件，并用 [独立验证脚本](tests/sdk_audit.py) 检查签名、版本序号和文件范围。应用更新、SDK 更新分别使用自己的签名。

在 Windows x64 隔离桌面复测双通道，应用进程 71640 在 SDK 切换时保留窗口和草稿。关闭应用定时检查后，SDK 继续处理网络恢复和候选失败。应用另行升级后，新进程 68920 接手。模拟后续 SDK 冷启动失败，回退到已确认的测试运行时。这组测试使用测试密钥与本地 HTTPS 源。

### 核对正式通道

1. 在同版源码目录，对从 Release 下载的 `auto-v1.qsu` 运行 `node auto/maintainer/pack.cjs check ../auto-v1.qsu v1.0.0` 和 `python -B -X utf8 auto/tests/sdk_audit.py --signed ../auto-v1.qsu`。
2. 从[官方客户端地址](https://raw.githubusercontent.com/Hukerr/QuietShift/quietshift-sdk/auto-v1.qsu)下载通道文件。发布 1.0.0 后到下一次正式签发前，通道文件应与附件字节一致。CDN 可能短时保留先前版本。
3. 在已启用 `compatible` 或 `patch` 的旧测试安装中，关闭应用后执行 `node start.cjs sdk check`。核对激活版本和 [本地缓存记录](../docs/sdk-updates.md)，再断网启动，检查宿主版本、应用版本及窗口状态。使用独立测试目录，保留原应用身份和官方信任公钥。

## RC7 · 原生多组件升级和旧用户迁移

[开发者手册](native/components.md) · [设计边界](quietshift-auto/components/DESIGN.md) · [窗口和传输记录](evidence/components.json) · [独立校验](tests/components_audit.py)

| 验证范围 | 观察到的结果 |
| --- | --- |
| WinDeck 旧协议 | 在 Windows 临时 Rust 工程中，用本地测试信任编译 v0.2.10 和 v0.2.14 原始 `image.rs`。两者接受兼容的单文件 v0.2.15，拒绝篡改签名、测试封禁版本和多组件清单。仅验证解码，不运行 WinDeck 或安装器 |
| 版本不兼容 | 实际编译两种 Rust 枚举程序。旧程序可复现 `unknown variant`，新程序能解析 `streaming`。v0.2.14 声明 worker 至少 v0.2.12 时，携带 v0.2.10 的签发被拒。另一组有效试用在健康判定失败后恢复 v0.2.10，隔离失败版本，v0.2.15 通过确认并可离线回退 |
| 多组件发布 | 本机裸 Git 仓库、独立临时 Git 目录、可信项目和验收制品分开。旧通道只更新至桥接版，后续发布只推进组件清单。配置不符、缺文件、同版不同内容、依赖缺失均不能覆盖原发布 |
| 运行中切换 | Windows x64 独立桌面实际运行 Tauri 晴笺。通过系统进程路径确认启动的是 `launcher.exe`。成功路径 PID 25340 → 31928，离线重启 71376，保留 v2。应用检查偏好关闭，独立测试 SDK 更新到 1.0.1 |
| 无手动检查 | 独立运行的第三组在启动检查后才将 HTTPS 源更新到 v2。测试周期为 1 秒，第二次自动检查后 PID 32588 → 64712。原文、选区和焦点保留。没有调用手动检查接口 |
| 失败恢复 | 在试用窗口继续输入三个字符并确认快照到达，结束 PID 65980。恢复 PID 42192 和原窗口句柄 25364742、焦点、尺寸及 23 个字符，离线重开 v1。恢复回调发生在旧窗口重新启用前 |
| 断线和复用 | 拒绝重定向、压缩和错误的 Range。断在 32,769 字节，续传 7,293,441 字节。两次合计下载 7,326,210 字节，核验 15,200,281 字节。测试用同一 Tauri 构建分别充当主程序和启动器，复用量包含去重，不能推算普通应用的节省比例 |
| 机器安装 | 实际编译并固定 Go 授权程序，在临时目录验证签名目录、字节流、目标路径、权限范围、残缺内容和禁止覆盖。Windows 只读验证真实 Node 的 Authenticode，错误发布者或摘要均被拒。拒绝授权后重启不再提示，明确重试才继续 |
| 中断恢复 | 进程在试用时退出、旧目录占用、服务激活或恢复失败、候选清单损坏、冷启动失败和回执被修改。只有完整已验证集合能成为活动版。Rust 无 Node 迁移覆盖九种判定，应用更新和 SDK 定时回归继续通过 |

Windows Node 24.22.3 通过 74 项 Auto 测试。WSL2 Ubuntu 24.04 Node 24.5.0 通过 73 项，跳过 Windows Authenticode。Go 1.26.1 接收端在 Windows 通过 3 项，Linux 通过目录和内容 2 项。Rust 1.93.1、Python 3.14.2。独立校验拒绝了对签名、窗口状态、回退顺序和传输统计的 44 次单项改动。

**未在用户电脑触发 UAC、pkexec 或运行安装器。** 同意、取消和服务恢复由测试适配器模拟。没有实际安装 Sunshine、改动防火墙、注册服务、重启系统或向正式 GitHub 分支投放更新。WinDeck 旧解析器测试使用原项目的 `quietshift-local` 模式、测试公钥和合成数据，平台验收函数若被调用会直接失败。真实签名安装器、项目证书、权限界面、服务、跨账户和 WinDeck 业务状态须在接入方隔离环境复测。

```sh
node --test auto/tests/auto.test.cjs auto/tests/components.test.cjs auto/tests/diagnostics.test.cjs auto/tests/sdk.test.cjs auto/tests/clock.test.cjs auto/tests/sdk-clock.test.cjs auto/tests/doctor.test.cjs
python -B -X utf8 auto/tests/components_audit.py
python -B -X utf8 auto/tests/components-native.py
```

原生互操作测试使用系统的 Go 与 Cargo 和离线依赖缓存。Windows 可另运行 `python -B -X utf8 auto/tests/windeck.py <WinDeck仓库目录>`，只读取指定提交的两份 Git 对象并核对 SHA-256。使用下文准备的 `hosts` 运行 `python -B -X utf8 auto/tests/pipeline.py ../hosts ../group.json --components`，再执行 `python -B -X utf8 auto/tests/components_audit.py ../group.json`。图形测试需要单独的 Windows 桌面和 WebView2。普通便笺体验包沿用单宿主模式，不能用它代替多组件测试。

## RC6 · 仅开发者配置 SDK 后台检查

[配置说明](../docs/sdk-updates.md) · [原生接入](native/README.md) · [本次双通道记录](evidence/sdk-clock.json)

Windows Node 24.22.3 和 WSL2 Ubuntu 24.04 Node 24.5.0 各通过 55 项 Auto 测试。另有 108 项旧版回归通过。试验使用本地测试签名、环回 HTTPS 和隔离的 Win32 桌面，未更新线上 SDK。

| 验收点 | 实测 |
| --- | --- |
| [AI 接入与配置核对](quietshift-auto/AGENTS.md) | 5 项命令行测试覆盖只读查询、独立间隔、签名首包和信任差异、旧桥接包与构建覆盖、Go / Rust / UI 调用线索、无效输入与输出脱敏。命令没有运行被检查的启动代码。源码匹配仅供复核，实际调度还需看宿主测试 |
| 默认频率 | 未覆盖时计划为 3,600,000 毫秒。可控计时器模拟了启动、3,599,999 毫秒与整点边界。Rust 和 Go 实际编译运行，使用 1 秒测试配置核对启动、下一轮、重复事件合并、失败补查和退出。没有连续等待一小时 |
| 断网后补查 | 启动后首次 SDK 请求收到签名被改过的响应，客户端拒绝。随后模拟 7 组断开与重连，每组连续上报 4 次联网，只产生 7 次额外请求。一次 HTTP 503 之后保持离线 1,100 毫秒，下一次恢复后 24 毫秒收到请求。网络事件由宿主注入，另用模拟网卡验证标准启动器的自动检测，未改动系统网卡 |
| 与应用检查隔离 | 4,184 至 6,806 毫秒间，用户关闭了应用检查。服务端只收到 3 次 SDK 请求。1.0.2 未通过探测，1.0.3 接手。原进程 55368、窗口 7866862、20 字草稿和焦点未变。SDK 自动反馈弹窗数为 0 |
| 重启与恢复 | 重新开启应用检查后升级到 v2.0.0，SDK 1.0.4 等待应用试运行结束才接手。关闭服务器后重启，模拟的 SDK 1.0.5 启动失败，恢复到 1.0.4。应用仍在 v2.0.0，用户设置仍为 5 分钟 |
| 用户设置 | Electron 活动窗口只能收到应用设置。Tk 和 Electron 都在应用检查关闭时升级了 SDK，应用恢复检查后才切换版本。模拟 SDK 故障和日志写入失败均未提示用户。独立 Windows 弹窗测试仍会提示应用更新错误，提交操作由测试替代 |
| 交付与兼容 | 两种原生接入示例通过编译。RC2、RC3、RC4、RC5 的工具包、源码和便携目录逐一核验。WinDeck 和 AirPane 仍需各自重新接入并验收 |

```sh
node --test auto/tests/auto.test.cjs auto/tests/diagnostics.test.cjs auto/tests/sdk.test.cjs auto/tests/clock.test.cjs auto/tests/sdk-clock.test.cjs auto/tests/doctor.test.cjs
python -B -X utf8 auto/tests/native.py
python -B -X utf8 auto/tests/sdk_audit.py
```

第三条同时核对 RC4、RC5、RC6 记录，分别拒绝 14、10、12 组改动。Windows 可用下文的 `hosts` 重新运行 `python -B -X utf8 auto/tests/pipeline.py ../hosts ../sdk-clock.json --dual`，再用 `python -B -X utf8 auto/tests/sdk_audit.py --background ../sdk-clock.json` 独立验收。

## RC5 · 用户可调整应用检查间隔

[设置页与接入说明](../docs/checks.md) · [两次实机请求与状态记录](evidence/clock.json)

Windows Node 24.22.3 与 WSL2 Ubuntu 24.04 Node 24.5.0 各通过 42 项 Auto 测试。11 项调度测试涵盖时长边界、随机偏移、退避、断网与恢复、请求合并、读写失败、外部设置变更、SDK 和应用同时启用、项目配置与窗口权限。旧版 108 项回归通过。图形测试使用 Windows 隔离桌面，版本与草稿为测试数据。

| 测试 | 实测 |
| --- | --- |
| [Python/Tk 便笺](../examples/quickstart) | 关闭自动检查后签发 1.0.1，旧窗口保持不变。窗口里改为 1 分钟后自动发现更新，PID 14312 → 57168，草稿、光标和下拉选项保留。关闭后点「立即检查」成功，没有新定时器 |
| 本机 HTTPS | 正式版工作流用两次浅克隆、本地 Git 和测试签名源。收到 503 后改为 30 分钟，下一次排到约 60 分钟后。宿主报告离线时取消排程，连续两次报告联网后仅有一次请求，496 ms 后服务端记录到 304，失败次数归零。这个耗时是一次本机测量，未修改电脑实际网卡 |
| 独立 SDK | 在 2154 至 3534 ms 关闭应用检查，只收到 3 个 SDK 请求。模拟的 1.0.2 健康检查失败，1.0.3 成功接手。窗口 10623620、草稿和进程 40724 保留。恢复默认后应用升级到进程 29460。用户改选 5 分钟，断开服务并重启，SDK 1.0.5 启动失败退回 1.0.4，仍保持 5 分钟 |
| Electron 与 Tk | 暂停应用检查时仅更新 SDK。恢复为 1 分钟后，在旧窗口忙碌时预热。应用交接、离线缓存和重新启动均验证选择保留。Electron 用实际沙箱页面发送设置请求 |
| Rust 与 Go | 编译并运行两种原生桥接示例，验证 1 分钟、无效输入、连续失败、上线、关闭与重置。缓存模式仍验签并拒绝损坏的清单。未改动 WinDeck 或 AirPane |
| Windows 便携版 | 无参数打开 10.42 秒后已完成一次更新并正常退出。另两次测试覆盖持续输入、确认及试运行故障恢复，最终保留 27 字。便携版使用本地快速检查，设置下拉框请看 Python 便笺 |

```sh
node --test auto/tests/auto.test.cjs auto/tests/diagnostics.test.cjs auto/tests/sdk.test.cjs auto/tests/clock.test.cjs
python -B -X utf8 auto/tests/sdk_audit.py
python -B -X utf8 integration/tests/isolate.py node examples/quickstart/run.cjs --self-test
```

第二条分别检查保留的 RC4 记录与本次 RC5 两条记录，并拒绝 14 和 10 个篡改样本。复现这份历史记录时请使用 RC5 源码中的 `pipeline.py` 普通与 `--dual` 测试。将两份 JSON 分别作为 `network` 和 `dual` 字段存成新文件，用 `--clock 新文件` 验证。服务端恢复后仍保留相同网卡地址的情况依赖宿主网络事件或退避重试。

## RC4 · 应用和 SDK 各自更新

[查看双通道实测记录](evidence/sdk.json)。实测使用测试密钥签发模拟后续版本，版本号仅用于测试。两个源通过本机 HTTPS 提供，窗口运行在独立的 Windows 桌面。SDK 测试包在执行应用检查时写入版本，记录中的 `witness` 来自实际执行的模块。

| 测试 | 观察结果 |
| --- | --- |
| 应用保持 v1.0.0 | 篡改 SDK 签名被拒绝。1.0.1 接手，1.0.2 健康检查失败，1.0.3 接手。应用清单摘要保持不变，未请求业务资源。进程 66452、窗口 72159152、焦点和 20 字草稿未变 |
| 两条通道同时更新 | 应用 v2.0.0 试运行时，SDK 1.0.4 等待。应用确认后才切换 SDK，新进程 62868 恢复相同草稿 |
| SDK 能检查更新但完整启动失败 | SDK 1.0.5 热切换后，关闭两个源，下一次启动故意在窗口创建之后抛错。失败窗口及锁被释放，程序用 1.0.4 离线启动，保留应用 v2.0.0 |
| Electron、Python/Tk | 忙碌时先只变更 SDK，窗口进程保持不变。再发布应用 v1.1.0，解除忙碌后核对草稿、反向选区、焦点和位置。新进程分别为 37584、47692，再次启动采用新版 SDK |
| Rust、Go | 实际编译两个调用示例，各自在没有应用响应时更新 SDK。在临时安装目录验证模拟清单及 WinDeck v0.2.11 公开签名清单，拒绝篡改和错误 ID。未修改或替这两个上游项目发布软件 |

Windows Node 24.22.3 与 WSL2 Ubuntu 24.04 Node 24.5.0 各通过 31 项 Auto 测试。覆盖默认关闭、兼容范围、精确锁定、应用与 SDK 密钥隔离、签名与序列、试运行被强制终止、回退与缓存损坏、并发关闭、原生调用、临时 Git 远端发布及重复发布。模拟发布使用本地裸仓库。真实正式版 Release 触发仍需在正式签发时验收。

```sh
node --test auto/tests/auto.test.cjs auto/tests/diagnostics.test.cjs auto/tests/sdk.test.cjs
python -B -X utf8 auto/tests/pipeline.py ../hosts ../dual.json --dual
python -B -X utf8 auto/tests/native.py
python -B -X utf8 auto/tests/sdk_audit.py
```

第二条依赖 Windows 图形桌面、下文的 `hosts` 和隔离测试组件。第三条依赖 Go、Rust 和本地依赖缓存。第四条独立回读记录并拒绝 14 种篡改，可加 `--signed 文件路径` 校验对应版本的官方签名包、版本序号、文件白名单和文件内容。RC4 签名基线包含 49 个运行时文件，共 312,797 字节，SHA-256 为 `8735effb2499c9a70ba2f6eda8767bc7795e3834ef3a43fd776261e8073ba1e1`。参见[SDK 更新指南](../docs/sdk-updates.md)和[维护者步骤](maintainer/README.md)。

## RC3 · 本地诊断与按次反馈

`node --test auto/tests/auto.test.cjs auto/tests/diagnostics.test.cjs` 覆盖三种框架打包、本机发布、损坏的首包、缺失的解释器、初始化或签发错误、手动检查、日志保留和重复抑制。隐私测试把敏感测试串放进路径、异常、附加字段和回调，用固定的公开字段重建 GitHub 正文，核对预览与提交内容一致。提交失败、收据异常和取消都不产生第二次请求。

Windows 可运行 `python -B -X utf8 auto/tests/prompt.py`。测试在独立 Win32 桌面打开真实 WPF 弹窗，使用伪造的应用内容触发启动校验失败。Esc 取消，重新启动不重复提示。关闭和直接回车的外发次数均为 0，确认发送只触发一次模拟 POST，网页方式只触发一次模拟打开操作。外部动作均由测试函数代替，未在真实仓库发帖。未实测 macOS 或 Linux 桌面弹窗。可用 `node auto/quietshift-auto preview` 在本机安全试用。

复测了下文的 HTTPS 故障和试运行崩溃。验签失败时记录 `SIGNATURE`，不采信候选版本。客户端在网络恢复后能完成更新，离线重启保留新版。试运行时终止 2.0，日志记录 `HOST_LOST`、`health` 和 `restored`，原窗口的 27 个字仍在，诊断中未包含便笺文本。图示为[合成故障的 Windows 报告预览](evidence/diagnostics.png)。

## RC2 · 原始桌面交接记录

测的是同一款正在使用的应用，开发者发布后，用户是否能在原位置接着写。未使用外部 GitHub 账号或真实用户数据。下列耗时来自本机单次测试，无法推算公网发布时间。

## 三条实际路径

| 场景 | 操作和判定 | 实测 |
| --- | --- | --- |
| [持续输入](evidence/success.json) | 用户在发现新版、验签和预热时继续输入，确认新窗口隐藏。停笔后观察进程、窗口坐标、输入焦点和全文 | PID 51360 → 7912。交接前后 25 字、光标和位置一致，字数统计开始工作，继续写到 27 字。进入 switching 到 observing 为 20 ms |
| [试运行崩溃](evidence/rollback.json) | 切到 2.0 后再输入两个字，等状态到达监督进程，强制结束新版进程 | PID 21344 → 36220 → 21344。恢复原 HWND 和全部 27 字。提取状态 recovering 到 idle 为 102 ms。失败版没有再次启动 |
| [从发版到收到更新](evidence/pipeline.json) | 两个正式标签，两次独立浅克隆。输入模拟的 GitHub 事件，运行工作流相同的签发命令，正常推送到本地裸 Git 仓库。用本机 HTTPS 直接提供分支中读取的资源 | PID 34856 → 15200。先返回篡改过的签名，客户端拒绝，未请求任何资源，原版保持可写。恢复正确响应后自动获取，22 字全文和光标相同。停止服务后重新打开，PID 39796 仍为 2.0 |

最后一项实测中，客户端复用 273,918 字节，下载 16 个资源块合计 7,326,210 字节，共还原 7,600,128 字节的 Windows 程序。数字不含清单、响应头和 TLS。两版都是独立编译的 Tauri 程序。

便携演示启动 7 秒后提供内置的签名新版，每 350 ms 自动检查，约 1.1 秒无输入后才交接，试运行 1.4 秒。原始启动器无参数实测约 10 秒完成，位置不变并正常退出。自动化状态测试把发布时间缩为 2.1 秒，HTTPS 测试使用 300 ms 轮询。正式客户端启动即检查，之后默认每 15 分钟检查。上述测试都没调用手动检查接口。

这里只保留用户最后一次已上报的状态。试运行成功后旧进程会退出。崩溃回退不能撤销已提交的数据库事务。交接需要应用配合，可能有短暂的只读期。没有测试所有物理键盘和输入法。

## 测试范围

- Windows x64，Node 24.22.3、Python 3.14.2、Rust 1.93.1、Tauri 2.13.0、WebView2。使用隔离的 Win32 桌面，检查实际 HWND、GUI 线程焦点和物理边界。输入通过受测窗口的 WM_CHAR 发送。两张 PNG 是实际便笺窗口截图。预热后的切换是新进程接手。
- Electron 44.8.0 的折页和 Python/Tk 8.6.15 的织笺各接入 Auto，使用本地签名目录自动从 v1.0.0 切到 v1.1.0。两者在忙碌时保持旧版，解除后验证草稿、反向选区、焦点、边界和新进程。Electron 同时验证滚动和功能变化。
- Windows 与 WSL2 Ubuntu 24.04 各通过 8 项 Node 测试，覆盖三类程序签发、初始化、版本顺序、仓库识别、重复执行、竞争发布和保护无关分支。actionlint 1.7.7 检查了三种生成的工作流。两项 Actions 都固定到具体提交。仅本地模拟了正式 Release 事件，未验证 GitHub 托管执行环境、仓库写权限、Raw CDN 缓存和多地区网络。未测试 macOS GUI。
- 旧版 108 项回归、31 项 Studio、8 项 RC1 测试和原 RC1 发布包核验通过。Studio、旧应用和历史发布包仍可独立使用。

## 复现

在源码包的 QuietShift 目录执行。开发工具可脱离项目安装，无 npm 依赖。源代码检查和打包使用 Python 3.11+ 及 cryptography。

```sh
node --test auto/tests/auto.test.cjs auto/tests/diagnostics.test.cjs
python -B -X utf8 auto/deps.py
```

`archive` 输出使用 `1.2.0` 文件名。用同批次 Windows 解压目录验证或重建。原始 1.1.0、1.0.0 和本地 1.0.0+native.1 ZIP 使用固定摘要独立验证。解压同版 Windows 包到 `dist/QuietShift-Auto-win-x64`，或对下面的 inspect 和 verify 添加 `--app <解压后的应用目录>`。inspect 检查两个 Ed25519 签名、应用 ID、版本、资源散列、实际 x64 程序、运行时、启动器及测试记录。verify 还需要把三个 ZIP 和 SHA256SUMS 清单放在 dist 下，或使用 `--out` 指定位置。archive 可向空目录重建本版交付物。若同名文件夹已存在，请保持原样，用 `--app` 指向新解压的副本。原 RC2、RC3、RC4、RC5、RC6 和 RC7 演示保留独立的 ZIP 摘要和安装文件核验。

```sh
python -B -X utf8 auto/release.py inspect
python -B -X utf8 auto/release.py verify
python -B -X utf8 integration/tests/isolate.py python -B -X utf8 auto/tests/exe.py dist/QuietShift-Auto-win-x64/自动更新演示.exe
```

要自行编译晴笺，使用有 Windows SDK、MSVC、Rust 和 Cargo 锁定依赖缓存的 Windows x64 环境。`hosts` 解出固定版本的 QuietShift Tauri 适配器，在临时目录编译，输出目录须为新路径。`bundle` 从已核验的 Windows 包获取 Node 和许可，生成一次性 Ed25519 密钥签发两个版本，随包只保留公钥。每次新签发的签名不同。发行核验针对本次交付的程序散列。

```sh
python -B -X utf8 auto/demo.py hosts --target ../cargo-output --hosts ../hosts
python -B -X utf8 auto/demo.py bundle --hosts ../hosts --runtime dist/QuietShift-Auto-win-x64 --out ../experience
python -B -X utf8 auto/tests/pipeline.py ../hosts ../transport.json
```

状态测试经 `integration/tests/isolate.py` 启动 `node auto/tests/notes.cjs <应用目录> <完整的python.exe路径> <报告路径> success`。可把 success 改成 crash 或 photo，截图还需要 pywin32 和 Pillow。跨框架测试经同一隔离脚本启动 `node auto/tests/other.cjs`，通过 `QS_ELECTRON` 和 `QS_PYTHON` 指向已安装的受信运行时。一次只运行一组 GUI 测试。

项目根目录的快捷方式仅供当前电脑使用。单独复制到根目录的启动器曾在隔离桌面返回 `0xc0000142`，具体原因未定位，已移除多余副本。现在用 Windows 快捷方式指向经过无参数验证的便携入口。移动项目后请直接打开便携包中的 EXE，或在根目录没有同名快捷方式时执行 `python auto/shortcut.py --create`。不要把 EXE 单独取出。程序未做 Windows Authenticode 签名。
