# 一次接入，后续构建自动使用兼容更新

从 Auto 1.2.0 开始，接入方可以分别授权客户端和构建机。两项都默认关闭。1.1.0 及以前的工具没有 `tools` 命令。首次使用 1.2.0 时，若通道版本和随附版本相同，构建结果显示 `bundled` 属于正常情况。

| 在哪里生效 | 何时更新 | 可以自动取得什么 |
| --- | --- | --- |
| 已安装的应用 | 已启用的 [SDK 计划](sdk-updates.md)在启动、到期、恢复联网时运行 | 兼容的应用更新逻辑、资源处理和宿主适配。1.2.0 组件入口还能调用新版清单复核与下载逻辑 |
| 开发机或 CI | 下次运行 `bundle`、`bridge`、`release`、`github` 或 `tools prepare` | 签名的分块算法、下次安装用的桥接模板及原生适配源码 |
| 原生程序与固定安装文件 | 应用正常构建并交付时 | 由项目编译进 EXE 的 Go / Rust 代码、重新打包的入口。受保护目录仍需系统授权 |

## 已有项目一次配置

先用经审核的 1.2.0 或更新工具替换旧开发工具，合并本地修改。保留原有应用 ID、密钥、公钥、地址、工作流、检查间隔与授权逻辑。以下命令在 `quietshift.auto.json` 所在目录运行。不要重跑 `init`。

```sh
node quietshift-auto doctor
node quietshift-auto tools compatible
node quietshift-auto tools status
```

第二条写入 **`quietshift.tools.json`**。把它和工具基线纳入版本控制。它只属于构建项目，无需放入客户端、业务资源或设置页。若还要让客户端在应用不发版时单独升级，确认授权后再执行 `node quietshift-auto sdk compatible`。已有兼容策略可直接保留。只在机器上改配置不会改变已安装的入口。

**首次接入的新项目**可以给[常规初始化命令](getting-started.md)追加 `--sdk compatible --tools compatible`。两个参数分别控制各自的更新。

使用标准 Auto 后，原来的 `node quietshift-auto github`、`release`、`bundle`、`bridge` 命令就会自动选择工具。无需在每次发版前更新仓库里的副本、运行 `tools check` 或提交机器人生成的补丁。使用独立签发目录时，策略来自受信项目目录。自写签发脚本需要调用这些入口或 `github.cjs` 的 `deliverVerified`，直接调用底层编码函数不会触发选择。

## Rust 和 Go 项目一次接入构建步骤

在**编译前**加入符合语言的一条命令，输出到本次构建的全新目录。模板要求已有 `kind: "tauri"` 的原生应用配置。离线构建用完整的独立工具包，或从源码保留 `auto/quietshift-auto` 与同级 `auto/native`。单独复制开发目录时，将同版原生文件按 [清单](../auto/quietshift-auto/tools/files.json) 放在 `quietshift-auto/native/` 下。文件内容必须与基线摘要一致。

```sh
node quietshift-auto tools prepare go ../build-qs-go
node quietshift-auto tools prepare rust ../build-qs-rust
```

1. 每次构建只调用一次所选语言的 `prepare`。让构建系统编译输出的 `native/`，再把同次生成的 `bridge/` 及可信 Node 交给原打包流程。目录名可以每次不同。只需源文件时，`tools native go 输出目录` 直接把文件写到输出根。需要 Windows ACL 适配时选 `go-acl` 并保留[相应依赖](../auto/native/portable.md)。
2. 让应用自己的回调、服务授权、配置和补丁留在独立模块中。不得直接覆盖已有手改源码。Go 将生成的包放到构建副本的模块内。Rust 引用用到的模块，依赖版本由原项目锁定。[编译测试](../auto/tests/native.py)演示了两者如何消费生成目录。
3. 复核 `version` 和 `bridgeVersion`。构建范围与客户端范围可以不同。只有客户端的 `sdk` 策略也允许所选版本，生成的新安装目录才会采用对应模板。否则保留随工具交付的模板。要求两者同版的项目可在构建时断言相等。`prepare` 对本次源码和模板只选一次。其他独立命令会重新选择，可用精确版本控制多阶段复现。
4. 通过原应用密钥签发并测试升级。检查安装入口是否真正在用这份桥。一个旧入口只会执行原来就有的接口。自管定时器、权限程序或缺少新接口的旧入口仍需[一次迁移](../auto/native/README.md)。后续兼容更改会随下次正常构建进入程序。

### 两类已有项目

- **AirPane 类的 Go 便携程序**可保留原来的独立 SDK 定时器和业务检查。让构建步骤引用生成的原生包与桥。用现有旧版读者核对双清单及同一 EXE 的哈希。保持发布脚本中的本地补丁，迁移时避免重复签发或覆盖已有回执。
- **WinDeck 类的 Rust 监督器**要分别核实安装父进程、可替换宿主和授权入口。只认识单个 EXE 的父进程需先通过[桥接迁移或可信安装器](../auto/native/components.md)获得入口。用户态 SDK 不会把下载文件放进管理员进程。

## 控制版本与验收

| 在项目根运行 | 行为 |
| --- | --- |
| `node quietshift-auto tools status` | 只读配置、内置版和本机缓存状态 |
| `node quietshift-auto tools check` | 按当前策略检查、验签、试运行。不会签发应用 |
| `node quietshift-auto tools compatible` | 同主版本且接口兼容的更高正式版 |
| `node quietshift-auto tools patch` | 限定内置工具的主次版本 |
| `node quietshift-auto tools 1.2.1` | 精确版本示例。若高于内置版又无法从通道或已确认缓存取得，停止构建 |
| `node quietshift-auto tools off` | 禁用联网与外部工具，使用基线。旧项目未配置时也如此 |

授权开启时，构建结果中的 `tools.version`、`source`、`state` 和外部包的 `sha256` 可留作构建记录。`source` 为 `bundled` 表示使用随附基线，`signed` 表示实际选用了额外验签的包。`offline` 也可能使用已确认的缓存。通道只提供最新包。对必须复现的构建请保留相同输入、已审查的工具与签名包，不要假设新建 CI 机器已有旧缓存。

- 保持项目与应用版本不变，分别核对 `tools check` 与安装目录的 `node start.cjs sdk`。在下一次正常构建中检查实际返回版本。旧应用未调用的接口不会自行出现。
- 在构建机执行 `node quietshift-auto doctor --installed ../build-qs-go/bridge --expect bridge`。验证签名模板时需要本机对应的已确认归档，见 [Doctor](doctor.md)。用实际安装目录复测网络恢复、窗口交接和异常回退。
- 构建机先验证分块程序，再移除临时副本里的构建专用模块，加载启动和组件接口，检查健康回执。下载失败、坏签名、同版内容冲突及试运行失败不会许可新代码。兼容范围可沿用先前确认的版本或基线。实际资源校验、签发或推送失败会停止，避免换工具重复发布。不要清空版本记录来绕过隔离。

## 信任边界

开发者授权的是 [QuietShift 预置公钥](../auto/quietshift-auto/bootstrap/trust.json)签名的构建代码。工具包和运行时各自验证身份、接口、签名与版本。两者分别缓存。构建缓存按本机用户和签名身份保存在 `~/.quietshift/tools-v1/`。应用上传的构建产物不能指定工具下载地址或替换信任根。

签名的分块程序在子进程中读取声明文件的临时副本，不继承应用私钥、Git 凭据或 CI 令牌。固定签发端用原文件重算每块和整文件摘要，保留应用清单、签名和发布权限。Node 权限模型有助于减少误访问，不能隔离恶意代码。使用可信构建机，编译原生源码的步骤也应与生产签名隔离。

固定 CLI、Doctor、权限决策、配置协议、业务补丁和跨主版本变更仍需开发者审核。更改信任根、安装器或调用接口可能需要再次迁移。详见[签名通道设计](../auto/maintainer/CHANNELS.md)和[安全说明](../SECURITY.md)。
