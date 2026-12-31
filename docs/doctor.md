# 在不启动应用的情况下核对 QuietShift

从**应用仓库根目录**执行。先读 [接入助手手册](../auto/quietshift-auto/AGENTS.md)。这里用 `quietshift-auto` 表示当前开发工具目录，已有项目可换成它所在的绝对路径。请在与目标平台、架构一致的环境核验。

使用 v1.1.0 及以上开发工具可获得 `--manifest`、`--latest`、`--adapter`、`--probe` 和分级结果。v1.0.0 工具包只有早期检查项。客户端 `start.cjs` 不提供 Doctor。开发工具读取指定文件，不联网、不执行目标代码，不登记服务，不尝试提权。

## 1　先看项目与实际产物

```sh
node quietshift-auto doctor
node quietshift-auto doctor --installed ../qs-bridge --expect bridge
node quietshift-auto doctor --installed ../installed-app --expect components
```

后两条按产物选一条。只有内嵌桥接程序的便携应用先**从已验签 EXE 提取桥**，再查 `bridge`。含 `component-base.qsu` 的目录查 `components`，单宿主目录查 `bundle`。源代码目录和解压后的安装目录不可互换。

- 比较 `project` 和 `installed` 下的 `sdk.policy`、`sdk.intervalMs`、`application.intervalMs`、`layout` 等字段。关闭 SDK 时配置中仍有默认间隔。实际执行 `native --sdk-plan` 时的禁用计划是 `enabled:false`、`intervalMs:0`。
- 1.2.0 工具的 `project.tools` 展示[构建策略](build-updates.md)。配置有误时检查 `TOOLS_POLICY`。由新版签名模板构建时，Doctor 用本机已确认的当前或上一份归档复核，输出 `installed.signedTools`。缺少验签证据或版本不符会报告 `TOOL_VERSION`，运行时字节不匹配会报告 `SDK_FILES`。用构建时相同用户与项目核对。
- 1.2.0 工具的 `LEGACY_VERIFIER` 表示识别到 1.0.0 或 1.1.0 原有组件文件组合，版本差异仍会产生 `TOOL_VERSION` 错误。1.0.0 尚不支持 `components verify --stdin`，1.1.0 支持本地验证。混装或修改过的文件须排查 `COMPONENTS`。Doctor 只比对必要文件，完整构建锁仍由项目维护。
- `gatePinned:true` 表示已按安装策略核对门程序固定路径与摘要。`requiresMachineAdapter:true` 表示需要受信实现。使用已有的合规管理端时可以没有内置门程序。前两项都无法直接证明机器上的服务、ACL 和故障恢复正常。

## 2　检查宿主代码里的时钟和界面

```sh
node tools/quietshift-auto doctor --host internal/updater/sdk.go --host internal/qsbridge/sdk.go --host internal/hub/assets/app.js --host internal/hub/assets/index.html
```

只传入项目内的普通 UTF-8 文件，最多 32 个，每个最多 2 MiB。每个 `host[].argument` 对应从 1 开始的参数序号。`signals` 保留原有的代码和首个行号，`timers` 是检测到的 SDK 计时调用行。`findings` 记录证据来源与级别，不回显源码、URL 或私钥。

| 级别 | 可以得出的结论 |
| --- | --- |
| Error | 配置、参数、签名、安装文件或回执存在明确错误，退出码 1。先处理 `errors` |
| Warning | 有较强的源码迹象或缺少声明。查真实调用链或安装方式，单独出现时不改变退出码 |
| Info | 发现可供核对的位置、测试文件、能力声明或未提供的证据 |
| Passed | 仅该项检查通过。例如找到了计划调用、配置可解析或两份签名有效 |

应用的 `checkChoices`、`<option value="6h">6 小时</option>` 和纯应用检查计时器都可以保留。工具先排除识别到的测试与注释，再结合函数、变量、附近定时调用和回调名称判断。静态扫描采用有限上下文和行长上限，无法推断条件编译、动态绑定、所有跨文件调用或运行次数。即使显示 `Passed`，还要分别实测关闭应用自动检查、启动、离线、重连和退出。

| 代码 | 如何复核 |
| --- | --- |
| `SIX_HOUR_LITERAL` | 查是否把六小时传给 SDK 任务或写入 SDK 相关变量。邻近线索不足时仅供复核。保留用户的应用检查选项 |
| `SDK_GATED_BY_APP` | 检查关闭应用自动检查的分支是否提前终止 SDK 任务 |
| `DUPLICATE_SDK_TIMER` | 查同一运行时内是否既有 `WatchSDK` 又有旧循环，注意互斥平台文件和不同入口 |
| `SDK_PER_APP_CHECK` | 查应用每次检查是否额外刷新 SDK。使用 `InspectCached` 或 `inspect_cached`，刷新交给独立的计划 |
| `INTERVAL_TEXT`、`SDK_UI_STATE` | 复核前端控件、文案和消息，删除面向用户的 SDK 周期、进度、日志或状态。保留必要的系统授权 |
| `NATIVE_PLAN`、`CACHE_ONLY`、`SDK_REFRESH` | 找到计划、缓存检查或刷新调用点。再核对是否串行访问、间隔单位和重连补查 |
| `INTERVAL_OVERRIDE`、`BUNDLED_PIN` | 检查构建覆盖值、宿主版本常量和内置文件锁是否匹配 |

## 3　核对发布的两个指针和运行回执

先从同一提交获取两份原始文件，不要用两个不同 CDN 缓存时刻的文件判断发布内容。便携模式运行第一条，带探针的项目可以再运行第二条。

```sh
node quietshift-auto doctor --manifest ../feed/components.qsu --latest ../feed/latest.qsu
node quietshift-auto doctor --manifest ../feed/components.qsu --adapter ./adapter.json --probe ../lab/observed.json
```

`--manifest` 可单独用。缺省时若 `--installed` 指向带组件种子的安装目录，则使用该目录的 `component-base.qsu`。独立的 `legacyBridge` 发布保留旧宿主，两份清单允许不同，**不要传 `--latest` 做同映像校验**。

| `source` | 实际检查内容 |
| --- | --- |
| `static` | 验配置、指定的清单与授权签名、依赖、平台，核对双清单的主程序版本和有序文件描述符。线上清单的文件字节还要另验 |
| `source` | 检查指定源码中的调度与前端线索 |
| `declaration` | 项目自行描述它实现了什么。`ADAPTER_DECLARED` 仅为 Info |
| `runtime-probe` | 将提供的回执数据与已验证的清单核对，无法证明数据来自可信进程 |
| `system` | 指出实际系统验收义务。静态命令始终保留 `native.osVerified:false` |

声明可以从 [adapter.json](../auto/native/examples/adapter.json) 开始。`kind` 选择 `custom` 或 `fixed-gate`。布尔值 `acl`、`authorization`、`receipts`、`health`、`rollback`、`services` 只能根据已经接入的代码填写。`NO_DECLARED_*` 说明相应能力未声明，`ADAPTER_UNVERIFIED` 表示没有声明。`MISSING_GATE` 表示声明使用固定门程序，但所查安装目录缺少相应固定策略。不要把所有值填为真来消除提示。

实际探针在受信测试环境内运行。Go 通过 `set.ProbeJSON(observed)` 导出 `quietshift/native-probe/1`，包含 `id`、`target`、整份签名清单的 `digest` 及 `observed` 数组。每条回执包含 `id`、`role`、`version`（如 `v1.5.2`）、首文件 `sha256` 和布尔值 `healthy`。至少提供实际主程序、所有启动角色和机器组件。请从已认证进程或管理端测量版本与摘要，不要把清单内容当成观测值。服务可先用 [Windows 只读探针](../auto/native/acl/process_windows.go) 复核独立进程服务及活动映像，再做业务协议健康检查。

- `SIGNED_MANIFEST` 为 Error 时先查应用 ID、公钥、平台、依赖和签名。传入双指针时还需核对两份清单是否同版同映像。`SIGNED_PAIR` 通过仅说明签名描述符匹配。
- `PROBE_BINDING` 表示回执属于其他应用、平台或清单。`PROBE_INPUT` / `MISSING_RECEIPT` 表示格式、重复或缺项。缺少探针会提示 `NO_LIVE_RECEIPTS`。
- `PROTECTED_VERSION` 或 `LAUNCHER_VERSION` 表示实际受保护组件或启动器版本不符。`LIVE_DEPENDENCY` 表示实测版本低于某个声明的最低依赖。`COMPONENT_DIGEST`、`COMPONENT_ROLE`、`APP_VERSION`、`COMPONENT_UNHEALTHY` 分别核查文件、角色、应用版本和健康状态。保留旧组合，先恢复对应组件，再确认新版本。
- `OBSERVATIONS_MATCH` 只表示所提供的观测匹配。真实系统需要另验 ACL、UAC 取消和重试、服务故障回退、断电恢复、旧用户数据和授权。记录应用版本、提交、签名结果和脱敏测试结论，勿上传用户配置或未脱敏日志。

[双清单迁移](../auto/native/portable.md) · [应用检查](checks.md) · [SDK 独立检查](sdk-updates.md) · [发布与回退](releasing.md)
