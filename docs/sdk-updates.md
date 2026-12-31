# 应用不发版，怎样让用户用上新版 QuietShift

从 Auto 1.0.0-rc.4 起，接入方可以在安装包中**主动开启** SDK 独立更新。开启后，项目 A 可以一直停留在 v1.0.0，继续获得兼容的 QuietShift 更新。用户无需打开 Studio，也不用给 GitHub 授权。启用前请先看[信任范围](#信任范围)。

| 你的软件怎样启动 | 接入入口 |
| --- | --- |
| 快捷方式或自有启动器运行 Auto 的 `start.cjs` 或 `openAuto` | 按下文刷新一次安装包 |
| 自己写的 Rust、Go 等更新器读取 `latest.qsu`，没有运行 Auto | [原生接入指南与两个项目的迁移清单](../auto/native/README.md) |
| 只在构建机用 QuietShift 签发文件 | 先选择前面一种方式把运行时装进客户端。单改构建脚本不会更新用户电脑 |

## 1.1.0 怎样交付

官方 `auto-v1.qsu` 保留 API 1 和原公钥。对照 [49 个运行时文件](../auto/maintainer/runtime-files.json)，本版只更新 `package.json` 的版本号。此次新增的双清单签发、原生事务和检查功能按下表交付。

| 改动 | 交付路径 |
| --- | --- |
| 兼容的 SDK 运行时改进 | 维护者签发正式 SDK 后，已授权的引导器自动检查、验签和试用 |
| 双清单签发、Doctor 与发布端校验 | 升级开发机和 CI 工具，在隔离分支核对后继续应用原发布流程 |
| 新增的离线组件桥、Go 或 Rust 监督器、机器组件适配器 | 重新打包并发布**应用**。普通 EXE 可通过原地址升级。固定授权入口、受保护服务仍走受信安装流程 |

从 `latest.qsu` 转向 [双清单](../auto/native/portable.md) 无需更改应用更新地址或给用户增加 SDK 选项。`components verify --stdin` 只复核应用组件，不触发 SDK 网络检查。`doctor --host` 的 `NATIVE_PLAN` 仅表示找到了计划调用，需另验 SDK 在关闭应用检查后仍照常运转。[诊断级别与复核步骤](doctor.md)

## 从 RC4 至 RC7 或 1.0.0 升级到 1.1.0

先核对已安装的引导器。SDK 的授权策略以**内置版本**为基准，应用自己的版本检查周期和用户选择保持不变。

| 现有 SDK 策略 | 收到签名版 1.1.0 时的行为 |
| --- | --- |
| `compatible` | 验证后试用，应用保持原版本。若通道暂时不可用，继续运行可用版本 |
| `patch` 且内置为 1.0 系列 | 不跨到 1.1。要升级可由开发者审查后重新交付引导器和策略 |
| 精确锁定 | 只接受指定版本。锁在 1.0.0 的项目继续使用原版本 |
| `off` 或未配置 | 不自动更新 SDK |

在安装目录执行 `node start.cjs sdk`。旧安装的 `bundled` 仍显示原内置版本，`current` 为 `1.1.0` 表示外部运行时已确认。新安装如果 `bundled` 已是 `1.1.0`，`current` 为空属于正常情况。只在构建机使用 QuietShift 的项目需要更新本地和 CI 的工具副本。固定入口和原生程序仍须按应用原有签名渠道交付。

## 交给编程助手检查

将 [AGENTS.md](../auto/quietshift-auto/AGENTS.md) 随 `quietshift-auto` 一起保留。在应用的根说明文件放一行提示，如“涉及更新、签发或检查频率，先读 `vendor/quietshift-auto/AGENTS.md`，在本目录执行 `node vendor/quietshift-auto doctor`”。路径改为实际的工具位置。这一步让下次维护项目的助手能找到配置。

要验收**当前应用的安装包**，在应用根目录用可信的同版工具执行 `node quietshift-auto doctor --installed ../new-install --expect bundle`。原生桥接包改用 `--expect bridge`。可重复加 `--host 相对路径` 以检查自有启动代码和设置页中的旧计时器。分别查看 `project.sdk`、`installed.sdk` 和 `host`，即使前两项相同，也要核实真正执行计划的进程。

## 已接入的标准 Auto 应用

1. 备份当前安装包与配置。把 [quietshift-auto](../auto/quietshift-auto) 整个目录更新到 RC6 或更新的兼容版本。保留项目根目录的 `quietshift.auto.json`、`quietshift.project.json`、应用公私钥、原有构建步骤及交接代码。若维护过本地补丁，先对比并移植。不要对已接入的项目重跑 `init`。
2. 在**应用仓库根目录**运行下面的命令。用你准备发给用户的实际应用版本替换 `v1.2.3`，输出目录应是全新路径。如应用私钥存放在其他路径，继续给 `bundle` 传 `--key` 或使用原来的受保护签名环境。

```sh
node quietshift-auto sdk compatible
node quietshift-auto sdk status
node quietshift-auto bundle v1.2.3 ../my-app-install
```

3. 把生成的整个目录、可信 Node.js 24.5+ 和原有应用依赖交给原安装器。确认入口指向这份 `start.cjs`。通过原有可信安装渠道让已安装用户更新一次，保留原用户数据。只向应用的 `quietshift-updates` 分支发新版，旧启动器仍会留在用户电脑上。
4. 应用运行时执行 `node ../my-app-install/start.cjs sdk`，查看策略与磁盘记录。关闭应用后可运行 `node ../my-app-install/start.cjs sdk check` 做一次独立联网验收，再重新打开应用。同一时刻由一个进程管理该缓存，运行中的标准启动器会自己检查。

全新项目可在[首次接入](getting-started.md)的 `init` 命令末尾加 `--sdk compatible`。不传时沿用默认关闭。首次安装后，两条发布流程分开运行。

| 谁发布 | 客户端检查什么 | 生效时间 |
| --- | --- | --- |
| 应用作者 | 你自己的 `quietshift-updates/latest.qsu` 和资源块，使用你的应用公钥 | 启动后检查，默认间隔 15 分钟加少量延迟。RC5 起可[独立调节](checks.md)。窗口空闲时按原协议交接 |
| QuietShift 维护者 | [官方 SDK 通道](https://github.com/Hukerr/QuietShift/tree/quietshift-sdk)，独立的 `auto-v1.qsu` 和公钥 | 启动时检查，默认每小时再查，监测到恢复联网时补查。更新检查逻辑在安全空档接手，完整的宿主适配器和诊断模块在下次正常启动时加载 |

两者都可能受网络和 GitHub CDN 缓存影响。普通代码推送、标签或预发布不会向已安装客户端推送 SDK。RC4 是通道最初的验签基线，1.0.0 是首个正式版本。安装的版本更新时，较旧的包不会生效。`current` 为空通常表示客户端在使用随安装包交付的版本。

## 开发者设置 SDK 检查频率

RC6 把 SDK 检查放在启动器后台。**打开 `compatible` 或 `patch` 就会使用默认的 1 小时**。普通用户没有 SDK 间隔选项。应用的 `checksUI`、`checks.json`、`app.checks` 和手动检查按钮均只管理应用版本。即使用户选择关闭应用自动检查，SDK 仍会按开发者配置运行。

| 在应用源码根目录执行 | 作用 |
| --- | --- |
| `node quietshift-auto sdk interval` | 查看开发者配置及对应毫秒数 |
| `node quietshift-auto sdk interval 30m` | 将 `quietshift.auto.json` 的 `sdkInterval` 写为 `"30m"` |
| `node quietshift-auto sdk interval default` | 删除自定义值，恢复 1 小时 |
| `node quietshift-auto sdk off` | 完全关闭 SDK 自更新，使用随安装包交付的版本 |

新项目可给 `init` 加 `--sdk compatible --sdk-interval 30m`。只设置间隔不会授权下载。时长为 1 秒至 168 小时的正整数，单位 `s`、`m`、`h`，例如 `30s`、`5m` 和 `2h`。秒级仅建议用于测试。标准启动器读取顺序为受信的 `openAuto(root, {sdkInterval: '30m'})` 参数、安装配置、内置默认值。旧版 JS 毫秒参数仍支持 100 至 2147483647 的整数。设置文件只接受带单位的字符串。

**交付一次新引导器。** 配置随 `bundle` 或 `bridge` 打包。旧引导器的定时逻辑不会被在线 SDK 包替换。仅更改开发者工作区无法改变已安装客户端。配置来自本机可信安装目录，有文件访问权的人可以查看它。不要把它转发到设置页、前端 IPC、用户偏好或用户导出的配置文件。

### 启动、断网与回退

- 应用窗口可用后异步检查一次，完成后等待设定时长再检查。启动时若检测到离线，首次请求推迟到联网。手动检查和自动检查重叠时共用一次请求。
- 对远程 HTTPS 地址，标准 Auto 每 10 秒读取本机非环回网卡地址，无需访问第三方探测站。检测到离线后暂停。恢复时立即补查一次。若上次请求失败，更换地址也会触发补查。网卡没变时，代理或上游网络恢复可能要等到下一轮。环回地址和本地文件不依赖外部网络。
- 宿主有更准确的系统事件时，离线调用 `app.sdk?.setOnline(false)`，联网调用 `app.sdk?.setOnline(true)`。`null` 恢复网卡检测。连续多次联网通知只补查一次。如果恢复时已有检查在进行，成功就沿用结果，失败再补查。只在受信启动代码里调用。应用的 `app.checks.setOnline` 单独管理。
- 缺少网络、签名错误、间隔配置损坏或新版探测失败时，保留可用版本，必要时退回内置版本。SDK 故障只做本地诊断，不弹出反馈框。已验签的候选等待应用空闲时每 500 毫秒在本机重试，不重复下载。
- 原生宿主使用 [Rust 或 Go 后台接口](../auto/native/README.md)。宿主负责传入网络事件并移除原来的定时器。除了代码和安装包，还要检查页面是否曾自行显示 SDK 检查频率。

## 版本控制

`node quietshift-auto sdk <策略>` 写入**当前项目**的 `quietshift.auto.json`。通过你的安装渠道分发策略。已安装的应用不会读取开发者电脑上的配置。标准 API 也可在受信的本地启动代码中传 `sdk` 覆盖选项。

| 策略 | 含义 |
| --- | --- |
| `compatible` | 接收相同主版本、引导器接口兼容、当前 Node 可运行的更高正式版 |
| `patch` | 限定主次版本，例如内置 1.0.x 只接收 1.0 系列正式版 |
| `1.1.1` 等完整版本号 | 只接受该版本。示例号不保证已经发布。不能指定更旧的内置版本或跨主版本 |
| `off` | 禁用该通道，直接运行随安装包交付的 SDK。应用更新继续工作 |

通道只给出最新包。指定版本时优先使用可用的本地已验签副本，不会从历史记录中查找、降级下载或放宽限制。已经隔离的版本需等更高版本修复。要长期锁定某个精确版本，建议将它随安装包交付并使用 `off`。跨主版本、改变引导协议或换公钥需要开发者审查并重新交付启动器。

## 验收与排错

- `node start.cjs sdk` 只读安装策略和磁盘缓存。`bundled` 是内置版，`current` 是已确认的外部版本，`pending` 是候选，`previous` 是上一个可恢复版本，`blocked` 是最近被隔离的版本，`high` 是已记录的最高版本。离线策略或禁用时以实际生效版本为准。
- 使用 JS API 可通过 `app.sdk?.status()` 读到 `active` 与 `host`。前者负责应用更新通道，后者是当前桌面宿主所用的 SDK。两者暂时不同时无需重启用户的窗口。`await app.sdk?.check()` 可提前检查。未启用或退回纯内置路径时 `app.sdk` 可能不存在。
- 本机故障写入 [诊断日志](diagnostics.md)。SDK 后台失败不会弹出反馈窗口，不会自动提交到 GitHub。离线时保留可用版本，正常的应用更新签名、下载、试运行仍按原规则处理。
- 复测可运行 `node --test auto/tests/sdk.test.cjs auto/tests/sdk-clock.test.cjs`。[实机记录](../auto/VALIDATION.md)包含程序版本一直不变时 SDK 独立接手、损坏签名、版本隔离与离线恢复。

## 信任范围

启用意味着授权 QuietShift 维护者在当前用户身份下更新并运行代码。安装端固定 [公钥与 HTTPS 地址](../auto/quietshift-auto/bootstrap/trust.json)。两条通道各自验签。应用的签名密钥和清单不能改变 SDK 的下载地址和信任公钥。客户端不带 GitHub 令牌，请求会把网络地址等常规连接信息暴露给托管方。对供应链有单独审计要求时，可保留 `off`。

每次加载前验证 Ed25519 签名、组件名、版本、接口、文件列表和 Node 版本。客户端写入试运行标记后再启动独立进程探测。探测、接管或启动失败时尝试回到上一版，必要时用内置 SDK。试运行中断后下次启动跳过该版本。应用正在下载、排队或试运行时，标准通道等待空档再切换。健康检查无法发现所有后续逻辑错误，正式版本有缺陷时应停止扩大分发并签发更高版本修复。

固定验签入口、内置信任配置、承载它的 Node、系统依赖和 CI 工具继续由原安装与维护渠道管理。应用的可替换启动器和私有运行时可以纳入[原生多组件更新](../auto/native/components.md)。标准组件模式保持独立 SDK 计划，下载的兼容桌面引擎在下次启动时加载。官方 SDK 不替换本机授权程序、组件事务管理器或应用自己的项目签名。更新包具备代码执行权限，签名不能替代审计或沙箱。勿以管理员或系统服务身份启动。详见[安全说明](../SECURITY.md)与[维护者签发步骤](../auto/maintainer/README.md)。
