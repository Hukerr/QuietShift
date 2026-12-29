# 给已有原生更新器接入 QuietShift SDK 更新

适用于已有 Rust 或 Go 更新器、使用 QuietShift 单文件原生清单的 Windows 应用。仅在构建机复制 SDK 时，用户电脑上没有可更新的 QuietShift 运行时。下面的改动需要随原安装包交付一次。

如果软件通过 `node start.cjs` 启动，只需按[标准接入](../../docs/sdk-updates.md)打开 `compatible`，不用加第二套检查。

## 一次性打包

1. 在应用构建时取得当前版 [quietshift-auto](../quietshift-auto)，保留项目原来的 `quietshift.auto.json`、应用 ID、平台和验签公钥。不需要 `init`，也不需要把签名私钥交给客户端。
2. 在已有 `quietshift.auto.json` 的目录，用对应目标系统及架构的 Node 24.5+ 执行。示例假定把新版工具放在 `quietshift-auto/`。若项目在 `vendor/` 保留自己的发布脚本，也可以从独立的工具路径执行，旧脚本不必覆盖。

```sh
node quietshift-auto bridge ../qs-bridge --sdk compatible
```

3. 把生成的整个 `qs-bridge` 放进**可信安装目录**，另附 Node 24.5+ 及其许可证。Windows 调用示例固定使用 `qs-bridge/runtime/node.exe`。保留 `start.cjs`、`bootstrap/`、`sdk/`、`diagnostics/`、其余生成文件和许可。不要放在临时解包目录。程序加载位置必须从受信的安装目录推导，勿从更新包、当前目录或 PATH 选择可执行文件。
4. 将下面两个动作放进同一个普通用户后台任务，串行执行。应用的更新队列、托盘、单实例和启动权限保持原设计。管理员进程、服务和高权限卸载器不要运行用户缓存里的 SDK。

## 两个动作

- **定时检查 SDK**。软件启动后及之后每 6 小时执行一次，无论应用服务器是否在线、是否有正式版或返回 HTTP 304。Rust 用 `refresh_sdk`，Go 用 `RefreshSDK`。两个示例都设置 30 秒超时。失败继续使用原来的应用更新流程，稍后再试。
- **核对应用清单**。收到 `latest.qsu` 的原始字节后，在原生更新器自身的验签、单调性和平台检查之外，用 `inspect` 或 `Inspect` 检查同一批字节。它也会尝试更新 SDK。如果刚完成一次核对，可以合并这一轮的定时检查。不要在界面线程中等待。两个调用不能并发占用同一目录。

`inspect` 的结果包含应用 ID、版本、清单 SHA-256、更新可用性和 SDK 版本。包装函数会核对应用 ID 和原始字节摘要。宿主应比对标签、版本序号、入口文件、大小和文件摘要。**双方结论冲突时取消本轮安装并记录错误**。桥接程序不可用时沿用原有完整验签路径，签名失败必须拒绝。不要允许桥接结果放宽宿主现有的任何安全要求。

### WinDeck · Rust

[参考提交的更新入口](https://github.com/Hukerr/windeck/blob/8e6580b1f87f056263c24c4d599ca4813967e010/src-tauri/src/quietshift/supervisor.rs) 在 `fetch("latest.qsu")` 取得清单后调用自己的解码器。保留项目的签发脚本、Ed25519 校验、Windows 程序签名与证书检查、阻塞条件和重启恢复流程。把 [quietshift.rs](quietshift.rs) 作为独立模块 `qs_bridge.rs` 引入，使用 `serde_json = "1"` 与 `sha2 = "0.10"`。若 Tauri 正在自行交接窗口，请勿再启动第二个 Tauri 宿主。

```rust
// 后台工作线程，dir 为绝对安装路径下的 qs-bridge 目录
let sdk = qs_bridge::refresh_sdk(dir)?;

// 原生更新器取得并验证 raw 后
let checked = qs_bridge::inspect(dir, "local.windeck.desktop", current_tag, &raw)?;
if checked["tag"].as_str() != Some(verified_tag) {
    return Err(std::io::Error::other("QuietShift version mismatch"));
}
// 继续使用项目已验证的清单、证书规则和安装队列
```

### AirPane · Go

[参考提交的更新入口](https://github.com/Hukerr/airpane/blob/b54bf7ab0139413b30df52517f687b0ee6e024d3/internal/updater/quietshift.go) 在 `stage` 内读取 `latest.qsu`。保留 `c.decode(raw)`、资源校验和原有的程序交接。把 [quietshift.go](quietshift.go) 和 [quietshift_windows.go](quietshift_windows.go) 放进独立的 `internal/qsbridge` 目录。按模块路径导入并取别名 `qsbridge`，使用 Go 1.22 或更高。该项目用 `tauri` 表达单文件原生包，接入桥接程序不必改写界面。

```go
// 后台工作线程。记录结果后继续原有应用检查
sdk, err := qsbridge.RefreshSDK(ctx, dir)

// 在原生更新器验证 raw 后
offer, err := qsbridge.Inspect(ctx, dir, "app.hukerr.airpane", currentTag, raw)
if err != nil { return err }
if offer.Tag != verifiedTag { return errors.New("QuietShift version mismatch") }
```

示例为两个独立的调用位置，`sdk` 只需记录 `active` 或 `Active`。在已有的报错处理内捕获调用失败，避免让定时检查错误中断业务。以项目实际配置的 ID、分支、目录和当前版本为准。应用标签需为三段式数字，如 `v0.2.11`。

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

**覆盖范围**为 QuietShift 运行时、应用清单核对逻辑和之后兼容的桥接改进。已编译进 Rust/Go 的代码、应用业务逻辑、Node 本体、项目签发工具与引导器需要通过各自的安装或构建渠道更新。示例通过了临时客户端测试，两个上游项目的发布包仍需分别集成验收。
