# QuietShift

**像平常一样发布新版本。用户写完手上这句话，软件就可以切到新版。**

QuietShift 是一个免费、MIT 开源的桌面应用更新 SDK。支持 **Electron、Tauri 2 和 Python/Tk**。默认走 GitHub Releases，也能连接你自己的 HTTPS 更新源。无需注册服务或部署管理后台。

[**1.1.0 正式版**](https://github.com/Hukerr/QuietShift/releases/tag/v1.1.0) · [开发者工具包](https://github.com/Hukerr/QuietShift/releases/download/v1.1.0/quietshift-auto-1.1.0-kit.zip) · [Windows x64 演示](https://github.com/Hukerr/QuietShift/releases/download/v1.1.0/quietshift-auto-1.1.0-win-x64.zip) · [源码及原生示例](https://github.com/Hukerr/QuietShift/releases/download/v1.1.0/quietshift-auto-1.1.0-source.zip)

[本机试跑](#本机试跑) · [接入自己的软件](docs/getting-started.md) · [按框架看示例](docs/frameworks.md) · [发版和排错](docs/releasing.md) · [WinDeck 实例](https://github.com/Hukerr/windeck/blob/85e56cedf000815f29e476ee55e64a627bbe183a/docs/quietshift.md)

| 更新前，用户正在写便笺 | 更新后，草稿还在，新增字数统计 |
| --- | --- |
| ![晴笺更新前](auto/evidence/note1.png) | ![晴笺更新后](auto/evidence/note2.png) |

上图来自 Windows 上的 [Tauri 晴笺演示](auto/demo)。下面的简版便笺使用 Python/Tk，克隆后即可运行。

## Windows 便携版与 Go 原生接入

**1.1.0 新增便携版双清单。** 一个 EXE 兼任主程序、管理员助手和服务时，可用 [便携版迁移指南](auto/native/portable.md) 和 [可运行的验签示例](auto/native/examples/verify.go)。构建一次，按原应用密钥同时签发 `latest.qsu` 和 `components.qsu`，在更新分支用一次快进提交发布，共用分块。旧用户沿原地址升级，无需额外制作迁移程序。

已有 Go / WebView2 监督器可以单独引入离线验签，也可复用下载、备份、试用、回退和进程中断恢复。系统服务仍需项目的受信管理端配合。用 [Doctor](docs/doctor.md) 分开检查项目配置、宿主调度、签名清单和运行回执，保留用户选择的应用周期。

## 让 AI 维护已接入的项目

把下面这段话交给应用项目里的编程助手。它会先定位现有配置和真正负责定时检查的代码，再核对安装包。

> 阅读 https://github.com/Hukerr/QuietShift/blob/main/auto/quietshift-auto/AGENTS.md ，先核对本项目现有 QuietShift 接入、可信版本和安装方式。启用兼容的 SDK 更新，启动时检查，之后每小时检查，恢复联网时补查。SDK 更新在后台进行，用户界面不显示周期。保留软件自身更新频率、用户选择、应用签名和本地补丁。检查原生宿主是否仍有旧定时器。若一个 EXE 承担多个角色，先检查现有双清单签发和可信授权路径，比较官方 portable 方案与现有实现，勿重复造轮子或降低校验。运行 doctor、打包并验证，把实际配置位置和复测命令写进项目文档。

[AI 维护手册](auto/quietshift-auto/AGENTS.md) 随工具包分发。以后在应用根运行 `node quietshift-auto doctor` 可只读查看项目配置。已有 Rust 或 Go 更新器还需同步修改并重新编译宿主。[原生迁移步骤](auto/native/README.md)

## 本机试跑

**Windows x64 快速体验**。下载上方演示 ZIP，完整解压后双击 `自动更新演示.exe`。在晴笺里输入几句话，再停几秒。字数统计出现时，草稿和光标应当还在。演示使用包内的两个版本，关闭后清空草稿。

**从源码试跑**。准备 Git、Node.js 24.5+、带 Tk 的 Python 3.11+ 和可用的图形桌面。

```sh
git clone --branch v1.1.0 --depth 1 https://github.com/Hukerr/QuietShift.git
cd QuietShift
node examples/quickstart/run.cjs
```

1. 在 **便笺 1.0.0** 写几句话，光标放在文字中间。
2. 约 7 秒后，脚本在本机签发 `v1.0.1`。让便笺保持前台，暂停输入几秒。
3. 标题变为 **便笺 1.0.1**，字数统计出现，原文和光标保留。继续打字即可。

示例用临时密钥、本地文件和两个真实进程完成交接，无需 GitHub 账号、npm 安装或联网。**关窗会清空演示草稿。** [查看例子和自检方式](examples/quickstart/README.md)

## 接入自己的软件

**只做一次**。让程序支持保存与恢复窗口状态，把 [`auto/quietshift-auto`](auto/quietshift-auto) 整个文件夹复制到你的应用仓库根目录，再从那里运行适合自己项目的一条命令。

| 项目 | 初始化命令 | 从这里看代码 |
| --- | --- | --- |
| Electron 单窗口、CommonJS | `node quietshift-auto init` | [主进程](integration/leaf/main.cjs) · [交接脚本](auto/quietshift-auto/sdk/quietshift-electron/templates/hooks.js) |
| Python/Tk | `node quietshift-auto init --kind python --entry main.py --file edition.py` | [便笺入口](examples/quickstart/main.py) |
| Tauri 2，Windows x64 示例 | `node quietshift-auto init --kind tauri --entry app.exe` | [Rust 入口](auto/demo/src/main.rs) · [前端](auto/demo/ui/note.js) |

命令从 Git 的 `origin` 识别你的公开仓库。按[完整步骤](docs/getting-started.md)核对文件清单、保存签名密钥、配置 GitHub Actions，把带启动器的首版交给用户。旧用户需要先装一次接入后的版本。

**以后照常发版**。在自己的 GitHub 仓库发布 `v1.0.1` 这样的正式 Release。工作流把签名清单和资源块写到独立的 `quietshift-updates` 分支。客户端启动后检查，运行中默认间隔 15 分钟。检查时间还受随机偏移、网络和缓存影响。

## 启动器、管理员助手和程序可以一起更新吗

**Windows、Linux 原生应用可选择多组件更新。** 例如主程序要求管理员助手至少 v0.2.12，发布清单却带着 v0.2.10，工具会拒绝签发。客户端先下载缺少的内容，再将整套新版试运行。健康检查失败时恢复旧组合和最近收到的界面状态。

普通用户目录里的版本可以直接交接。写受保护目录时请求系统授权，拒绝后继续用旧版，后台不反复弹窗。固定验签入口仍由可信安装器维护。旧版 WinDeck 只认识单个 `windeck.exe`，需要通过一次桥接更新启动迁移。仅升级 SDK 不会改写已安装的管理员助手。

[WinDeck 故障分析与接入步骤](auto/native/components.md) · [发布、权限与恢复边界](auto/quietshift-auto/components/DESIGN.md) · [跨版本实测](auto/VALIDATION.md)

## 用户能选多久检查一次应用更新吗

可以。新项目在 `init` 后加 `--interval 15m --checks-ui`，再把设置页接到 [检查间隔接口](docs/checks.md)。支持秒、分钟、小时或关闭，修改后立即生效。已安装程序也能在安装目录运行 `node start.cjs checks 1m` 改为每分钟检查，`node start.cjs checks default` 恢复默认。

本机可运行 `node examples/quickstart/run.cjs`，试试先选「关闭」，等控制台显示新版已发布，再选「1 分钟」。重新开启时会先检查一次。已有自管启动器的应用请看 [WinDeck 和 AirPane 接入步骤](auto/native/README.md)。

## 应用不发版时，QuietShift 也能更新吗

**可以，默认关闭，由开发者开启。** 从 RC4 到 1.0.0 的标准引导器启用 `compatible` 后，可以独立接收签名的 1.1.0 运行时。内置 1.0.x 且选择 `patch` 的应用会留在 1.0 系列。应用版本保持不变。

**要使用这次新增的双清单和 Doctor**，请更新开发机与 CI 的[工具包](https://github.com/Hukerr/QuietShift/releases/download/v1.1.0/quietshift-auto-1.1.0-kit.zip)。Go 和 Rust 接口在[源码包](https://github.com/Hukerr/QuietShift/releases/download/v1.1.0/quietshift-auto-1.1.0-source.zip)的 `auto/native/`，需要编译进应用。

尚未开启的项目可在应用仓库运行 `node quietshift-auto sdk compatible`，再用原密钥重打并分发一次带新引导器的安装包。固定启动器、开发工具和需要系统授权的组件仍由应用方交付。

从 RC6 起，标准启动器启用该功能后，QuietShift 在应用启动时检查一次自己的 SDK，之后默认每小时检查，检测到恢复联网时补查。只有开发者通过 `sdkInterval` 配置频率。应用设置页不展示这个选项，用户关闭应用更新检查也不影响它。

[标准项目的迁移步骤与版本锁定](docs/sdk-updates.md) · [WinDeck、AirPane 等 Rust / Go 更新器](auto/native/README.md) · [维护者如何签发 SDK](auto/maintainer/README.md)

## 它怎么保住用户正在做的事

- 启动器在后台验签，复用已有资源，提前启动隐藏的新窗口。用户仍可在原窗口继续工作。
- 应用报告空闲后，旧窗口提供草稿、选区等状态。新版恢复状态，切换前再次核对，期间若有新编辑则推迟交接。
- 新窗口通过试运行检查后才确认更新。试运行期失败会尝试恢复旧窗口和最近收到的状态。已确认版本有问题时，用更高版本号发布修复。

**适用条件**是你能修改应用入口、定义哪些状态需要保留，并允许两个版本短暂并存。切换时进程会改变，可能有短暂焦点或输入停顿。任意 EXE、进程内存、未提交的数据库事务和系统运行时无法自动迁移。涉及单实例、托盘、长任务或 SQLite 时，请先看[接入边界](docs/frameworks.md)。

## 遇到更新错误

先写入**本机日志**。弹窗展示原因、排查建议和准备公开的摘要。选择「仅保留本地」或关窗不会发送。只有你确认后，才会使用你的 GitHub 账号向 [Hukerr/QuietShift](https://github.com/Hukerr/QuietShift/issues) 报告这一次错误。可直接用已登录的 `gh` 发送，也可在浏览器里编辑后提交。

运行 `node auto/quietshift-auto preview` 可安全试用弹窗，不会发帖。[查看日志、稍后反馈和隐私说明](docs/diagnostics.md)

## 项目状态与入口

当前正式版为 **QuietShift Auto 1.1.0**。Windows x64 已做窗口交接与故障恢复实测。Linux 有协议及发布测试，其他桌面环境还需在你的目标机器验收。先选一个测试应用，再逐步推给真实用户。

- [发版、私有 HTTPS、回退与排错](docs/releasing.md) · [安全说明](SECURITY.md) · [验证记录](auto/VALIDATION.md)
- [组件更新与流式任务](examples/stream.mjs) · [持久后台任务](integration/TASKS.md) · [分块传输](integration/TRANSFER.md)
- [需要分组灰度或健康统计时使用 Studio](studio/README.md) · [仓库结构、测试与贡献](CONTRIBUTING.md)

QuietShift 原创代码采用 [MIT 许可](LICENSE)，允许免费使用、修改、分发和商用。分发时请保留许可和版权声明。[第三方来源](CONTRIBUTING.md#第三方来源)遵循各自的许可。
