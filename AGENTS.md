# QuietShift · 给编程助手的入口

## 在应用项目里接入、升级或调设置

先读随工具交付的 [Auto 接入手册](auto/quietshift-auto/AGENTS.md)。用应用仓库作为工作目录。先定位发布脚本、实际安装的启动入口和计时器，再选择接入路径。即使应用配置写了 `"kind": "tauri"`，也可能由 Go 或 Rust 自行管理更新。

| 任务 | 入口 |
| --- | --- |
| 希望 CI、打包和原生编译自动使用兼容的 QuietShift 改进 | [构建策略和编译前步骤](docs/build-updates.md) |
| 应用已有 `quietshift.auto.json`，需要检查或修改 | [只读核对与命令表](auto/quietshift-auto/AGENTS.md) |
| 希望 QuietShift 自己更新，普通用户看不到 SDK 间隔 | [SDK 策略与后台检查](docs/sdk-updates.md) |
| 启动器、管理员助手、服务或 DLL 落后，正在迁移单文件用户 | [原生多组件、权限与 WinDeck 迁移](auto/native/components.md) |
| 一个 EXE 同时供旧客户端、管理员助手或服务使用 | [Go 离线核验、双清单和便携事务](auto/native/portable.md) |
| 排查 Doctor 警告、版本回执和权限差异 | [证据分级与排查命令](docs/doctor.md) |
| 正在改 WinDeck、AirPane 或自管更新器 | [原生迁移、网络恢复与验收](auto/native/README.md) |
| 应用想让用户选择软件版本检查频率 | [应用检查设置](docs/checks.md) |
| 第一次接入，尚无受信入口 | [首次接入](docs/getting-started.md) · [框架适配](docs/frameworks.md) |
| 软件已经发布，客户端没收到 | [发布与排查](docs/releasing.md) · [本机诊断](docs/diagnostics.md) |

**开发者要求“改 QuietShift 自己的检查周期”时，只改 SDK 通道。** 保留软件自身的检查周期、用户选择和授权。不要把 SDK 策略、周期和运行记录放进用户设置或前端消息。更新已接入项目时保留应用身份、信任、签名、业务补丁和交接逻辑，跳过 `init`。

应用已接入时，先辨认究竟是哪一份程序被用户双击、谁持有单实例和授权入口。旧端可以直接运行新 EXE 时选 `portable`。旧宿主与新安装器必须分开时保留 `legacyBridge`。普通 Electron、Tk 或没有迁移需求的项目不加双清单。1.1.0 的便携版签发和 Doctor 需要更新开发工具，原生接口需要应用重新编译。分别核对工具、安装包和在线运行时。不得把适配器声明或匹配回执当成操作系统已通过验收。

## 在 QuietShift 仓库里开发

- 当前开发工具在 `auto/quietshift-auto/`。从本仓库运行测试，从应用根目录运行配置命令。`doctor` 是开发工具，客户端的 `start.cjs` 不提供这个命令。
- `bootstrap/` 随可信安装包分发。可在线更新的运行时由 `auto/maintainer/runtime-files.json` 列出。更改 `sdk/` 中生成的内容时同步检查 `auto/deps.py` 的生成规则。
- 按 [贡献指南](CONTRIBUTING.md) 和 [实测说明](auto/VALIDATION.md) 验证。要给 QuietShift 本身发版时再读 [维护者步骤](auto/maintainer/README.md)。给应用接入时不需要 QuietShift 的维护者密钥。
- 输出中列出实际改动、执行过的检查、仍需安装器交付或真机验收的部分。不要输出凭据、私钥、用户内容或未脱敏诊断。需要外发报告时保留逐次确认。
