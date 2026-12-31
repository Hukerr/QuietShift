# 便携版迁移与 Go 原生更新

适用于一个可直接运行的 EXE 同时承担窗口、启动入口、管理员助手或服务的项目。WebView2 和 Tauri 只是窗口技术。先看谁在读清单、谁在退出后换文件、谁能写受保护目录。

**适用 QuietShift Auto v1.2.0。** 从[正式版](https://github.com/Hukerr/QuietShift/releases/tag/v1.2.0)下载 `quietshift-auto-1.2.0-kit.zip`，用于签发和 Doctor 核对。工具包内含 Go 和 Rust 适配源码。需要更多示例时下载源码包并查看 `auto/native/`。原 v1.0.0 客户端可继续读取各自支持的清单。使用新增的 `components verify --stdin` 需随应用交付新版组件桥。

使用 1.2.0 开发工具时，可把 [`tools prepare go`](../../docs/build-updates.md) 加入编译步骤，让后续兼容的适配代码随应用构建更新。已有旧签发脚本与授权流程先独立核验，避免重复发布。

## 选择路径

| 实际布局 | 推荐做法 |
| --- | --- |
| 独立 EXE 可以在旧入口下直接运行，下一版还要给新客户端提供完整组件清单 | 本页的 `portable`。旧端按原地址升级一次，随后即可使用新代码 |
| 旧宿主只负责迁移，完整程序另有安装包 | [独立桥接宿主和安装器](components.md)，保留 `legacyBridge` 和 `migration` |
| 已有多文件安装，使用 Node / Tauri 标准交接 | 继续用 `component-base.qsu`、`openAuto` 和 `components.qsu` |
| 自管 Rust 监督进程 | 沿用 [components.rs](components.rs) 管理整套目录。需要独立离线核对时加入 [verification.rs](verification.rs) |
| 普通 Electron、Python/Tk | 保留当前单宿主发布、状态保存及健康检查。其更新器不解析当前原生组件协议 |
| Go 应用已经有成熟的替换逻辑 | 先只接 [components.go](components.go) 和双清单签发，逐步按需复用传输、事务和受保护端 |

同一映像允许 **一个构建输入、多个逻辑路径**。每个组件仍有独立身份、角色、最低依赖和文件归属。授权端将同一份内容放进受保护位置，普通用户目录下的 EXE 不具有提权资格。

## 一次配置，今后随 Release 更新

1. 保留应用的 `quietshift.auto.json`、`quietshift.project.json`、应用 ID、公钥、签名流程、更新地址、权限与数据迁移。已接入项目跳过 `init`。已有 `kind: "tauri"` 的 Go 原生项目可保持原值。
2. 确认旧项目的 `entry` 是 `Note.exe`，`files` 严格为 `["Note.exe"]`，旧监督器能直接启动该映像，且新程序仍接受旧启动参数、管道、数据格式和平台签名。用实际文件名替换示例。
3. 使用 [完整配置](examples/portable.json) 作为 `quietshift.components.json`。已有组件配置的项目只合并 `portable`，保留原来的 ID、组件顺序、依赖、路径和目标架构。

```json
{
  "format": "quietshift/components/1",
  "launch": "app",
  "portable": { "legacy": true, "sameImage": ["worker", "service"] },
  "components": [
    { "id": "main", "role": "app", "version": "release", "files": ["Note.exe"],
      "requires": { "worker": "v1.0.0", "service": "v1.0.0" } },
    { "id": "worker", "role": "admin", "scope": "machine", "version": "release",
      "files": ["protected/Worker.exe"] },
    { "id": "service", "role": "service", "scope": "machine", "version": "release",
      "files": ["protected/Service.exe"], "requires": { "worker": "v1.0.0" } }
  ]
}
```

4. 在目标平台构建并完成平台签名、扫描和附加校验。只需提供一份 `Note.exe`。`sameImage` 填组件 ID，支持 `admin`、`service`、`launcher`、`bootstrap`、`supervisor`。每项须为当版、恰有一个文件、安装路径互不冲突。若旧构建脚本已经复制了镜像，则检查长度和 SHA-256，内容不同就拒绝。其他资源仍需提交真实文件。受保护组件只能依赖受保护文件。`portable` 要求 `legacy: true`，禁止同时指定 `legacyBridge` 或 `migration`。
5. 先在应用根目录的隔离构建环境检查，示例假设项目已有签名配置及受控测试密钥。输出目录跨发布保留，不要将其中的恢复日志对外提供。

```sh
node quietshift-auto doctor
node quietshift-auto release v1.5.2 ../test-feed
node quietshift-auto doctor --manifest ../test-feed/components.qsu --latest ../test-feed/latest.qsu
```

GitHub 正式 Release 使用原发布工作流。已有签名工作站可在其完成事件、提交、制品及源仓库检查后调用 `require('./quietshift-auto/github.cjs').deliverVerified(transport, tag, payload, project)`。`transport` 是指向已核对应用仓库的临时 Git 工作区，`project` 是可信配置根，`payload` 只含已验收输入和相同配置。应用密钥只提供给签发步骤。禁止从未审核的附件或 PR 取得执行脚本。

| 文件 | 验证与用途 |
| --- | --- |
| `latest.qsu` | 原 `quietshift/native/1`，只列出旧端支持的主程序。使用原应用公钥 |
| `components.qsu` | `quietshift/components/1` 完整集合，另验 `quietshift/protected/1` 机器目录授权 |
| `blocks/<sha256>.qsb` | 两份清单指向同一批内容块。相同内容在更新树中只有一个对象，历史块保留 |

两个指针和块在同一 Git 提交中快进。重试原标签必须得到同样的签名字节，旧标签晚到返回 `older`，变更过的同标签或角色降级被拒绝。网络中断时回读远端提交再重试。不要强推或先删旧指针。静态目录的断电恢复和 CDN 延迟见[发布指南](../../docs/releasing.md)。持续使用双清单的客户端需要同时读取两份签名，不能只移除 `portable` 停止兼容。

## 从 AirPane 现有接入升级

在 v1.5.2 的布局中保留 `airpane`、`bridge`、`sdk`、`node`、`host` 和 `standby` 六个 ID。只在顶层增加 `"portable": { "legacy": true, "sameImage": ["host", "standby"] }`。主程序名称沿用 `AirPane.exe`。旧端 v1.5.0 和 v1.5.1 仍能从 `latest.qsu` 收到程序。已发的 v1.5.2 不重签，使用更高的正式标签。

- 保留对已签名 EXE、内嵌 ZIP、版本资源、私有 Node、预置公钥和平台证书的检查。构建阶段仍需从已核验 EXE 提取被声明的 ZIP、SDK 文件和运行时等输入。不要只依据文件名相信附件。
- 并行在临时源用同一测试输入比对两种签发方式。确认两份清单、受保护授权、摘要、长度和历史块后，再移除项目自己的重复投影和分两次推送逻辑。保留项目的发布批准、签发工作站和扫描。
- 原版 `start.cjs`、`package.json` 和 `bootstrap/trust.json` 保持不变。新增交叉核对放在 `components/bridge.cjs`，随 `bridge` 组件升版。若替换自有 `component-check.cjs`，同时核对提取脚本、必备文件、桥接 ZIP 摘要和已安装脚本锁。旧客户端可能仍要求该文件，兼容期不要直接删除。
- 内嵌的新桥和 Go 代码要编译进下一份 EXE。旧版若只能更新缓存宿主，不能升级真正的父进程或可信授权端，仍须沿原受信路径迁移一次。不能直接提权下载的用户文件。
- 正式切换前在隔离用户配置中重测身份、配对、设备列表和授权。这里的 SDK 不读取这些数据。现有文件传输、远程控制、托盘、单实例和开机启动由宿主保存和恢复。

## Go 接入层级

**只验签**可将 [components.go](components.go) 单独复制到 Go 1.22+ 应用的 `internal/quietshift`。文件使用标准库，离线可用。完整事务将 `auto/native/` 顶层全部 `*.go` 一起复制。保持平台文件名，另按需引入 `acl/`。不要同时编入第二份同名旧桥接代码。

[可编译的预检程序](examples/verify.go) 使用模块名 `example.com/nativeapp`，复制后按项目修改 import、入口名、角色、最低版本和固定的组件总数。在此模块根目录，可用 `go run ./cmd/verify ./quietshift.auto.json ../test-feed ./Note.exe v1.5.2` 检查示例的主程序与两份清单。将示例存放在 `cmd/verify/main.go`。配置必须来自可信安装或审核过的项目，验证器不从更新源获取公钥。

| 需求 | 接口和约束 |
| --- | --- |
| 绑定身份 | `NewTrust(id, publicPEM)`。SPKI PEM、应用 ID 和当前 OS/架构必须匹配 |
| 离线验签 | `trust.VerifyComponents(group)`，便携双清单用 `trust.VerifyPair(group, latest)`。先验证两份签名再核对入口、长度、摘要和分块顺序 |
| 比对版本 | `CompareComponents(old, next)` 拒绝版本倒退、角色与权限漂移、同版本改写，返回 `Changed`、`Removed` 和机器目录变化标志。`set.Require(pins)` 锁定不可删除的角色、范围、最低版本和同映像约束 |
| 核对字节 | `set.VerifyFile(name, reader)` 逐块校验、核对总摘要和文件末尾。`set.File`、`Components` 返回副本。应用另验 PE 签名、嵌入内容、业务版本与能力 |
| 在线读取 | `HTTPS(latestURL, transport)` 和 `trust.OfferComponents(ctx, source, true)`。拒绝 HTTPS 重定向、转换及异常 Range。自有网络栈可实现 `Source` |
| 交叉核对 | `set.CrossCheck(ctx, bridgeDir)` 通过固定的 `runtime/node[.exe] start.cjs components verify --stdin` 复核清单。只读原始字节，不轮询、不提交。需用新版 `bridge` 命令和组件配置生成。已有双重校验的应用必须保留，校验失败停止本轮 |
| Rust | [verification.rs](verification.rs) 的 `verify`、`check_upgrade`、`verify_file`，依赖与[一致性测试](../tests/conformance.py)相同。既有 Rust 目录事务继续使用 [components.rs](components.rs) |

### 由应用提供受信输入和业务动作

```go
trust, err := quietshift.NewTrust(installedID, pinnedPublicKey)
if err != nil { return err }
source, err := quietshift.HTTPS(originalURL, nil)
if err != nil { return err }
p := &quietshift.Portable{
    Trust: trust, Entry: absoluteEntry, Home: privateStateDir,
    Baseline: originalInstallation,
    Required: map[string]quietshift.Requirement{
        "worker":  {Role:"admin", Scope:"machine", Minimum:"v1.0.0", SameImage:true},
        "service": {Role:"service", Scope:"machine", Minimum:"v1.0.0", SameImage:true},
    },
    Machine: installedController,
    Hooks: quietshift.Hooks{
        CanSwitch: idle, Verify: verifyPublisherAndBridge,
        Backup: saveCheckpoint, Start: startTrial, Health: checkTrial,
        Stop: stopTrial, Restore: restoreCheckpoint,
    },
}
```

这是业务接线片段。`idle` 等函数由应用提供，完整示例见 [portable_test.go](../tests/portable_test.go)。其模拟适配器只用于测试。`Baseline` 保存**首次受信安装**的 `Generation{Version, Digest, Set}`，分别是 `Serial("v1.5.1")` 的成功结果、入口 SHA-256 小写十六进制、已验证集合或旧版的 `nil`。后续启动保持同一基线和独立私有目录。不要用当前运行的候选程序覆盖基线或重建最高版本记录。`Home` 与入口所在目录分开，使用真实绝对路径，排除符号链接和 8.3 别名。

1. 启动时由普通权限的现有监督器调用 `p.Recover()`。恢复未完成事务，复核当前入口和机器回执。失败时不要启动未验收组合。已确认版本在以后启动失效时，核准故障归属，调用 `p.FailedBoot(g.Set.Digest())` 后重新恢复，传入签名集合摘要。只对已提交的非空 `Set` 使用。
2. 在应用检查计划到期或按用户意愿检查时调用 `g, stats, err := p.Update(ctx, source, false)`，提供有期限的上下文。SDK 时钟继续单独运行。受信监督器可以是应用已有的临时进程，必须能在原 EXE 释放后继续工作，不能边运行该文件边覆盖它。`Update` 本身不创建常驻进程。
3. 校验身份、依赖、版本和两份签名，复用旧入口及缓存中的分块。`stats` 统计本轮唯一资源字节，不含清单和 HTTP 头。支持断点续传。候选文件先在普通用户目录核对。`Verify` 保留发布者签名和应用自身策略。若有额外的 user 资源，必须提供 `VerifyEmbedded(ctx, candidate, set)`，从候选 EXE 中逐个提取并调用 `set.VerifyFile`。对真正的多文件安装使用标准目录事务。
4. `CanSwitch` 可能多次调用。远控、传输、未保存编辑、待授权、后台写入或更新器锁冲突期间推迟切换。保存足以恢复的业务快照，释放文件锁后返回就绪。`Backup` 可选，`Start`、`Health`、`Stop`、`Restore` 必须提供。停止与恢复须幂等，能处理新程序尚未启动或已崩溃。试用期间的新编辑由应用连续保存。
5. SDK 在独占锁内先准备机器文件、备份旧程序、持久化试用记录，再同目录原子替换入口。切换机器组合后、新 UI 启动前检查一次受保护回执，健康确认前再检查一次。启动失败、服务滞后、超时或健康失败时尝试恢复旧入口、旧机器组合和业务快照。断电后由下次 `Recover` 接管。恢复动作使用单独超时，默认 60 秒。业务回调也需响应超时。
6. `ErrBusy` 延后再试。`ErrDeclined` 或机器准备中断后保留旧版，仅明确重试时传 `true`。`ErrBlocked` 等更高版本。`ErrRecovery` 先恢复并记录本地诊断，保留锁、回执、备份和可复用的块。不得为解决错误清空历史、降低版本号或伪造健康状态。
7. 日志提交后再清理已退出回退链的旧清单和备份。正常连续升级保留首次安装与上一可用程序，供离线恢复。中断、占用或文件内容意外变化时可有残留。宿主的业务快照和受限目录仍由其各自的受信管理端维护。

### 受保护目录、管理员助手与服务

按[授权入口安装步骤](components.md)固定本机路径、密钥、架构、最低序号、签名和 `qs-gate` 摘要。`FixedGate` 接受安装目录 `Root`、门程序 `SHA256`、`CheckACL` 和 `CheckPublisher`。缺少任一检查都拒绝授权。`Resolve(set, id, role, minimum)` 只解析本机策略指定的 `admin` 或 `service`，核对整份槽位目录、额外文件、哈希和可执行文件签名。使用应用已有的平台证书策略。不要在普通进程启动时把任意缓存路径直接交给管理员。

- 可复用 [MachineSlots](slots.go)。传入相同的 `Trust`、`Gate`、`Required`。安装时独立核验 `quietshift/protected/1` 域的授权，签名绑定应用身份、目标、版本和整个机器文件表。复用已验证目录，否则通过固定门程序请求系统授权。它只安装非活动目录，不能注册、执行或控制任意服务。
- `Select(ctx, digest)`、`RestoreSlot(ctx, digest)` 只接收已验证的目录摘要。恢复原安装时可能传空字符串。应用的**已受信管理端**须独立认证调用者、限定已有服务和 worker、验签并限制可选版本与合法前驱。不得接收路径、命令、启动参数、服务名或任意降级请求。选择后等待服务就绪。切换失败由事务请求恢复，恢复不完整则阻止提交。
- `Observe(ctx)` 要查询真实运行状态并认证响应方，返回每个机器组件各一条 `MachineReceipt{ID, Role, Version, SHA256, Healthy}`。摘要是该组件首文件的摘要。额外文件仍需完整校验。缺失、重复、版本或摘要不符、未就绪都不能通过。原安装无集合时由适配器自己验收并返回空列表。不要用候选清单填造回执。
- Windows 可选 [acl.Check](acl/acl_windows.go)、[CheckProcess 与 CheckService](acl/process_windows.go) 需 Go 1.24+ 和 `golang.org/x/sys/windows`，测试使用 `v0.36.0`。只读检查固定磁盘、祖先目录、所有者、DACL、重解析点、活动进程映像及 SCM 服务状态和 PID。`CheckService` 仅支持独立进程服务。共享宿主、特殊服务账号、权限不足或企业自定义 ACL 应提供自己的受信探针。只读路径匹配不能替代签名、进程身份认证和业务协议探测。
- 已有合规管理端可实现 [MachineAdapter](machine.go) 的 `Prepare`、`Activate`、`Probe`、`Restore`。`ProtectedPayload.Send` 只发送带签名的授权目录和文件字节。接收方使用自己的固定信任根验证。不在提权进程、服务或渲染器内执行 Node 或用户目录的脚本。受保护回退只能恢复受信管理端认可的先前版本。

可在没有机器组件时省略适配器。便携分发无需额外迁移安装包，但若首次使用系统服务仍缺少可信授权入口，必须按原安装策略建立，可能需要一次系统授权或受信安装。纯 SDK 更新不能授予这些权限。验证手段见 [Doctor](../../docs/doctor.md) 与[实测边界](../VALIDATION.md)。
