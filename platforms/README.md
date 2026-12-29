# QuietShift Native 0.7.0

让 Python/Tk 和 Tauri 2 的单窗口应用在用户停笔时交接。每版程序运行在自己的进程中。启动器验证更新、预热新窗口，再交接应用定义的工作状态。耗时工作可以留在独立的后台进程里。

[查看两轮实测回放](replay.html)　·　[验收与复现](VALIDATION.md)　·　[织笺使用说明](example/START.md)

## 先试织笺

有 Windows x64 体验包时，完整解压 `quietshift-weave-0.7.0-win-x64.zip`，双击 `织笺.exe`。需要系统 WebView2。程序内置 Node 和 Python，不用联网。试着在画卷绘制时输入中文、选中几行，然后停笔约一秒。按顺序观察右上角的版本和下方的画师 PID。

| 版本 | 窗口 | 可以观察到的变化 |
| --- | --- | --- |
| v1 | Python / Tk | 写下手记，独立任务开始绘画 |
| v2 | Tauri | 编辑器换成 WebView，接回文字、反向选区和绘画进度 |
| v3 | Python / Tk | 字数旁新增行数 |
| v4 | Tauri | 用新序号重发 v2，复用已验证的程序资源 |

每版确认后约 4 秒提供下一版。最小化、最大化、失去焦点或仍在编辑时会等待。保持普通大小，点回编辑区并短暂停笔。切换时会短暂只读，字体和边框可能变化。**体验版退出会清除本次手记并取消未完成的绘图。请勿在此保存重要内容。**

## 在新工程试跑

开发套件 `quietshift-native-0.7.0-kit.zip` 解压到空目录。以下命令从含 `platforms` 和 `dist` 的目录运行。源码包需先按[构建说明](VALIDATION.md)生成三个包。第一次编译 Tauri 时需具备 Rust MSVC、Windows SDK、C++ 构建工具及 Cargo 依赖。下面用 PowerShell、Node 24、带 Tk 的 Python 3.11 以上版本，建议使用短路径。安装命令只读取本地 npm 包。

```powershell
$py = python -c "import sys; print(sys.executable)"
New-Item -ItemType Directory -Path .\weave-lab -ErrorAction Stop | Out-Null
Set-Content .\weave-lab\package.json '{"private":true}' -Encoding ascii
npm install --offline --ignore-scripts --no-audit --no-fund --no-save --prefix .\weave-lab .\dist\quietshift-0.6.0.tgz .\dist\quietshift-native-0.7.0.tgz
cargo build --locked --release --manifest-path .\platforms\example\tauri\Cargo.toml --target-dir .\weave-target
python -B -X utf8 .\platforms\example\prepare.py .\weave-lab .\weave-target\release\quietshift-weave.exe
node .\weave-lab\start.cjs $py
```

`prepare.py` 只用于空白练习工程。它生成临时签名密钥、构建四版并校验历史，结束后删除私钥。`start.cjs` 在独立目录按次序提供已签名的版本。自己的产品应使用持久密钥和专用缓存。

## 接入自己的应用

| 文件 | 用法 |
| --- | --- |
| `dist/quietshift-0.6.0.tgz` | 固定核心。沿用 Ed25519 签名、版本通道和 `openTasks` |
| `dist/quietshift-native-0.7.0.tgz` | npm 包，含启动器、CLI、类型和供托管窗口使用的 Tk 适配器 |
| `dist/quietshift_tk-0.7.0-py3-none-any.whl` | 独立的 Tk 模块，供 Python 项目开发、导入和类型检查，要求 Python 3.10+ 且已安装 Tk |
| `dist/quietshift-tauri-0.7.0.crate` | Rust 库，含 WebView 适配脚本与 `adapter.d.ts`。套件里的 `platforms/tauri` 可直接作路径依赖 |

稳定的 Node 启动器随初始安装交付。仅使用更新功能要求 Node 20+。独立任务需要 `node:sqlite`，建议 Node 24，最低 22.13，23 系列需 23.4。请始终从安装目录加载启动器、worker 和可信解释器。更新只替换声明的应用文件。

### Python / Tk

在自己的虚拟环境中可用 `python -m pip install --no-index .\dist\quietshift_tk-0.7.0-py3-none-any.whl` 安装。启动器以隔离模式运行固定的 `driver.py`，优先载入 npm 包自带的同版适配器，然后载入指定入口。单独双击 Python 脚本没有启动器提供的会话和协议管道。

实现可由 `run(窗口类)` 构造的类。SDK 创建 Tk 根窗口，控制显示、关闭和事件循环。应用只创建内容控件。参考[可运行的 Python 入口](example/paper.py)。

| 入口 | 宿主职责 |
| --- | --- |
| `__init__(root, host)` | 创建控件并保留 `host`。在编辑和选区变化后调用 `host.changed()` |
| `capture()`、`restore(state)` | 同步读出完整 JSON 状态，校验再恢复。拒绝不兼容数据时返回 `False` 或抛错 |
| `set_active(enabled)` | 控制可编辑性，激活后再订阅任务，停用时撤销旧订阅 |
| `is_busy()`、`health_check()` | 拖动、模态交互、业务写入时返回忙。观察期确认应用能服务时返回健康 |
| `on_job(data)` | 响应当前窗口的短请求，可返回 `Future`。关闭应用可调用 `host.quit()` |

`host.tasks` 仅在启用任务时存在。在 Tk 主线程发起请求，使用 `add_done_callback` 处理结果。等待未完成的 `future.result()` 会阻塞消息循环。窗口失活会取消未完成的界面请求，任务仍由工作进程持有。标准输入和输出保留给协议，日志请写到标准错误。

### Tauri 2

参照[示例 Cargo.toml](example/tauri/Cargo.toml)和[窗口配置](example/tauri/tauri.conf.json)。使用套件内的 `quietshift-tauri` 路径依赖，或把 crate 解压到自己的供应商目录并指向其中的 `Cargo.toml` 所在目录。示例锁定 Tauri 2.13.0。配置 `app.withGlobalTauri = true` 和空的 `app.windows`，打包本地前端，保留严格的内容安全策略。使用[库提供的 builder](example/tauri/src/main.rs)，它负责创建初始隐藏窗口和注册 IPC。不要覆盖适配器的 `setup` 或 `invoke_handler`。

页面载入 body 后只注册一次 `window.quietshift.registerState({ capture, restore, isBusy, healthCheck, onActive, onJob })`。`capture` 与 `isBusy` 同步返回。`restore`、`healthCheck`、`onJob` 可返回 Promise。`restore` 返回 `false` 会拒绝交接。编辑、光标或选区变化后调用 `window.quietshift.changed()`。仅在 `onActive(true)` 后调用任务。参照[完整前端](example/tauri/ui/view.js)和[类型定义](tauri/adapter.d.ts)。

两个框架使用相同的业务快照。织笺保存 `schema, text, start, end, backward`，位置按 Unicode 码点计，浏览器端显式换算 UTF-16 偏移。两边都校验恢复结果。滚动、撤销历史、内存和数据库仍由应用自行处理。单条协议 JSON 含信封最多 1 MiB，大文件用持久化存储和引用。

## 统一发布

在自己的**新工程**安装上面两个 npm 包，事先准备已适配的入口。下面以 `editor.py` 和打包好的 `writer.exe` 为例。先建立基础版本，再签发第一次更新以生成公钥。只升级同一框架可去掉 `--mixed`，第二版仍使用原入口或同框架的 `target`。

```powershell
npx --offline quietshift-native init my.writer python editor.py --mixed
npx --offline quietshift-native build --base
npx --offline quietshift-native target tauri writer.exe
npx --offline quietshift-native build
npx --offline quietshift-native sign
npx --offline quietshift-native publish
npx --offline quietshift-native history --verify
$py = python -c "import sys; print(sys.executable)"
npx --offline quietshift-native start --python $py
```

- `init` 默认只允许初始框架。纯 Tauri 可用 `init my.writer tauri writer.exe`，启动时省略 `--python`。允许 Python 时必须提供可信解释器绝对路径。应用 ID 使用 1 至 128 个小写字母、数字、点、下划线或连字符，以字母或数字开头。不同平台和架构分别使用专用 ID 与更新目录。
- `target` 后依次列框架、入口、其他资源文件。路径相对工程根目录，使用正斜线。最多 256 个普通文件，共 2 GiB，入口非空。清单绑定操作系统和 CPU 架构。分块通常在 128 KiB 到 1 MiB 之间，尾块可更小。发布者和客户端均校验 SHA-256。签名包上限 16 MiB。框架、解释器、参数和工作模块的许可由安装端决定。
- 默认的开发私钥首次签名时创建于用户主目录下 `.quietshift/signing`，路径与工程目录、应用 ID 相关。请私下备份。可在签名前将 `QUIETSHIFT_SIGNING_KEY` 设为工程和发布目录外的 Ed25519 PEM 文件绝对路径。迁移工程时保持原公钥和历史，指向原私钥。禁止把私钥放进发布物。
- `publish` 在本机目录先写资源块和不可变归档，最后替换 `latest.qsu`。`--dir` 可另写到专用目录。线上使用可信 HTTPS 静态源，先上传 `blocks/`，最后切换 `latest.qsu`。设置安装配置 `runtime.updateUrl` 为完整 HTTPS 地址，服务端支持强 ETag、Range 和 If-Range 时可减少重复传输。`serve --cert SERVER.pem --key SERVER.key --port 0` 仅监听本机回环，TLS 私钥也须在工程和发布目录之外。
- `rollback 2` 生成一个更高序号的草稿，之后执行 `sign` 与 `publish`。旧序号永远不会被重新启用。`version` 是发布序号，`origin` 是原构建序号。`history --verify` 校验本机历史。实际发布请用自己的受控服务，示例只做本地发布。
- 安装端保留可信 `quietshift/config.json`、`release.pem`、`base.qsapp` 和 `base.qsapp.blocks/`，以及运行环境和启动器。发布工作区的 `.release/` 仅供构建。安装目录、签名公钥和缓存需要由可信权限保护。基础镜像的真实性由安装渠道保证。签名通过的 Python 和原生程序拥有当前用户权限，必须信任发布者。

## 启动器与任务

`openProject` 读取安装配置。`openNative` 可显式提供 `appId, frameworks, baseFile, publicKey, version, updateUrl, cacheDir`，可传一到四把 PEM 公钥。下面是启动器中调用的函数。传入独立、私有、可写的绝对路径 `dataDir`，并将 [weave.cjs](example/weave.cjs) 放在启动器旁边。

```js
const path = require('node:path')
const { openTasks } = require('quietshift')
const { openProject } = require('quietshift-native')

async function launch(root, dataDir, python) {
  const service = openTasks({
    directory: path.join(dataDir, 'jobs'),
    worker: path.join(__dirname, 'weave.cjs')
  })
  try {
    return await openProject({
      root, python, cacheDir: path.join(dataDir, 'updates'),
      tasks: { service, types: ['panorama'], allowSubmit: true },
      onPhase(s) {
        if (s.closed || s.failed) service.close()
      }
    })
  } catch (error) {
    service.close()
    throw error
  }
}
```

`app.check()` 返回排队序号或 `null`。实际生效看 `app.status()`、`onPhase` 和 `onRelease`。默认启动时检查，之后每 30 分钟一次。`checkInterval: 0` 关闭自动检查。默认发布等待 750 ms，编辑空闲 700 ms，交接后观察 3 秒。`onProgress` 提供本次传输的下载、复用和验证字节数。`onHost` 含框架、PID、发布和原构建序号。

`app.job(data)` 绑定调用时的活动窗口，返回含 `result` 的对象。`app.checkpoint()` 返回最近已接收的状态与边界。业务需要重启后恢复时自行安全保存，在下次启动传入 `initial`。`app.close()` 关闭窗口与更新通道。`service.close()` 仅断开任务客户端。织笺离线演示在退出时另行明确取消自己的任务。

| 调用 | Python / Tk | Tauri 前端 |
| --- | --- | --- |
| 提交或接回 | `host.tasks.submit('sunset', 'panorama', None)` | `qs.tasks.submit({key:'sunset',type:'panorama',input:null})` |
| 补读事件 | `host.tasks.read('sunset', cursor, 64)` | `qs.tasks.read('sunset', cursor, 64)` |
| 读取状态 | `host.tasks.get('sunset')` | `qs.tasks.get('sunset')` |
| 浏览、取消 | `list(limit)`、`cancel(key)` | `list(limit)`、`cancel(key)` |

表中 `qs` 为 `window.quietshift`。只允许当前窗口访问白名单中的任务，提交和取消需分别打开 `allowSubmit`、`allowCancel`。同一任务键重复提交时类型和输入必须匹配。按事件 `seq` 递增处理，用 `page.next` 继续读取，直到 `page.done`。单页上限 64 条，另有 192 KiB 事件字节限制。更新后没有旧画面的窗口应从头重绘或恢复配套的持久化画面。工作进程自身崩溃时已运行任务会被标记中断，外部副作用由业务做幂等处理。

当前验证范围是 Windows x64 上的单窗口应用。没有自动改写任意已有程序，也没有系统安装器、商用授权决定或对外发布。交接失败会恢复旧版和已收到的状态。试用时产生的外部写入不会自动撤回。
