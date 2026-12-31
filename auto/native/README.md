# 已有原生更新器的接入路径

| 本次工作 | 入口 |
| --- | --- |
| 便携 EXE、Go + WebView2、多进程或内嵌 Node，旧端必须能直接升级 | [双清单、Go 离线验签与更新事务](portable.md) · [预检代码](examples/verify.go) |
| 安装型应用，旧入口需单独迁移，或标准 Tauri 多目录更新 | [组件清单、WinDeck 与独立安装器](components.md) |
| 只核对软件和 SDK 两个检查周期，或者查运行中的管理员组件 | [Doctor 分级结果](../../docs/doctor.md) · 下文的计划与宿主调用 |

新增 Go 事务是普通权限的可选库。已有稳定监督器可以保留原交接、队列及业务回调，按需引入验证层。已有 Rust 进程可以直接使用 [verification.rs](verification.rs) 核验组件，或由 [components.rs](components.rs) 接入现有 Node 事务。不要同时运行两套替换流程。

## 给已有原生更新器接入 QuietShift SDK 更新

适用于已有 Rust 或 Go 更新器、使用 QuietShift 单文件原生清单的 Windows 应用。仅在构建机复制 SDK 时，用户电脑上没有可更新的 QuietShift 运行时。下面的改动需要随原安装包交付一次。

如果软件通过 `node start.cjs` 启动，只需按[标准接入](../../docs/sdk-updates.md)打开 `compatible`，不用加第二套检查。

## 同步更新启动器和管理程序

主程序已升级但 Windows 管理指令仍报错时，先确认提权实际启动了哪个文件。RC7 增加了[原生多组件接入及 WinDeck 迁移手册](components.md)，包括完整清单、普通与受保护目录、旧通道迁移、签发和故障恢复。下文的 `native --stdin` 保留给原单文件清单。

## 让 AI 核对已有原生接入

先读 [AI 维护手册](../quietshift-auto/AGENTS.md)。在应用根目录使用受信 RC6 或更新工具，旧工具尚未替换时可传入新工具的绝对路径。下列路径是定位示例。按实际源码匹配，文件若已改名，先搜索 `--cached-sdk` 和 `sdk check` 的调用点。

```sh
# Rust / WinDeck 类项目
node vendor/quietshift-auto doctor --host src-tauri/src/quietshift/qs_bridge.rs --host src-tauri/src/quietshift/supervisor.rs --host src/components/QuietUpdates.svelte

# Go / AirPane 类项目
node tools/quietshift-auto doctor --host internal/updater/quietshift.go --host internal/updater/sdk.go --host internal/qsbridge/install.go --host internal/hub/assets/app.js
```

- 旧宿主已有固定版本检查时，同步审查 `BUNDLED` 或 `bundled`、测试断言、文件白名单和安装包哈希锁。对照已验证的产物重新生成，保留签名校验。保留项目专有的发布脚本、平台签名和 Node 许可。
- 旧宿主已经用单一线程串行处理应用与 SDK 时，可以复用该线程。把固定的 `PERIOD` 或 `6 * time.Hour` 换成 `native --sdk-plan` 返回的 `intervalMs`，检查 `format`、`enabled` 和数值范围。毫秒转换成宿主时长时注意单位。退出或禁用时取消等待，恢复联网时只唤醒一次。使用这种方式时跳过下文新增后台线程的示例。
- 重新构建、解开实际随包交付的桥接文件。用 `node quietshift-auto doctor --installed ../qs-bridge --expect bridge` 核对。启动后验证一次真实的离线恢复。`doctor` 不会运行目标代码，不能证明宿主实际按计划调度。

## 构建时自动更新适配代码

Auto 1.2.0 支持在应用根执行一次 `node quietshift-auto tools compatible`，将 `quietshift.tools.json` 纳入构建。编译前运行 `node quietshift-auto tools prepare go ../qs-build` 或 `node quietshift-auto tools prepare rust ../qs-build`，输出必须是新目录。将 `native/` 接入原编译规则，`bridge/` 替代下文单独的 `bridge` 输出。保留应用侧策略和实际调度。只更新开发工具不会改变已编译的宿主。详见[离线构建、版本控制与两类迁移](../../docs/build-updates.md)。

## 一次性打包

1. 在应用构建时取得当前版 [quietshift-auto](../quietshift-auto)，保留项目原来的 `quietshift.auto.json`、应用 ID、平台和验签公钥。不需要 `init`，也不需要把签名私钥交给客户端。
2. 在已有 `quietshift.auto.json` 的目录，用对应目标系统及架构的 Node 24.5+ 执行。示例假定把新版工具放在 `quietshift-auto/`。若项目在 `vendor/` 保留自己的发布脚本，也可以从独立的工具路径执行，旧脚本不必覆盖。

```sh
node quietshift-auto bridge ../qs-bridge --sdk compatible
```

3. 把生成的整个 `qs-bridge` 放进**可信安装目录**，另附 Node 24.5+ 及其许可证。Windows 调用示例固定使用 `qs-bridge/runtime/node.exe`。保留 `start.cjs`、`bootstrap/`、`sdk/`、`diagnostics/`、其余生成文件和许可。不要放在临时解包目录。程序加载位置必须从受信的安装目录推导，勿从更新包、当前目录或 PATH 选择可执行文件。
4. 在普通用户权限下运行 SDK 后台任务。与应用清单检查共用一把锁，串行访问桥接目录。应用的更新队列、托盘、单实例和启动权限保持原设计。管理员进程、服务和高权限卸载器不要运行用户缓存里的 SDK。

## 两个动作

- **定时检查 SDK**。RC6 用 `watch_sdk` 或 `WatchSDK` 在后台读取一次安装配置，启动后检查，之后默认每小时检查，收到离线再联网的事件时补查。关闭 SDK 通道时直接返回。每次实际调用 `refresh_sdk` 或 `RefreshSDK` 有 30 秒超时。失败继续运行，不弹窗。
- **核对应用清单**。收到 `latest.qsu` 的原始字节后，在原生更新器自身的验签、单调性和平台检查之外，用 `inspect_cached` 或 `InspectCached` 检查同一批字节。它们仅使用本机已验签的 SDK 版本。旧接口 `inspect` 和 `Inspect` 每次都会尝试检查 SDK，应用改为分钟级时请改用缓存接口。不要在界面线程中等待。两个调用不能并发占用同一目录。

`inspect` 的结果包含应用 ID、版本、清单 SHA-256、更新可用性和 SDK 版本。包装函数会核对应用 ID 和原始字节摘要。宿主应比对标签、版本序号、入口文件、大小和文件摘要。**双方结论冲突时取消本轮安装并记录错误**。桥接程序不可用时沿用原有完整验签路径，签名失败必须拒绝。不要允许桥接结果放宽宿主现有的任何安全要求。

## 替换原来的 SDK 计时器

更新两部分，**重新生成桥接目录，再重新编译宿主**。生成时可以加 `--sdk-interval 30m` 覆盖默认值，或在应用源码根目录运行 `node quietshift-auto sdk interval 30m` 写进配置。间隔只由开发者提供，详见[配置与时长限制](../../docs/sdk-updates.md#开发者设置-sdk-检查频率)。桥接程序内部通过 `native --sdk-plan` 获取执行计划，不向界面或用户设置提供此命令。

- 每个应用实例只开一个 SDK 后台任务。删除旧的每 6 小时循环，以及设置页上的「SDK 每 6 小时检查」等提示。普通用户只能配置应用版本检查。
- 使用操作系统联网事件或已有网卡检测逻辑发送 `false` 和 `true`，在关闭应用自动检查后也要继续送达。启动时若已知离线，先入队 `false`，再运行后台任务。不要把每次应用请求成功当作重连。未接入网络事件时只能依靠启动和定时检查。
- 使用同一把锁保护两个短时桥接调用。等待下次检查时释放锁。检查失败只写本机诊断，回调要将错误返回调度器。检查进行中收到重连通知时，当前检查成功就忽略通知，失败则立即补查一次。
- 应用退出时取消 Go 上下文或关闭事件通道。Rust 丢弃所有发送端，等待在途调用结束。后台任务已退出时，不要阻塞等待发送网络事件。

### WinDeck · Rust

[参考提交的更新入口](https://github.com/Hukerr/windeck/blob/8e6580b1f87f056263c24c4d599ca4813967e010/src-tauri/src/quietshift/supervisor.rs) 在 `fetch("latest.qsu")` 取得清单后调用自己的解码器。保留项目的签发脚本、Ed25519 校验、Windows 程序签名与证书检查、阻塞条件和重启恢复流程。如果尚无此模块，把 [quietshift.rs](quietshift.rs) 作为独立模块 `qs_bridge.rs` 引入，使用 `serde_json = "1"` 与 `sha2 = "0.10"`。若 Tauri 正在自行交接窗口，请勿再启动第二个 Tauri 宿主。

```rust
// 初始化一次。dir 是可信安装目录中的绝对路径。将 links 留给系统联网事件回调。
let (links, receiver) = std::sync::mpsc::channel::<bool>();
let gate = std::sync::Arc::new(std::sync::Mutex::new(()));
let sdk_gate = gate.clone();
let sdk_dir = dir.to_path_buf();
let worker = std::thread::spawn(move || {
    qs_bridge::watch_sdk(&sdk_dir, receiver, || {
        let _guard = sdk_gate.lock().map_err(|_| std::io::Error::other("bridge lock"))?;
        qs_bridge::refresh_sdk(&sdk_dir).map(|_| ())
    })
});

// 原生更新器取得并验证 raw 后，仅在桥接调用期间上锁
let checked = {
    let _guard = gate.lock().map_err(|_| std::io::Error::other("bridge lock"))?;
    qs_bridge::inspect_cached(dir, "local.windeck.desktop", current_tag, &raw)?
};
if checked["tag"].as_str() != Some(verified_tag) {
    return Err(std::io::Error::other("QuietShift version mismatch"));
}
// 继续使用项目已验证的清单、证书规则和安装队列
```

### AirPane · Go

下方是旧协议下的 SDK 调度和独立缓存检查。v1.5.2 增加了多组件核验，升级该布局请先看 [AirPane 的迁移步骤](portable.md#从-airpane-现有接入升级)。保留既有调用链，避免再次添加 `WatchSDK`。复查 `internal/qsbridge/sdk.go` 和设置页 HTML，应用检查列表中的 6 小时可以保留。

[参考提交的更新入口](https://github.com/Hukerr/airpane/blob/b54bf7ab0139413b30df52517f687b0ee6e024d3/internal/updater/quietshift.go) 在 `stage` 内读取 `latest.qsu`。保留 `c.decode(raw)`、资源校验和原有的程序交接。如果尚无此包，把 [quietshift.go](quietshift.go) 和 [quietshift_windows.go](quietshift_windows.go) 放进独立的 `internal/qsbridge` 目录。按模块路径导入并取别名 `qsbridge`，使用 Go 1.22 或更高。该项目用 `tauri` 表达单文件原生包，接入桥接程序不必改写界面。

```go
// 初始化一次。ctx 跟随应用生命周期。系统联网事件发送到 links。
links := make(chan bool, 8)
var gate sync.Mutex
go func() {
    err := qsbridge.WatchSDK(ctx, dir, links, func(ctx context.Context) error {
        gate.Lock()
        defer gate.Unlock()
        _, err := qsbridge.RefreshSDK(ctx, dir)
        return err
    })
    if err != nil && ctx.Err() == nil {
        // 使用宿主的本地日志记录后台任务无法启动
        log.Print("QuietShift SDK watcher unavailable")
    }
}()

// 在原生更新器验证 raw 后，复用该实例的同一把锁
gate.Lock()
offer, err := qsbridge.InspectCached(ctx, dir, "app.hukerr.airpane", currentTag, raw)
gate.Unlock()
if err != nil { return err }
if offer.Tag != verifiedTag { return errors.New("QuietShift version mismatch") }
```

示例分别展示初始化与应用清单处理。实际项目把锁、通道和退出句柄保存到更新器实例。Rust 联网时可调用 `let _ = links.send(true);`。Go 事件由后台生产者发送，同时监听 `ctx.Done()`。在已有的报错处理内捕获调用失败，避免让定时检查错误中断业务。以项目实际配置的 ID、分支、目录和当前版本为准。应用标签需为三段式数字，如 `v0.2.11`。

## 让用户自选应用检查间隔

RC5 的桥接程序像计算器一样返回下一次要等多少毫秒。原生宿主持有自己的计时器，负责取消、重新安排、监听联网变化和发起检查。**只替换 SDK 目录不会让 WinDeck 设置页出现分钟选项。** Node 标准启动器的使用方法见[检查设置](../../docs/checks.md)。

| 操作 | Rust | Go |
| --- | --- | --- |
| 保存用户选项 | `set_check_interval(dir, "1m")` | `SetCheckInterval(ctx, dir, "1m")` |
| 接收计算结果 | `plan_checks(dir, failures, "normal")` | `PlanChecks(ctx, dir, failures, "normal")` |
| 关闭应用检查 | 保存 `"off"` | 保存 `"off"` |
| 恢复应用默认值 | 保存 `"default"` | 保存 `"default"` |

1. 用 `node quietshift-auto checks 15m` 配置项目默认值，再生成 `bridge`。已有启动器要更新整个桥接目录和编译进宿主的 Rust 或 Go 包。用户选择保存在普通用户的应用目录。启动时先读计划，检查用户授权和主开关，通过后才允许发请求。
2. 启动用 `startup`，离线恢复用 `online`，每轮完成后用 `normal`。连续失败时递增 `failures`，成功含 304 归零。使用 `delay_ms` 或 `DelayMs` 设置一次性定时器。值为 `None` 或 `nil` 表示不排自动检查，数值 0 则表示已到期。只有 `plan_checks` 或 `PlanChecks` 返回的延迟用于排程，保存操作本身不排程。
3. 更改设置后取消旧定时器并重新计算。若一直开启，从最近一次完成时刻扣除已过去的时间，减到 0 即检查。若从关闭切到开启，可用 `startup`。已有请求在途就等它完成再重算。不要每次刷新界面都重新抽取随机延迟。离线、主开关关闭、授权未给或计划读取失败时，先停掉自动检查。手动操作仍按应用原有权限判断。
4. 应用更新与 SDK 刷新独立。不要把用户选项同步给 `WatchSDK` 或 `watch_sdk`。计划不包含用户业务数据、密钥、网络地址或下载权限。

### WinDeck 从小时迁移到分钟

下面按 WinDeck 现有分层列出建议改动。若设置已经由 WinDeck 统一保存，明确哪一处是权威配置。推荐首次迁移后只在用户主动修改时同步桥接偏好，避免每次启动都覆盖用户刚选的值。

| 位置 | 一次性改动 |
| --- | --- |
| `src/views/SettingsView.svelte`、共享设置类型与初始值 | 用秒保存明确时长，提供 1、5、15、30 分钟，1、6、24 小时和关闭。保留老用户的非预设时长 |
| `src-tauri/src/core/types.rs`、`store.rs`、`toolbox.rs` | 新字段优先，只有旧字段时把 `update_check_interval_hours` 乘 3600 并保留原开关。读写和备份恢复都要支持。老用户的 24 小时仍为 24 小时，不强制改成 15 分钟 |
| `src-tauri/src/quietshift/mod.rs`、`schedule.rs`、`supervisor.rs` | 更新策略消息中的时间单位与能力标记。把秒数编码为 `60s` 等选项，按上述步骤刷新定时器。旧启动器只支持小时，兼容期内明确提示需要更新启动器 |
| `src-tauri/src/quietshift/qs_bridge.rs`、`src-tauri/src/core/updater.rs` | 对齐可替换宿主与固定启动器。只保留一套应用调度，保留原生验签与独立 SDK 计时。旧的普通安装器检查如果仍存在，需要按产品选择同步设置或独立标明 |

交付时用可信安装包更新固定启动器。分别验收新装、旧 24 小时、原来已关闭、恢复备份、切换到 1 分钟和恢复网络。不要通过重置用户同意记录或删除上次检查时间来缩短周期。

## 交付前验证

在生成的桥接目录下执行，第一条只读状态，第二条只检查 SDK。它们都不下载应用程序。

```powershell
.\runtime\node.exe .\start.cjs sdk
.\runtime\node.exe .\start.cjs sdk check
```

1. 用旧版应用加新安装器，确认网络断开时应用仍能正常启动。禁用应用发布或令应用端一直返回 304，确认 SDK 的检查仍会执行。
2. 用本机测试签名源模拟两个兼容 SDK 版本，核对第二次返回的 SDK 版本有变化，应用版本和窗口未变。篡改清单、使用错误 ID、停止 SDK 源，原生验证和应用启动仍须按预期处理。
3. 在 QuietShift 源码根运行 `python -B -X utf8 auto/tests/native.py` 可编译两种示例并执行上述核心调用。需要 Go、Rust 及离线可用的 serde_json 和 sha2。也可传入 `--config 路径 --manifest 路径 --current v0.2.10 --tag v0.2.11`，使用同一应用的公开配置和已签清单。测试只在临时目录替换测试 SDK 公钥。
4. 单独发布正式应用更新，确认原流程能安装、保留草稿并回退。检查安装器在升级及卸载时会正确携带或清理桥接目录。

**在线覆盖范围**以 [签名运行时列表](../maintainer/runtime-files.json) 为准。1.1.0 的 `components verify --stdin` 仅用当时固定的解码器。1.2.0 入口先在安装侧验签，再用已确认的本地 SDK 复核，回复增加 `sdk` 和 `resources`。该命令不主动访问更新源。旧入口需通过应用交付一次才能调用新逻辑。原生二进制、业务代码、Node 和安装入口依旧走原构建与安装渠道。示例通过了临时客户端测试，两个上游项目的发布包仍需分别集成验收。
