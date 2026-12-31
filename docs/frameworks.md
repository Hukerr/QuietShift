# 把窗口交给新版本

QuietShift Auto 的标准入口是一个常驻 Node.js 启动器。它先运行首包里的程序。更新到达后，启动器用同一套接口预热另一个进程，等旧窗口允许切换，再交给新窗口。**最重要的接入工作，是告诉应用什么可以恢复，什么时候能交接。**

| 你在维护什么 | 推荐入口 |
| --- | --- |
| Python/Tk 表单、编辑器 | [跟着可运行的便笺改](#pythontk) |
| Electron 单窗口、本地页面 | [导出窗口工厂，补齐状态钩子](#electron) |
| Tauri 2，可让适配器创建窗口 | [Rust 适配器和前端状态](#tauri-2) |
| 已有单实例、托盘、多个命令的应用 | [看 WinDeck 的取舍](#复杂应用与-windeck) |
| 只更新规则、模板或插件 | 先读 [Node 组件 SDK](../node/README.md) 或 [Python 组件 SDK](../python/README.md)，无需切换窗口 |

## Python/Tk

[main.py](../examples/quickstart/main.py) 是整个入口。应用通过 `quietshift_tk.run(Note)` 接收 `root` 和 `host`，由适配器创建 Tk 根窗口和运行事件循环。用 `node <安装目录>/start.cjs` 启动时会自动载入适配器。

| 入口 | 实现建议 |
| --- | --- |
| `capture()` | 同步返回可编码为 JSON 的状态。包含文档标识、未保存内容、光标和必要的界面位置 |
| `restore(state)` | 检查类型、长度和状态格式，恢复后验证。无法接手时返回 `False` |
| `set_active(enabled)` | 只有活动窗口可接受输入、注册全局资源或写数据 |
| `is_busy()` | 有模态对话框、事务或无法安全中断的操作时返回 `True` |
| `health_check()` | 确认界面可用、关键控件和业务数据就绪。失败时返回 `False` |
| `host.changed()` | 修改后通知启动器最新状态，便于试运行失败时恢复。只在 Tk 主线程调用 |

`on_job` 用于处理启动器发来的业务请求。便笺示例用它读取状态做自检。标准输入输出用于进程通信，日志写到 stderr。正式应用需要同时兼容前一版的快照和可能回退到旧版的场景。

`--entry` 指向 Python 文件，额外脚本、图片等用 `--file` 逐个列出。以真实解释器而非 Windows venv 转发器启动，确保依赖在该解释器的隔离模式 `-I` 下可用。需要多窗口和 SQLite 协调，可研究 [Assist](../assist/README.md) 的独占写入和控件状态恢复。

## Electron

可以直接复制 [折页示例](../integration/leaf) 到测试项目。它的 [package.json](../integration/leaf/package.json) 使用 CommonJS 入口，在 `files` 里明确列出脚本、样式和唯一的 HTML 页面。主进程同步返回一个尚未显示的窗口。

```js
const { BrowserWindow } = require('electron');
const path = require('node:path');

exports.createWindow = function createWindow({ show, preload }) {
  const win = new BrowserWindow({
    show,
    webPreferences: {
      preload, sandbox: true, contextIsolation: true, nodeIntegration: false
    }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  return win;
};
```

1. 被导入时不要自动调用 `app.whenReady()` 创建第二个窗口。需要保留独立运行入口时，参考[示例主进程](../integration/leaf/main.cjs)。
2. 在项目根目录运行 `node quietshift-auto init`。检查生成的 `quietshift-hooks.source.js`。默认脚本适合一个 `textarea`，示例见[状态钩子](../auto/quietshift-auto/sdk/quietshift-electron/templates/hooks.js)。
3. 换成自己的控件时同步修改 `capture`、`restore`、`isBusy` 和 `healthCheck`。React/Vue 应恢复业务状态和组件状态，避免下一次渲染覆盖刚写入的 DOM。通过 `window.quietshift.changed()` 报告程序内产生的状态变化。
4. HTML 要有一个 `</body>`，允许加载本地的 `quietshift-hooks.js`。SDK 会在打包时注入脚本。若页面依赖原有 preload、IPC 权限或远程导航，请先评估与[受限宿主](../auto/quietshift-auto/sdk/quietshift-electron/host.cjs)的兼容性。

在本地和 CI 中先打包依赖，再把实际产物写进清单。不要传 `node_modules`、ASAR、通配符或目录。Electron 运行时随首包部署。Windows 实测版本为 44.8.0。

## Tauri 2

单窗口项目可从 [晴笺入口](../auto/demo/src/main.rs)、[前端代码](../auto/demo/ui/note.js) 和 [Tauri 配置](../auto/demo/tauri.conf.json) 开始。仓库里有两个时期的适配器，建议用 [`studio/tauri` 0.7.1](../studio/tauri)。

1. 将 `studio/tauri` 整个目录复制到应用的 `src-tauri/quietshift-tauri`。在 `src-tauri/Cargo.toml` 的 `[dependencies]` 中添加 `quietshift-tauri = { path = "quietshift-tauri" }`。示例构建用 Tauri 2.13.0。开发和 CI 使用同一锁文件。
2. 在 `tauri.conf.json` 中设置 `app.windows` 为 `[]`、`app.withGlobalTauri` 为 `true`。适配器创建标签为 `quietshift` 的隐藏窗口。保留本地资源、IPC 和内容安全策略，限制不受信任页面。
3. 使用下面的入口。适配器已经提供 setup 和 invoke handler，另行覆盖它们会影响通信。需要自定义命令的应用应整合注册逻辑，并测试初始化链路。

```rust
fn main() {
    quietshift_tauri::builder("我的应用", 900.0, 640.0)
        .run(tauri::generate_context!())
        .expect("无法启动");
}
```

4. 页面就绪后调用一次 `window.quietshift.registerState({ capture, restore, isBusy, onActive, healthCheck })`。每次用户编辑后调用 `window.quietshift.changed()`。接口见[类型声明](../studio/tauri/adapter.d.ts)。晴笺里的 `healthCheck` 对特定演示版本做了断言，移植时请换成业务可用性检查。
5. 先构建前端和正式应用本体，在项目根目录准备 `app.exe`。执行 `node quietshift-auto init --kind tauri --entry app.exe`。若二进制不在 Git 中，在生成的工作流 **Sign and deliver 之前**补上相同构建步骤，把产物放到指定路径。更新对象是已适配的程序本体。单宿主方案的安装器和运行时由原安装渠道维护。应用私有运行时也可纳入[原生组件集合](../auto/native/components.md)。

## Go / WebView2 与便携 EXE

自行管理窗口和进程的原生应用可复用 [Go 组件校验与更新事务](../auto/native/portable.md)，无需再启动一套 Tauri 窗口。先检查旧版是否能直接运行这份 EXE，区分用户入口、管理员进程与服务的权限。若已存在业务监督器，保留现有停机条件、远控和传输状态、托盘与单实例交接。受保护的安装和激活仍由本机可信入口负责。

## 复杂应用与 WinDeck

若实际启动的管理员助手仍停留在首装版本，先看[旧入口与串流指令不兼容的原因及迁移步骤](../auto/native/components.md#windeck-迁移步骤)。

[WinDeck](https://github.com/Hukerr/windeck) 是 Windows 上的实际接入案例。它复用了 QuietShift 的更新清单签名、资源块和更新分支，使用自己的 Rust 宿主管理单实例、托盘、窗口和数据交接。它还验证项目签名，并由受控的签名工作站发版。它的检查周期、运行时和授权流程与标准 Auto 模板不同。

- [WinDeck 接入文档](https://github.com/Hukerr/windeck/blob/85e56cedf000815f29e476ee55e64a627bbe183a/docs/quietshift.md)
- [升级验证记录](https://github.com/Hukerr/windeck/blob/85e56cedf000815f29e476ee55e64a627bbe183a/docs/quietshift-validation.md)

正式接入前，先回答几个问题。

- **同时启动两个版本会发生什么？** 让稳定入口负责单实例、托盘和热键。新版预热时不能抢占锁或触发外部副作用。
- **写了一半的内容放在哪？** 让快照携带未保存内容、选区和位置。协议帧上限 1 MiB，较大文档用稳定的本地存储和版本化引用。不要在快照中携带密钥。
- **后台任务归谁所有？** 对话、上传、转码等可放到独立进程，用任务 ID 和游标重连。参考[后台任务](../integration/TASKS.md)。仅启用 Auto 不会自动搬迁已有线程或套接字。
- **退回旧版还能读新数据吗？** SQLite 保证同一时间只有一方写入。数据库迁移需向后兼容。试运行时避免不可逆迁移和重放已提交操作。

[继续做首包和首次发版](getting-started.md) · [桌面交接协议](../desktop/PROTOCOL.md)
