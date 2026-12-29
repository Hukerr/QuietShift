# QuietShift 0.6 · 让长任务跨版本继续

[四项任务实测回放](workload-report.html)　·　[验收依据](VALIDATION.md)　·　[接入 Electron](README.md)　·　[Node 示例](tasks/example.cjs)

如果关掉窗口后还需要继续生成、传输或编码，就把这项工作交给 `openTasks`。Node.js 启动器和每一版窗口都可以退出。任务在另一个本机 Node.js 进程里执行，进度和结果写入 SQLite。新客户端用相同任务键接回工作，也能补读自己离线期间的事件。

## 两分钟体验

解压 `quietshift-electron-0.6.0-kit.zip`，在里面的 `QuietShift-Electron-0.6.0` 目录打开 PowerShell。建议用 Node 24。这个示例只安装本地核心包，不需要 Electron、模型、密钥或网络。

```powershell
cd .\tasks
npm install --offline --ignore-scripts --no-save ..\quietshift-0.6.0.tgz
node example.cjs
node example.cjs 3
```

第一个命令行程序计算 [worker.cjs](tasks/worker.cjs) 本身的 SHA-256，每读取 64 字节报告一次。第二次运行沿用 `example:1`，从第 4 条进度开始读，最后拿到同一份结果。也可以在看到第 3 条进度后按 Ctrl+C，再运行第二条。传入的游标不能大于已经写入的条数。要发起另一份工作，请使用新的业务键。示例数据保留在当前目录的 `.quietshift-example` 中。

## 选择运行位置

| 业务需要 | 接口 | 进程结束时会怎样 |
| --- | --- | --- |
| 一次计算依赖当前窗口和该版代码 | `updater.job(data)` 与 `onJob` | 正常交接会等待原任务完成。窗口进程意外退出可能中断任务。 |
| 流式对话、上传、导出需要在窗口关闭后继续 | `openTasks` 与独立工作模块 | 客户端关闭后继续执行，队列清空后工作进程退出。结果仍可读取。 |
| 整机离线、断电、跨设备后仍必须继续 | 业务服务端、幂等请求与远端任务查询 | 本机进程无法在关机后执行。用持久业务键找回服务端状态。 |

每个任务目录只有一个活动工作进程。`concurrency` 限制同时运行的异步处理函数数目。CPU 密集计算请放到工作线程或受控子进程，避免阻塞其他任务、取消检查和队列。窗口切换只影响观察者，独立处理器的版本在交付时固定。

## 在启动器中创建任务

下例沿用 `tasks/worker.cjs`。与示例文件放在一起，用 Node.js 运行。处理器用 `emit` 写入进度，接收 `signal` 处理取消。返回的结果和事件可以使用不同的 JSON 结构。

```js
const path = require('node:path');
const { openTasks } = require('quietshift');
const service = openTasks({
  directory: path.resolve('.quietshift-example'),
  worker: require.resolve('./worker.cjs'),
  concurrency: 2,
});

async function readAll() {
  const key = 'example:1';
  const { created } = service.submit({ key, type: 'digest', input: { source: 'example' } });
  console.log(created ? '新任务' : '原任务');
  for await (const page of service.watch(key, { after: 0 })) {
    for (const event of page.events) console.log(event.seq, event.data);
    if (page.done) console.log(page.task.state, page.task.result, page.task.error);
  }
}

readAll().catch(console.error).finally(() => service.close());
```

- 业务键代表一次用户意图。先把键保存在业务记录里，再提交。断线、超时或升级后复用同一个键。不要每次渲染时生成新键。不同账户、应用和运行环境使用不同的目录。
- `key` 与 `type` 长度均为 1 至 128 个字符，须以英文字母或数字开头，后续允许英文字母、数字、点、下划线、冒号、连字符。`type` 对应工作模块自己导出的处理函数名。
- 同键且类型、输入一致，`submit` 返回 `created: false` 和原任务。输入对象的字段顺序不影响匹配，数组顺序会影响。冲突直接报错，已完成、已取消、已清理的键也不会重复使用。
- 处理函数签名为 `async (input, { key, type, signal, emit }) => result`。输入必须提供，无参数可传 `null`。`emit(value)` 同步提交事件并返回递增序号。函数结束前应等待所有文件写入和外部操作结束。避免回调在任务结束后继续写事件。

## Electron 只接入必要权限

先按[接入指南](README.md)生成项目模板。将固定的 `worker.cjs` 放到稳定启动器 `quietshift/start.cjs` 旁，随安装包交付，不放进更新镜像。正式项目给每个账户指定独立的 `directory`。下面沿用模板已导入的 `path` 和 `config`，演示由启动器提交、当前页面只读的接法。

```js
// 加在 new QuietShift(...) 前
const { openTasks } = require('quietshift');
const service = openTasks({
  worker: require.resolve('./worker.cjs'),
  directory: path.join(require('node:os').homedir(), '.quietshift-jobs', config.runtime.appId),
});
service.submit({ key: 'example:1', type: 'digest', input: { source: 'example' } });
process.once('exit', () => service.close());
```

把下列属性放入 `new QuietShift({ ... })` 的选项中。若启动器本身长期驻留，请在项目会话结束时主动调用 `service.close()`。

```js
tasks: { service, types: ['digest'] },
```

在 `hooks.js` 中把以下逻辑放到已有 `registerState` 调用前，并在已有的钩子对象内增加 `onActive: monitor`。只注册一次钩子。该例更新窗口标题。每个新窗口从零开始读取，事件里的累计字节数可以直接覆盖旧值。

```js
let generation = 0;
let cursor = 0;
async function monitor(active) {
  const mine = ++generation;
  const tasks = window.quietshift.tasks;
  if (!active || !tasks) return;
  while (mine === generation) {
    try {
      const page = await tasks.read('example:1', cursor, 64);
      if (mine !== generation) return;
      for (const { seq, data } of page.events) {
        document.title = '已读取 ' + data.bytes + ' / ' + data.total + ' 字节';
        cursor = seq;
      }
      if (page.done) {
        document.title = '任务状态 ' + page.task.state;
        return;
      }
      if (page.next < page.task.seq) continue;
    } catch (error) {
      if (mine === generation) console.error(error);
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
}
```

任务接口在启用后才挂到 `window.quietshift.tasks`。只有当前接管的主页面可以调用。隐藏预热、`restore` 回调和已退出交接的窗口无权读取。`onActive(false)` 时让正在等待的请求失效，避免返回值覆盖新版数据。此钩子也可能在试运行阶段、交接重试或回退时再次触发。处理器不会等待页面确认版本。不要把扣费动作绑在激活事件上。

- 页面异步接口为 `list(limit)`、`get(key)`、`read(key, after, limit)`。需要新增或取消任务时才在启动器中分别开启 `allowSubmit: true` 和 `allowCancel: true`，对应 `submit(request)` 和 `cancel(key)`。两项写权限默认关闭。类型白名单必填，最多 128 种，适用于此页面能看到的所有任务。
- 每个窗口最多同时等 12 个请求，每个请求序列化后最多 40000 字节，回复超时 8 秒。提交回复丢失时先用原键查询。不要把其他用户的作业放在同一目录或把敏感参数、密钥发给页面。单靠类型过滤无法隔离不同账户。
- 增量文字需同时保存已渲染内容和游标，或让新页面从零重建。游标只在应用成功消费一条事件后推进。任务进度变化无需调用 `changed()`，否则定时进度可能延迟空闲交接。应用草稿单独用快照和业务存储保存。

## Node.js 客户端

| 方法 | 语义 |
| --- | --- |
| `get(key)` | 详情，包括当前状态、最新序号 `seq`、工作 PID、结果和错误。不存在时为 `null`。 |
| `list(limit, types)` | 按创建顺序从新到旧返回摘要，不含输入和结果。默认 50，范围 1 至 200。可先按 1 至 128 个类型过滤。 |
| `read(key, after, limit)` | 获取序号严格大于 `after` 的事件。默认游标 0、每页 32 条，最多 64 条或 192 KiB 事件数据。用 `next` 续读，`next < task.seq` 时继续翻页。读完终态的所有事件才有 `done: true`。 |
| `watch(key, options)` | 异步迭代读取，支持 `after`、`pollMs` 和 `signal`。追平后默认每 80 毫秒检查一次，范围 10 至 60000 毫秒。中止订阅只停止本次观察。 |
| `cancel(key)` | 排队任务直接取消，执行中任务转入 `cancelling`。协作式取消依赖处理器响应 `AbortSignal`。已完成的真实结果可能先于取消生效。 |
| `redact(key)` | 仅清理终态任务的事件、结果与错误。仍保留键、输入摘要和必要元数据。不能再用 `read` 读取。不等同于物理擦除或数据库压缩。 |
| `close()` | 断开当前客户端，停止订阅。多次调用安全。其他窗口、客户端和工作进程可以继续运行。 |

## 故障和收费操作

SQLite 事务先持久化认领，再运行用户代码。状态从 `queued` 转为 `running`，最终为 `completed`、`failed`、`cancelled` 或 `interrupted`。取消请求会先进入 `cancelling`。工作进程异常消失时，下次连接或查询识别到进程已结束，会把已认领且还没有最终结果的任务标记为 `interrupted`，保留已提交的事件。只对尚未认领的排队任务启动新进程。

**`interrupted` 表示外部结果未知。** 服务端可能已接受请求，但本机未记录返回值。将稳定业务键传给支持幂等的服务端，按服务商的查询接口核对订单或请求状态。确认可以重试后由业务决定如何继续。SDK 可阻止同一任务库内同键重复执行，无法给任意第三方承诺一次扣费，也不能撤销已生效的远端操作。清空任务目录、换键、另一台机器各自提交都会脱离本机去重范围。

## 运行限制和部署

- 需要 Node.js 22.13+、23.4+ 或 24+ 的 `node:sqlite`。使用独立 Node.js 启动器，避免放在可能终止整棵进程树的沙箱或自动清理任务组里。Windows 与 Linux 非图形测试的具体版本见[验收记录](VALIDATION.md)。普通组件更新保持 Node 20 门槛。
- `directory` 和 `worker` 都必须为绝对路径。使用专有本机目录，不要用网络盘、同步盘、链接或可被其他账户写入的路径。数据库使用 WAL 与 FULL 同步，不加密。限制 ACL，避免把密钥放在输入、事件、结果和错误里。输入在终态时置空。长期运行要设置清理策略并监控磁盘。
- 工作进程按需创建，工作目录为任务目录，程序资源通过 `__dirname` 定位。目录绑定入口模块内容摘要和并发数，工作入口或并发数改变时拒绝连接。先排空队列，再迁移到新目录并保留旧键的业务去重记录。入口摘要不覆盖依赖，请统一管理整个可信安装。不要让页面指定任意可执行文件、路径、命令或地址。
- 并发数默认 2，范围 1 至 32，排队和执行中的任务合计最多 512 个。每项输入、每条事件、最终结果各为不超过 32 KiB 的普通 JSON。每个任务最多 100000 条事件，事件数据共 32 MiB。单份 JSON 的嵌套深度最多 32，所有节点合计最多 8192。建议批量报告进度，大文件交给业务存储，事件只写偏移、摘要或受控引用。
- SDK 同步使用本机 SQLite。写事务争用可能令调用方等待最多约 4 秒的锁超时，请在启动器使用，避免阻塞 UI。活性检查依据本机 PID。若 PID 已被其他程序复用，会保守等待。工作处理器卡死时由业务用超时、取消和故障监控处理。系统强制结束全部进程、断电、磁盘损坏及外部服务不可用均需额外恢复措施。
