# QuietShift Desktop v0.2.0 预览版

应用有新版本时，正在写的内容和已开始的工作如何保留？本目录给出了一个可运行的方案。一个常驻的 Node.js 启动器负责验签、启动第二个进程和接收业务快照。两个版本各自运行。用户短暂停笔时，新窗口接手，原进程把已接到的工作做完再退出。用户不必确认每个版本或重启整套应用。

桌面扩展依赖 [QuietShift v0.2.0](../README.md)。核心 SDK、Python 包和既有发行文件保持原样。桌面扩展目前供本地开发与集成验证。

## 先试用

已构建的 Windows x64 项目可以直接双击 `desktop\start.cmd`。分发包为 `dist\quietshift-desktop-0.2.0-win-x64.zip`，完整解压后双击其中的 `start.cmd`。需要 Node.js 20+ 和 WebView2 Runtime。详细步骤见 [体验说明](DEMO.md)。

打开「随手笺」，输入中文、拉动滚动条或反向选中文字。右上角显示版本，右下角显示进程号。8 秒后自动检查，也可以点「立即体验」。输入法还在选字、窗口失焦、最小化或最大化时会等候。回到普通窗口，结束选字并停笔约 600 毫秒，留意 PID 和版本变化。v2 会在草稿右上角实时显示非空行数和汉字数。这个[统计模块](features/statistics.js)只打进新版程序，交接后从草稿中重新计算。同时，原进程接到的统计任务会返回旧版结果。如果等待时间较长，旧任务可能在交接前就已完成。

**草稿仅用于临时体验，关闭即清空。** 每次都在独立临时目录中从 v1 开始，常规 SDK 接入可用固定缓存保留已确认版本。体验包自带签名的 v2 和演示公钥，无需联网。样品没有 Windows 发布者代码签名。

## 三种接入方式

| 宿主 | 载荷与边界 | 代码 |
| --- | --- | --- |
| Tauri 2 | 两个独立编译的 Rust EXE，各自内嵌前端，使用系统 WebView2 | [Rust 入口](hosts/tauri/src/main.rs) |
| Electron | 两个独立主进程，整体切换主程序、隔离的 preload 与页面，使用已有 Electron 运行时 | [主进程](hosts/electron/main.cjs) · [桥接](hosts/electron/preload.cjs) |
| Python/Tk | 用 Python CLI 签发单文件程序，保留同机单调时钟的起点、暂停时长、圈数和最近一圈 | [计时器](tk/host.py) · [启动器](timer.cjs) |

随手笺共享[界面和状态格式](ui/view.js)，所以两个框架之间也能交接。Tk 计时器使用自己的状态格式。旧后台工作独立完成，任务返回值带原 PID 和版本。大体积单文件可使用签名引用和本地制品目录。

## 给接入方

在独立项目中安装 `dist/quietshift-0.2.0.tgz` 和 `dist/quietshift-desktop-0.2.0.tgz`。完整用法见 [SDK 说明](sdk/README.md)、[类型声明](sdk/index.d.ts)、[进程协议](PROTOCOL.md) 和 [安装后调用示例](tests/consumer.cjs)。源码归档中只提供源文件，先用 `python -B tools/build.py` 构建核心包，再按下文构建桌面扩展。

1. 给要更新的应用准备稳定启动器、内置宿主、预置公钥、唯一组件 ID 和独占缓存目录。`launch` 必须启动实现协议的直接子进程，使用独立的标准输入输出管道。内置程序和运行时由应用安装包提供。
2. 应用实现隐藏准备、快照、恢复、启用、检查及退出。约定哪些内容可以接手，哪些工作留给旧进程。请在输入法组合、拖拽、保存、支付等操作期间报告繁忙。生产应用须设计双向兼容的状态结构和退出前持久化。
3. 用 [CLI](../node/bin.cjs) 在可信发布环境签署每个新版。下例从项目根目录执行，先构建了 `desktop/build/notes-v2.exe`。密钥示例只用于本地实验，正式分发请隔离发布机并保护私钥。
4. 将签好的更新文件放到本机的受控路径或无重定向的 HTTPS 地址。应用只需设置 `source` 并启动。生产默认后台检查。示例用本地文件，体验包构建时用一次性密钥签发，运行时无需私钥。
5. 在 `onPhase` 中记录进程与阶段，在 `onError` 中处理异常。按 `status().version` 判断接单版本，按 `status().updater.confirmedVersion` 检查提交进度。若稳定进程死亡，启动器报告 `failed`，由应用决定是否保存状态并退出。

```powershell
node node/bin.cjs keygen private.pem release.pem
node node/bin.cjs sign private.pem quietshift.notes.tauri.win-x64 2 desktop/build/notes-v2.exe notes.qsu
node node/bin.cjs verify release.pem quietshift.notes.tauri.win-x64 notes.qsu
```

| 选项 | 默认值与含义 |
| --- | --- |
| `baseVersion` | 1，内置程序的正整数发布序号。 |
| `source`、`publicKey` | 文件路径或 HTTPS 地址，以及 1 至 4 个 Ed25519 公钥。 |
| `baseFile`、`extension` | 内置文件路径。候选默认在 Windows 上使用 `.exe`，其他系统为空，脚本可选 `.cjs`、`.py`。 |
| `assetDir`、`maxBytes` | 设置目录开启签名引用模式，单文件默认限 512 MiB。直接载荷另受 16 MiB 整包上限。 |
| `initial` | 可选的 `{state,bounds}`，用于从业务存储恢复工作。 |
| `intervalMs` | 默认一小时，启动后先检查一次。0 关闭轮询。 |
| `timeoutMs`、`jobTimeoutMs` | 单次控制请求和 HTTPS 默认 15 秒，应用任务默认 120 秒。 |
| `idlePollMs`、`observeMs` | 等待期间每 250 毫秒询问一次，切换后默认观察 3 秒。 |

## 等待输入时收到更新的版本

v0.2.0 的 `app.check({ signal })` 支持撤回后台候选。最早发起该轮检查的调用方可以传入 `AbortController` 的信号。后续并发调用仍共享同一个 Promise。自动轮询的用户可以保持原有调用方式。

应用自己管理连续发布时，设置 `intervalMs: 0`。新包到来后，先验签、核对组件和版本，保存待用包。若版本更高，可调用前一次检查的 `abort()`。不要提前覆盖本轮正在读取的文件。等检查结束、`status().updater.pauseReason` 清空后，再对最新文件调用 `check`。保持原窗口的任务和编辑可用，已隔离的版本不得重新发布。

若窗口已进入 `switching`，本轮会先完成交接与观察，健康检查或确认失败仍正常回退。若最后一次快照不同，SDK 会恢复旧版交互并重新等待，此时隐藏的候选可以再次被撤回。详见[协议边界](PROTOCOL.md)与[调用示例](sdk/README.md)。

## 从源码复现

以下命令从项目根目录执行。Node.js 20+ 和 Python 3.10+ 用于开发，Python 需有 `cryptography>=42`，计时器还需 Tk。核心进程测试在 Node.js 上运行，不需要 GUI。

```powershell
node --test desktop/tests/desktop.test.cjs
node desktop/timer.cjs --self-test
node desktop/timer.cjs
```

计时器正常启动后，试着记一圈或暂停，约 6 秒后检查新版。Windows 交互测试需要普通前台桌面。Tauri 需要 Rust、MSVC C++ 构建工具和 WebView2。项目固定了 `Cargo.lock`，直接调用 Cargo，无须全局安装 Tauri CLI。Electron 需要设置已经安装的运行时路径。

```powershell
node desktop/build-hosts.cjs tauri
node desktop/build-hosts.cjs electron
$env:QS_ELECTRON = 'C:\Tools\electron\electron.exe'
node desktop/demo.cjs tauri
node desktop/demo.cjs electron tauri
node desktop/tests/windows.cjs
```

演示参数按旧版和新版顺序填写，省略新版时沿用旧版框架。`--self-test` 自动检查并退出。`QS_LAB` 可指向自定义的构建输出目录。窗口测试覆盖四种切换及两个候选崩溃场景，单独运行可以用 `node desktop/tests/windows.cjs electron electron crash`。请将测试窗口保持在前台，避免与其他窗口自动化并行。

```powershell
python -B desktop/release.py build
python -B desktop/release.py verify --lab desktop/build
python -B desktop/release.py test --types --gui
```

打包只用已经编译的 Tauri v1、v2。`--lab` 指定其他二进制输出目录。`verify` 逐文件比对桌面 SDK、源码 ZIP、体验目录和体验 ZIP，独立验签并核对 Windows x64 格式。`test` 另跑进程测试、隔离的 npm 离线安装、本机 HTTPS 获取签名引用和重启后的条件请求。`--types` 需 npm 缓存有 TypeScript 5.9.3、@types/node 20.19.39 及其依赖。`--gui` 额外启动 Tk 和从 ZIP 新解压的 Tauri 演示。完整验收范围见 [验收记录](VALIDATION.md)。

## 使用限制

- 需要应用主动适配。常驻启动器、系统 WebView2、Electron 运行时、Python 解释器和系统安装目录均保留。不能给任意运行中的 EXE 自动搬运内存或重绑定原生窗口句柄。
- 交接包括短暂只读期。旧版与新版可能短暂同时存在。焦点策略、输入法、屏幕缩放和跨显示器移动会影响感受，无法承诺每个键盘事件和画面帧都无缝衔接。
- 候选在观察期内崩溃时，可恢复启动器已经收到的状态。任一侧刚产生、仍在通信途中的内容可能丢失。整个启动器死亡只保证基于已确认程序重开，草稿持久化由业务负责。
- 只运行受信任的已签名程序。应用需要保护内置公钥、安装路径和用户缓存，满足平台代码签名、更新服务以及许可要求。不要用这个示例绕过系统平台的安全确认。
