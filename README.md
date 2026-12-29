# QuietShift

**像平常一样发布新版本。用户写完手上这句话，软件就可以切到新版。**

QuietShift 是一个免费、MIT 开源的桌面应用更新 SDK。支持 **Electron、Tauri 2 和 Python/Tk**。默认走 GitHub Releases，也能连接你自己的 HTTPS 更新源。无需注册服务或部署管理后台。

[下载源码 ZIP](https://github.com/Hukerr/QuietShift/archive/refs/heads/main.zip) · [本机试跑](#本机试跑) · [接入自己的软件](docs/getting-started.md) · [按框架看示例](docs/frameworks.md) · [发版和排错](docs/releasing.md) · [WinDeck 实例](https://github.com/Hukerr/windeck/blob/85e56cedf000815f29e476ee55e64a627bbe183a/docs/quietshift.md)

| 更新前，用户正在写便笺 | 更新后，草稿还在，新增字数统计 |
| --- | --- |
| ![晴笺更新前](auto/evidence/note1.png) | ![晴笺更新后](auto/evidence/note2.png) |

上图来自 Windows 上的 [Tauri 晴笺演示](auto/demo)。下面的简版便笺使用 Python/Tk，克隆后即可运行。

## 本机试跑

准备 Git、Node.js 24.5+、带 Tk 的 Python 3.11+ 和可用的图形桌面。建议先在 Windows x64 上体验。

```sh
git clone https://github.com/Hukerr/QuietShift.git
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

**以后照常发版**。在自己的 GitHub 仓库发布 `v1.0.1` 这样的正式 Release。工作流把签名清单和资源块写到独立的 `quietshift-updates` 分支。默认客户端启动时检查，运行中每 15 分钟检查一次，实际到达时间还受网络和缓存影响。

## 应用不发版时，QuietShift 也能更新吗

**可以，由开发者一次性开启。** 已有标准 Auto 项目先换成 RC4 或更新的工具目录，在应用仓库运行 `node quietshift-auto sdk compatible`，再用原密钥重打并分发一次带新引导器的安装包。之后用户的应用版本可以保持不变。兼容的 SDK 正式版会独立验签，更新检查逻辑运行中接手，完整宿主在下次自然启动时使用新版。默认关闭。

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

当前候选版为 **QuietShift Auto 1.0.0-rc.4**。Windows x64 已做窗口交接与故障恢复实测。Linux 有协议及发布测试，其他桌面环境还需在你的目标机器验收。先选一个测试应用，再逐步推给真实用户。

- [发版、私有 HTTPS、回退与排错](docs/releasing.md) · [安全说明](SECURITY.md) · [验证记录](auto/VALIDATION.md)
- [组件更新与流式任务](examples/stream.mjs) · [持久后台任务](integration/TASKS.md) · [分块传输](integration/TRANSFER.md)
- [需要分组灰度或健康统计时使用 Studio](studio/README.md) · [仓库结构、测试与贡献](CONTRIBUTING.md)

QuietShift 原创代码采用 [MIT 许可](LICENSE)，允许免费使用、修改、分发和商用。分发时请保留许可和版权声明。[第三方来源](CONTRIBUTING.md#第三方来源)遵循各自的许可。
