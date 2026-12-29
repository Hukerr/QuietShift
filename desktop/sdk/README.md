# QuietShift Desktop v0.2.0

供 Node.js 20+ 启动器使用的桌面宿主交接预览版。需要同项目的 `quietshift@^0.2.0`。在自己的项目里安装两个本地包。TypeScript 项目还需要与目标 Node.js 版本兼容的 `@types/node`。

```powershell
npm install --offline --ignore-scripts .\dist\quietshift-0.2.0.tgz .\dist\quietshift-desktop-0.2.0.tgz
```

## 最小启动器

假设随包提供 `notes-v1.exe` 和受信任的 `release.pem`，本机已有签名包 `notes.qsu`。示例中的应用必须实现下文协议。实例独占私有缓存，生产环境请按用户、平台、架构和渠道分开目录。为发布者的程序授予的权限与启动器相同。

```js
const { openDesktop } = require('quietshift-desktop');
const { spawn } = require('node:child_process');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

async function main() {
  const app = await openDesktop({
    id: 'quietshift.notes.tauri.win-x64',
    publicKey: await readFile('release.pem', 'utf8'),
    source: path.resolve('notes.qsu'),
    baseFile: path.resolve('notes-v1.exe'),
    cacheDir: path.join(os.homedir(), '.my-notes', 'win-x64'),
    launch: ({ file, folder }) => spawn(file, [], {
      cwd: folder, stdio: ['pipe', 'pipe', 'inherit'],
    }),
    onEvent(name) {
      if (name === 'quit') void app.close().catch(console.error);
    },
    onError: console.error,
  });
  process.once('SIGINT', () => void app.close().catch(console.error));
}
main().catch(console.error);
```

`openDesktop` 等待启动窗口就绪。默认立即在后台检查，然后每小时再查。`intervalMs: 0` 关闭自动检查。`app.check()` 并发共享同一次检查，只有交接和观察通过并写入缓存后才返回 `activated`，未更新或容量已满时返回 `unchanged`，失败拒绝 Promise。`app.status()` 的顶层版本与 PID 跟随前台宿主。嵌套 `updater` 在预热时可能已经指向候选。

`app.job(data)` 将一项任务送到当时接单的进程，返回 `{version, pid, result}`。超时仅停止等待，已发生的副作用不能撤回。`app.checkpoint()` 返回最近收到的 `{state, bounds}` 副本或 `null`。`app.close()` 阻止新工作、取消待切换状态并等待在途任务和回收。稳定宿主死亡会进入 `failed`，应用应报告故障并关闭启动器。请参考 [类型声明](index.d.ts)。

## 撤回等待中的候选

当应用自己验签、排队和触发检查时，建议关闭默认轮询。以下函数接收已经打开的实例和当前尝试的控制器。收到更高的可信版本后，调用方可以执行 `controller.abort()`。使用同一份信号比较原因，其他错误继续上报。

```js
async function tryRelease(app, controller) {
  const { signal } = controller;
  try {
    return await app.check({ signal });
  } catch (error) {
    if (signal.aborted && error === signal.reason) return 'withdrawn';
    throw error;
  }
}
```

这里的 `withdrawn` 是示例返回值。SDK 本身在成功撤回时会以 `signal.reason` 拒绝 Promise。仅发起检查的调用方可撤回这轮检查。调用前就已取消的信号不会开始新检查。撤回不会强制打断正在进行的下载和握手。进入 `switching` 之后优先完成眼前的交接和观察。若最后快照不一致而回到等待状态，撤回仍可生效。已经写下的试运行序号会保留，应使用更高的序号继续。下一轮开始前还需等待旧进程释放容量。

## 宿主约定

每个进程使用独占的标准输入和输出传递 UTF-8 JSON 行，日志写入标准错误。每行至多 1 MiB。请求 `{id,method,params}`，应答 `{id,result}` 或 `{id,error}`。`hello` 返回 `{protocol:'quietshift/desktop/1',version,pid}`。`restore` 隐藏恢复，`snapshot` 返回 `{state,bounds}` 或 `{busy:true}`。收到 `afterFocus` 时在读取快照的同一轮暂停编辑。`show` 获取焦点，`hide` 隐藏，`engage` 启用编辑，`health` 检查窗口，`freeze` 暂停并返回快照，`job` 处理应用任务。除快照、冻结、握手和任务之外的成功响应为 `true`。宿主可主动发 `{event:'state',data}`、`{event:'quit'}` 等事件。标准输入 EOF 时退出。

完整协议、Tauri 和 Electron 示例、签发流程与测试见配套源码包的 `desktop/PROTOCOL.md` 和 `desktop/README.md`。大文件可用 `inspect(file)` 生成包含字节数和 SHA-256 的描述，再签署描述并指定 `assetDir`。外部文件须提前放入该目录，名称为 `<sha256>.blob`。SDK 在私有会话目录中复制并验证后才启动。

本包不包含安装服务或系统权限提升。要保留用户工作，应用须能导出并恢复兼容的状态，正确处理文件锁、数据库、未完成操作和崩溃后的持久化。不要在会话目录保存长期数据。
