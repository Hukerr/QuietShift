# 原生多组件更新与旧版迁移

适用 QuietShift Auto 1.0.0 源码，Windows 和 Linux 原生应用，项目类型 `tauri`。现有项目可以继续只发单个宿主。需要连同启动器、管理程序或依赖一起更新时，按本文增加一套**完整的可启动版本**。客户端保留上一套，整套通过检查后才确认。

[WinDeck 迁移步骤](#windeck-迁移步骤) · [签发和首次安装](#签发和首次安装) · [运行与恢复](#运行与恢复) · [验收清单](#验收清单) · [测试依据](../VALIDATION.md)

## 先判断旧端能运行什么

| 旧客户端能启动的程序 | 新版交付方式 |
| --- | --- |
| 同一 EXE 同时是新主程序、旧协议升级目标，可选兼任管理组件 | 选择 [便携版双清单](portable.md)。`portable.legacy: true` 将单入口投影到旧清单，`sameImage` 引用同版角色。不需要独立安装包 |
| 旧入口只能运行迁移宿主，完整程序需单独安装 | 保留下文的 `legacyBridge` 和 `migration`。只有桥接标签推进两份指针，之后只推进组件通道 |
| 没有旧端或已经由固定入口读取完整集合 | 只签发 `components.qsu`，保留原有老用户仍需要的资源 |

两种迁移策略互斥。便携签发不赋予管理员权限。首次需要受保护路径或服务的程序仍需具备合规的本机授权入口。签名、角色和权限不随 EXE 合并而省略。

## 先判断谁能更新

| 变更 | 用户会遇到什么 | 接入方要做什么 |
| --- | --- | --- |
| 普通宿主、可替换的 launcher / supervisor / bootstrap、私有运行时、资源、DLL | 自动下载，空闲时交接。允许两个版本并存时可保持窗口状态 | 入口按同一份签名清单选择文件。所有需要的文件都列入本版 |
| 更新管理员执行器或服务程序 | 已有相同受保护文件时复用。新增或改变时，默认一次请求 Windows UAC 或 Linux polkit 授权 | 由安装器部署固定授权程序，限制机器目录 ACL，保留操作本身的授权 |
| 已在运行的独占服务、占用中的驱动或系统运行时 | 可能需要等待、短暂停机、维护窗口或重启 | 应用实现受信服务切换和补偿。需要重启的依赖交给平台安装器 |
| 原快捷方式、最小验签入口、固定授权程序、信任根、系统注册、承载入口自身的 Node | 旧入口若不支持委派，需要一次可信安装。可自动获取并请求授权 | 提供原渠道认可的迁移程序，保留原安装日志、恢复入口和数据 |
| QuietShift 官方兼容 SDK | 已授权时独立在后台检查，不给用户增加 SDK 设置 | 沿用开发者的 `sdk`、`sdkInterval` 和原信任。固定组件管理器与官方 SDK 分开维护 |

小型固定入口负责选版本、恢复和持有授权边界。让常改的启动逻辑成为可替换的普通用户程序。**切换使用新目录和新进程**，旧文件仍可供旧进程、未完成工作和回退使用。别用安装目录某个 EXE 的属性推断当前活动版本。若必须升级这个固定文件，走迁移安装流程。

## WinDeck 迁移步骤

### 为什么会报错

在 WinDeck v0.2.10（`3a74752`）和 v0.2.14（`6e94cd8`）中，`src-tauri/src/quietshift/image.rs` 只认 `win32-x64` 的单文件 `windeck.exe`。旧版 Auto 能分发应用内资源，WinDeck 对入口又做了单文件限制。旧协议没有同步替换已安装的父进程和管理员程序的约定。

- `src-tauri/src/quietshift/mod.rs` 的 `entry()` 在托管模式返回安装目录里的父程序。`src-tauri/src/elevation/client.rs` 用这个路径请求 `runas` 并传 `--elevated-worker`。`main.rs` 在同一个 EXE 中分派管理角色。
- `src-tauri/src/elevation/mod.rs` 从 v0.2.12（`9209bce`）起才有 `Streaming`。旧父程序派生的管理进程不能反序列化新指令，因而出现 ``malformed request: unknown variant `streaming` ``。v0.2.14 的 `src-tauri/src/streaming/mod.rs` 已增加入口版本检查，能提示不兼容，不能替换旧程序。
- `quietshift/platform.rs` 还核对管道所有者、受信父程序、缓存范围、程序签名和 PE 版本。**不要把提权路径改为下载目录的 `current_exe()`，不要去掉父进程验证。** SDK 自更新同样没有权限改写 WinDeck 的机器安装。

### 推荐的一次迁移

以下用 `v0.2.15` 举例。实际选未发布且高于所有已签发版本的正式标签。先在测试信任域完成验收。

1. **分离固定入口和业务逻辑。** 受信安装目录保留小型 Rust 父进程，维持管道所有权、窗口/托盘和单实例控制。普通宿主、可替换监督逻辑和管理员 worker 独立构建。安装器交付组件目录、固定验签入口、可信 Node 及其许可、项目证书、机器授权程序和恢复路径。让 Rust 父进程统一选组。若改变缓存位置，同步更新 `platform::parent` 的受信目录约束并复测所有者校验，绝不只靠环境变量识别进程。
2. **让旧用户收到桥接版。** 保留 `local.windeck.desktop`、原密钥及 HTTPS 地址。旧通道只发一份能独立运行且保持原管道协议的签名宿主。它需满足旧版 `windeck.exe` 的 PE 版本、项目签名、大小、禁用列表和交接检查，且能在旧 worker 下继续提供原功能。旧父程序不会读取 `components.qsu`。桥接版自身带上 [migration.rs](migration.rs)，所以更早、没有 Node 的安装也能获取完整安装包。
3. **下载并迁移。** 桥接版沿用用户的更新许可和应用检查计划。调用 `migration::migrate`，最低序号取当前已验证宿主与原生防降级记录的较大值。只下载签名指定的 `migration` 文件，先验证 WinDeck 发布者、程序版本和禁用列表。确认空闲、备份并交接到独立安装器，按原安装路径升级。安装器必须能等待旧父进程和 worker 退出，必要时用独立引导进程接手，避免同步等待正在被替换的调用者。用持久的完成记录和重启后的核验收尾。失败仍可从原入口启动。仅在确认新入口可用后标为已迁移。
4. **将管理员请求绑定到同一版本。** 在受信父进程中保存当前运行宿主对应的集合和 IPC 身份。每次调用 `--elevated-worker` 前用 [admin.rs](admin.rs) 的 `verified_admin` 从受保护的安装根目录推导路径。为串流传 `"worker"` 与 `[0,2,12]`，回调核对 PE 版本、WinDeck 证书、禁用列表和所需能力。保持管道 ACL、SID、父 PID、一次性令牌、TTL、指令白名单、UAC 和用户针对具体操作的确认。不要让 WebView 指定 EXE、集合、签名公钥或版本下限。试用期间延后不可逆操作，已有管理员会话结束后再交接。
5. **复用现有 Rust 交接。** 在 `quietshift/supervisor.rs` 用 [components.rs](components.rs) 接收候选集合，保留原生签名、版本高水位、窗口快照二次确认、SQLite 在线备份、小米账号安全交接及故障恢复。验证新程序、管理接口和服务实测可用后才确认。不要启动第二套 Tauri 窗口监督器。用户应用检查频率、授权和开发者 SDK 后台计划各按原路径保留。
6. **保留真实发布流程。** 当前签名工作站使用 `scripts/project-release.cjs`，另有 `scripts/quietshift-release.cjs`。继续核实提交、制品 ID、Defender、项目证书、安装器、附件和本地扫描摘要。旧脚本只提取 `windeck.exe` 并检查 `latest.qsu`，需改成下面的双清单流程。同步更新 `scripts/quietshift-bridge.cjs`、资源锁、内置摘要和安装脚本。

WinDeck 使用项目内固定的证书，Windows 可能不把它视作系统可信发布者。沿用 `quietshift/publisher.rs` 的独立验证和项目签名策略。不要将证书写入系统根存储，也不要用“允许所有签名”的回调。下文内置的 Windows 安装器适配器要求系统信任，不能直接代替这套验证。

## 签发和首次安装

在应用项目根目录运行。已有项目跳过 `init`，保留 `quietshift.project.json`、`quietshift.auto.json`、应用身份、源、签名方式和本地补丁。Windows、Linux 需要分别在相应架构上构建，使用独立发布源。旧项目若用 `vendor/quietshift-auto`，按实际路径替换命令。

### 一份使用独立迁移宿主的清单

在两份现有配置旁新建 `quietshift.components.json`。下例假定原入口是 `windeck.exe`，原 `files` 只有这一项。文件名只用于演示拆分后的布局，当前 WinDeck 尚未交付这些文件。

```json
{
  "format": "quietshift/components/1",
  "launch": "app",
  "legacyBridge": { "tag": "v0.2.15", "file": "migration-host.exe" },
  "components": [
    {
      "id": "desktop", "role": "app", "version": "release",
      "files": ["windeck.exe"],
      "requires": { "worker": "v0.2.12", "monitor": "v0.2.15" }
    },
    {
      "id": "monitor", "role": "supervisor", "version": "v0.2.15",
      "files": ["monitor.exe", "monitor.dll"]
    },
    {
      "id": "worker", "role": "admin", "scope": "machine",
      "version": "v0.2.12", "files": ["admin/worker.exe", "admin/helper.dll"]
    },
    {
      "id": "setup", "role": "migration", "version": "release",
      "files": ["setup.exe"]
    }
  ]
}
```

- 最多 64 个组件、256 个文件、合计 2 GiB。每个组件 ID 以小写英文字母开头，只用小写字母、数字、下划线和短横线，最长 48 字符。每个文件只归一个组件，用 `/` 分隔相对路径。禁止链接、大小写冲突、密钥、令牌、本地状态和用户数据。不要在版本目录写日志或业务文件。
- `app` 必选且唯一，首个文件等于项目入口。`launcher`、`bootstrap`、`supervisor` 可各有一个。普通窗口模式只启动 `launch` 选中的一个角色，默认 `app`，该角色必须能完成原宿主交接协议。其他角色由相应的本机逻辑按集合选用。`runtime` 适用于私有可执行运行时，`library`、`resource`、`sdk` 用于库、资源和应用自己的 SDK 支持文件。Linux 仅将可执行组件的首个文件设为可执行。
- `scope` 默认为 `user`。`admin` 和 `service` 必须为 `machine`，文件只用 ASCII 字母、数字、下划线、短横线、点和目录分隔符。机器组件只能依赖机器组件。私有 DLL 与相应的可执行程序放在同一受保护集合。`migration` 是一个独立安装程序，只在迁移时下载，不进入日常启动集合。Rust 迁移端限定安装程序不超过 1 GiB、8192 块。
- `version` 为 `vX.Y.Z` 或 `release`，主程序和迁移安装程序必须等于本次标签。`requires` 的键是组件 ID，值为最低版本。签发端和客户端都会检查。依赖缺失、版本不足、同一版本换内容、原 ID 降级或变更权限范围均须纠正后发更高版本。每次签名都可能改变 PE 字节，文件改变就要提高对应组件版本。版本声明不能证明实际能力，仍要检查二进制和协议。
- 只在需要迁移旧单文件用户时指定 `legacyBridge` 和 `migration`。桥接宿主单独构建，不能复用新版组件路径。迁移期后续标签仍附当版迁移安装包，便于长期离线用户回来时直接获取新版。保留旧通道的桥接宿主和资源。

### 构建顺序

1. 在受控构建机编译、签名并验收每个 EXE 与 DLL。准备全量文件，保留不可变的制品摘要。示例里 `setup.exe` 可以等到第 4 步才生成。
2. 用原应用密钥构建本次安装基线。`bundle` 自动省略 `migration`，避免安装包嵌套自身。打包产物含 `component-base.qsu`、`component-base.blocks`、固定引导器和首版受保护集合。`bridge` 只创建桥接目录，不会携带基线。
3. 有机器组件且没有现成可信安装服务时，使用本机 Go 构建一次性授权程序。下面用 PowerShell 举例。`gate` 的最后一个参数是安装后**实际放置授权程序的目录**，与 `start.cjs` 同级。目录可变的安装器应为每个固定目标单独构建，或使用已安装的受信服务。签名后再执行 `pin-gate`。

```powershell
node quietshift-auto doctor
node quietshift-auto bundle v0.2.15 ../install-v15
node quietshift-auto gate v0.2.15 ../install-v15 "C:\Program Files\WinDeck\qs-bridge"
# 使用原项目的签名流程签署并核验 ../install-v15/qs-gate.exe
node quietshift-auto pin-gate ../install-v15
node quietshift-auto doctor --installed ../install-v15 --expect components
```

4. 将可信运行时和许可一并放入安装器。Rust 示例约定 `runtime/node.exe` 或 `runtime/node`。安装方核对全部安装文件的摘要锁和权限，包括 `component-policy.json`、公钥、引导脚本和授权程序。生成独立的签名安装包 `setup.exe`，放回已验收的发布输入目录，重新核对摘要。`doctor` 只读核对关键文件，`requiresMachineAdapter: true` 表示仍需提供受信安装适配器。它不能验证 ACL、服务注册、实际安装路径或 UAC 体验。
5. 保持应用原来的 `QUIETSHIFT_SIGNING_KEY` 或仓库外密钥路径。已有标准 GitHub 工作流可继续使用 `node quietshift-auto github`，在签发前准备所有制品。工作流处理正式 Release，应用负责准备构建步骤和发布授权。静态 HTTPS 发布可以先做本机验收。

```sh
node quietshift-auto release v0.2.15 ../test-feed
```

`components.qsu` 与原 `latest.qsu` 同目录，地址由已安装配置派生。资源继续放在 `blocks/<sha256>.qsb`。发布到 Git 使用同一笔快进提交。静态服务器先上传块和完整组件清单，再切换旧清单。两个文件无法靠一次普通重命名同时更新，允许原样重试。首包和线上清单只有迁移文件可以不同。同标签、同组件版本的其他内容必须一致。已启用组件的分支若丢失组件配置，发布会停止。

便携版同映像更新则**每个**发布标签同时推进两个指针。Git 的单次快进提交提供原子性。静态目录必须先离线构建并按整棵目录切换，不能将两次覆盖当作一个原子操作。检查 `doctor --manifest ../feed/components.qsu --latest ../feed/latest.qsu`，再从制品重算文件和块。详见[发布指南](../../docs/releasing.md)。

### 使用 WinDeck 的独立签名工作站

让 `scripts/project-release.cjs` 在确认 Release、提交、扫描与签名结果后调用以下接口。三个目录分别是仅用于 Git 传输的临时目录、验收完成的发布产物、可信源码根目录。调用者仍需核对 `origin` 的推送地址、Release 类型与最新状态。不得由不受信的 PR 选择这三个目录。

```js
const {deliverVerified} = require('../vendor/quietshift-auto/github.cjs');
const result = deliverVerified(git, tag, payload, root);
```

`payload` 需要同一份 `quietshift.auto.json`、`quietshift.project.json`、`quietshift.components.json` 和全部已审核制品。使用 `legacyBridge` 的指定标签还需要独立迁移宿主。这个 API 不自动扫描或查 GitHub。普通应用只用一份工作目录时，仍可调用 `deliverVerified(root, tag, payload)`。

原先只验 `latest.qsu` 是否等于最新标签的步骤也要调整。发布后按应用公钥重新验 `components.qsu`、标签、平台、文件明细和制品摘要。桥接标签还要验证 `latest.qsu` 内唯一的 `windeck.exe` 对应桥接宿主摘要。后续标签应核对旧清单未变。`unchanged` 等结果仍要回读远端。切勿从分支、附件名称或合并后的源码推断扫描已通过。

## 运行与恢复

### 选一套监督器

**自管 Go 入口**可单独用 `Trust.VerifyComponents`、`Trust.VerifyPair` 和 `CompareComponents`。一个普通权限主文件配合机器槽位时可用 `Portable.Update`。受信管理端可提供 `MachineAdapter` 或由 `MachineSlots` 调用已安装的固定入口。运行数据另用 `ProbeJSON` 交给 [Doctor](../../docs/doctor.md) 比对，仍要保留权限系统验收。完整约束见[便携事务](portable.md)。

**标准 Tauri 宿主**在安装根目录由可信 Node 启动 `start.cjs`。它识别 `component-base.qsu`，沿用单实例锁、活动窗口、状态快照、健康观察、诊断与应用检查计划。默认子进程以临时会话目录为工作目录，依赖应按自身程序目录或 `QS_COMPONENT_ROOT` 加载，数据放到项目私有目录。`QS_COMPONENT_RECEIPT` 和环境变量仅供普通进程定位，不是授权凭据。应用可在受信入口调用 `require('./start.cjs').openAuto(__dirname, options)`。支持 `canSwitch`、`backup`、`restore`、`verifySet`、`health`、`coldHealth` 等回调。若角色是独立监督器，由它实现桌面协议或提供 `launch({entry,set,folder,env})`，返回带管道的子进程。

**自管 Rust 入口**保留现有调度和 UI。将 [components.rs](components.rs) 编入固定父进程。它在后台调用安装目录的 `start.cjs components`，不要把控制管道暴露给前端。与 [quietshift.rs](quietshift.rs) 的 SDK 时钟分开。应用计划到期或用户主动检查时才调用 `stage`，离线时从 `current()` 启动。旧的 `native --stdin --cached-sdk` 只验证单文件清单，不要把 `components.qsu` 送给它。

```rust
let mut session = components::ComponentSession::open(&install_root, None)?;
let offer = session.stage(false)?;
if offer["status"] == "trial" {
    let old = session.current();
    let next = &offer["set"];
    // 项目回调，保留旧窗口，检查签名、占用、依赖、快照交接和实际能力。
    let ok = try_handover_and_probe(old, next).unwrap_or(false);
    let selected = session.finish(ok)?;
    // 仅在确认回执后释放旧窗口，失败时恢复旧界面与最近的状态。
    resume_verified_set(selected)?;
}
```

- 示例省略应用自己的窗口和资源函数。只对 `trial` 使用 `finish`。若 IPC 中断或丢失确认，不凭猜测切换，关闭会话、重新打开并核对 `current()`。已确认版本在冷启动失败时可调用一次 `failed_boot()`。`Some("v0.2.14")` 只用于无基线、原入口已能委派的可信桥接包。传入本机实际已验证版本，不能让远端指定。
- `stage(false)` 可能调用系统授权。Rust 自管宿主在进入前检查是否可请求授权，交接前再查一次。`stage(true)` 仅用于用户明确重试。该精简管道不接收服务控制命令。需要服务操作、安装前额外 PE 检查或自定义迁移时使用下述受信本地接口，默认缺少服务适配器会拒绝切换。
- 依赖见 [可编译的互操作测试](../tests/components-native.py)。会话使用 `serde_json`、`sha2`。管理员绑定和迁移另用 `ed25519-dalek`、`base64ct`、`serde`、`uuid`，保持父进程原有的指纹锁、输出限制和进程树退出管理。

### 本地事务接口

`require('./components/index.cjs').openComponents(root, options)` 适用于已安装的应用目录。它只管理组件事务，调度、应用的用户许可及 SDK 刷新由原监督器负责。以下回调都属于可信本机代码，不能从清单下发。

| 接口 | 契约 |
| --- | --- |
| `current()`、`status()` | 只读查询确认集合、试用集合、拒绝和隔离状态。每个集合包括 `hash`、`version`、`tag`、`receipt`、`components` 等。旧入口可能只返回 `legacy: true` 与版本信息 |
| `stage()` | 拉取验签、检查最低依赖、复用和续传、部署、记录试用。`trial` 返回 `set` 和 `diff`，旧版仍是确认版。`busy`、`unchanged`、`declined`、`blocked`、`migrated` 都不应启动候选集合 |
| `confirm(set.hash, true)`、`rollback(set.hash)` | 健康后再验全部文件并持久确认。调用失败且试用仍存在时主动回退。`failedBoot()` 尝试恢复上一套。`close()` 在退出时清理未提交事务 |
| `update(activate, opts)` | 有 `restore` 时可简化为单次调用。`activate(next, old, diff)` 只有返回 `true` 才进入确认，其余情况自动恢复 |
| `verifyRelease(raw, tag)`、`verifyMachine(folder, tag, names)`、`verifySet(set)` | 增加应用自己的清单、授权前候选文件、部署后整组验收。需返回 `true`。授权前检查不取代授权接收端的独立验签 |
| `canSwitch(old, diff)` | 忙碌、管理员操作未结束、数据库未排空、文件锁或会话不能转移时返回 `false`。申请安装机器组件后还会复查 |
| `backup(old, next)`、`restore(old, next, reason)` | 在外部变更前持久化可恢复备份。传入 `backup` 就必须有 `restore`。两者成功返回 `true`。同步数据用应用原生备份 API，保留试用期间用户已提交的新内容 |
| `services.activate(next, old)`、`services.health(next, old)`、`services.restore(old, next)` | 出现服务角色必须配齐。由安装器预置的受信适配器处理固定服务、全机排他、占用、启动、健康探针和幂等撤销。全部成功返回 `true`。标准冷启动还会调用 `health(current, null)` |
| `health(next, old)`、`coldHealth(set)` | 前者在确认前验证功能，后者用于标准桌面启动。成功返回 `true`。探针对串流可核对 worker 版本与无副作用的协议能力，不能为测试修改防火墙或安装 Sunshine |

未确认就断电或进程退出，下次先恢复，失败版本隔离。`restore` 必须允许重复调用，即使备份尚未完成或候选槽已损坏。冷恢复时 `next` 可能只含编号和角色摘要，只从已验证的 `old` 选择要恢复的文件。外部恢复失败时停止提交并保留恢复记录，避免错误服务搭配新窗口。已确认版的业务问题用更高版本重新签发修复。拒绝授权、磁盘空间不足、第三方服务异常均不能靠反复强制启动解决。

### 权限、旧用户和维护

- 授权程序在固定路径复核应用公钥、平台、最低序号和机器目录签名，只向 `component-machine/<目录摘要>` 写入已验签的新文件。`quietshift/protected/1` 用应用密钥在独立签名域授权机器文件。通过 `runas` 或 `/usr/bin/pkexec` 请求操作系统授权。普通 GUI 仍然以标准用户执行。授权程序不执行下载内容、不修改服务注册，也不会通过应用更新获得任意管理员指令。
- 安装器需确保授权程序、入口、依赖及所有父目录都不能由普通用户写入或重定向。Windows 设置正确的继承 ACL。Linux 使用受保护且用户可读、可执行的安装目录，打包时保留执行位，验证 polkit 策略与桌面代理。文件名以本机目标平台为准。没有授权代理的系统使用原包管理器。自有 `installMachine(packet)` 必须在受保护端独立验证同样的目录签名、目标和全部字节。
- 请求前先记录。拒绝、授权失败或结果不明时保留旧组合，后台不再重复请求。仅在用户明确点击重试时调用标准桌面的 `retryAuthorization()` 或事务的 `stage({retryAuthorization:true})`。安装请求与日后安装 Sunshine、管理服务或防火墙的业务授权彼此独立。
- 无 Node 的旧单文件宿主使用 `migration.rs`。`fetch(relative, limit)` 只读原可信 HTTPS 源，禁止重定向并限制长度。`verify` 验签且查禁用列表，`ready` 查占用，`install` 在持有文件只读句柄时完成授权和安装验收。持有原生应用锁，`Policy.home` 使用隔离、预建的应用私有目录。`retry` 只能来自明确重试。
- 有可信 Node 的旧宿主可在 `bridge` 产物调用 `openComponents(root,{legacyTag,migration})`。`migration.verify(setup)` 和 `install(setup)` 各自必须成功返回 `true`。Windows 系统可信的独立 EXE 可使用 `windowsInstaller(证书DER的SHA256小写十六进制, afterInstall)`。适配器复查 Authenticode、签名者和文件摘要，按安装程序自身清单请求权限，要求退出码 0 且 `afterInstall(tag)` 验收成功。拒绝不重复弹窗。
- 已有常驻更新能力的入口可直接接受用户级集合。只有旧父程序能在下次启动时继续委派时才可省略一次迁移。安装器须自行提供安装失败回滚、文件占用处理和启动项修复，普通客户端不能原子替换系统注册项。若原信任已失效或没有可加载的桥接路径，仍需从原可信渠道修复。
- 应用分块缓存会清理无引用的块。为保障回退，保留旧版本目录，当前版本不自动删除历史可执行文件。按磁盘预算安排安装器维护，先核实所有用户、进程、服务和回退引用。备份与敏感状态均留在应用本机，不自动上报。

## 验收清单

1. 全新、旧版关闭自动更新、旧版长期离线后恢复、迁移后同版本启动各测一次。核对 ID、公钥、目标架构、两条检查计划和用户选择不变。
2. 从旧父程序与新宿主并存的机器开始。确认低于 v0.2.12 的 worker 不能接收串流操作。验证迁移版可以单独运行，原通道不会收到多文件包。
3. 在隔离 Windows 虚拟机用真实项目签名测试 UAC 同意、取消、跨账号授权、占用和重启。拒绝后多次检查不重弹，明确重试才发起。用普通账号验证受保护树不可写。Linux 在目标发行版实测权限代理、服务和执行位。
4. 对正确签发但不兼容的 worker、服务不健康、进程崩溃、授权中断、安装器失败分别验收。比对窗口、页面、草稿、数据库、授权与真实调用路径。新旧程序均不能从用户缓存提权。
5. 冷启动、断网和恢复联网后复测。复测 SDK 更新失败时应用仍可用。不要把测试密钥、真实用户凭据或机器日志放入发布产物。
