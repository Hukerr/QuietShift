# QuietShift 0.6.0

Node.js 20+。保留 `openUpdater`、`openReleaseChannel` 和原有的 `keygen`、带参数的 `sign`、`verify`。签名格式与 0.2.0 一致。仅提供本地 npm 包。

## 独立后台任务

`openTasks({ directory, worker, concurrency: 2 })` 在稳定的 Node.js 启动器中使用。启用时需要内置 `node:sqlite`，推荐 Node 24，最低 22.13（23 系列需 23.4）。未启用时组件和发布功能仍可运行在 Node 20。`directory` 是当前用户、应用、账户独占的本机绝对目录。`worker` 是固定、可信的绝对路径，指向导出处理函数的 `.cjs` 文件。进程按需创建，队列排空后退出。

```js
// worker.cjs
exports.count = async ({ n }, { emit, signal }) => {
  if (!Number.isSafeInteger(n) || n < 1 || n > 100) throw Error('Invalid count');
  for (let i = 1; i <= n; i++) {
    signal.throwIfAborted();
    emit(i);
    await require('node:timers/promises').setTimeout(100, undefined, { signal });
  }
  return n;
};
```

```js
// start.cjs
const { openTasks } = require('quietshift');
const client = openTasks({
  directory: require('node:path').resolve('my-jobs'),
  worker: require.resolve('./worker.cjs'),
});
async function main() {
  const key = 'example:first';
  const { created } = client.submit({ key, type: 'count', input: { n: 40 } });
  console.log(created ? '已提交' : '已接回');
  for await (const page of client.watch(key)) {
    for (const e of page.events) console.log(e.seq, e.data);
    if (page.done) console.log(page.task.state, page.task.result);
  }
}
main().catch(console.error).finally(() => client.close());
```

执行 `node start.cjs`，在完成前退出读者并用相同目录再次启动。`watch(key, { after: 10 })` 可跳过已消费的 10 条事件，直接读取下一条。`get`、`list(limit, types)` 和 `read(key, after, limit)` 同步查询。`cancel` 申请协作取消，`close` 仅断开本客户端。`redact` 清理终态记录的事件、结果和错误，仍保留键和输入摘要。目录绑定工作模块文件的摘要及并发数，升级这些配置前必须排空并规划迁移。

同键、同类型、同规范化 JSON 参数复用任务，冲突时报错。先持久化认领，再执行处理器。执行进程死亡后，下次连接或查询会把已认领任务标为 `interrupted`。不要盲目重提付费操作，向支持的远端传递相同幂等键并核对最终状态。SDK 无法替远端承诺只扣一次费。输入、事件、结果均需普通 JSON，每项最多 32 KiB。每个任务最多 100000 条事件、合计 32 MiB。数据库不加密。完整说明及示例见开发套件的 `TASKS.md` 和 `tasks/`。

## Electron 项目发布

安装同版本的 `quietshift-electron@0.6.0`，进入已安装 Electron 的项目目录，确认 `package.json` 已声明入口和准确的文件清单。首次运行 `npx --offline quietshift init`。检查状态钩子后可执行 `npx --offline quietshift build --base` 固定初始应用。编辑源码后执行以下命令。

```powershell
npx --offline quietshift build
npx --offline quietshift sign
npx --offline quietshift publish
npx --offline quietshift history
```

`build` 为更新分配更高整数序号。首次 `sign` 可用 `QUIETSHIFT_SIGNING_KEY` 指定项目外已有的 Ed25519 私钥路径，未配置时首次签名生成本机开发密钥，请妥善备份。`publish` 默认部署到 `quietshift/feed/latest.qsu`，可通过 `--dir` 另选本机专用目录。`rollback 2` 以旧版内容生成新序号的草稿，之后仍需签发和发布。用 `npx --offline quietshift --help` 查看命令。小应用只需分发 `latest.qsu`。使用分块格式时，还需在同一目录提供 `blocks/<散列>.qsb`。先同步资源，最后原子替换签名清单。`history --verify` 会重新读取发布目录和本地历史所引用的所有块。

## 独立使用调度器

`openReleaseChannel(options, openTarget)` 接受 `id`、`source`、`publicKey`、`cacheDir` 和异步工厂。公钥传 PEM 内容或 1 至 4 项的 PEM 数组。工厂接收已指定本地选中包和关闭轮询的配置，返回拥有缓存锁、再次验签、支持撤回与试运行的桌面宿主。建议将受控配置最后展开。类型见 `index.d.ts`。

```js
const { openReleaseChannel } = require('quietshift');
const { openDesktop } = require('quietshift-electron');
async function connect(channelOptions, hostOptions) {
  return openReleaseChannel(channelOptions, controlled =>
    openDesktop({ ...hostOptions, ...controlled }));
}
```

- `await channel.check()` 只等待这轮获取、验签和排队，包括必要的分块传输。新入队时返回整数序号，无变化时返回 `null`，失败时拒绝。禁止并行调用 `target.check()` 或独立关闭目标。用 `target.job()` 投递业务工作。
- 默认立即尝试获取，`intervalMs` 默认 1800000，设 0 时仅恢复已排队的本地内容。`quietMs` 默认 750，`timeoutMs` 默认 15000。单位为毫秒。支持本地文件和 HTTPS，无重定向。失败时自动重试，首次等待不超过 250 毫秒，指数增加至最多 30 秒或设定的轮询间隔。签名文件最大为 16 MiB。Electron 适配器将大资源分块独立传输。
- `queued` 表示验签和落盘完成，`selected` 表示开始尝试，`superseded` 表示撤回，`activated` 表示通过观察并确认，`quarantined` 表示已尝试且失败。`onRelease` 观察这些事件，`onError` 接收后台错误。手动检查的错误由调用者处理。
- 暂停交接时仍可接收新版本。已进入焦点切换或观察的版本会先完成当前尝试。`channel.status()` 显示待处理、尝试中和最高序号。`target.status()` 显示真实前台和已确认版本。`await channel.close()` 停止轮询并关闭目标。不要在应用自身尚未完成的任务里等待关闭。

同一用户、组件、平台和渠道独占一个私有本机缓存。`queued.qsu` 保留最新已验证的选择，重启后重新验签。`selected.qsu` 为单次检查提供稳定内容。`current.qsu` 和 `trial.qsu` 分别记录已确认和已尝试的版本。不得把外部更新源指向这些文件。首次接入请使用全新目录。重发修复必须提高整数发布序号。

## 大资源准备

使用 Electron 时，`QuietShift` 自动接入分块传输。自定义宿主可实现 `stageRelease(body, context)`。核心验证签名、组件和序号后才调用它。离线恢复时 `context.offline` 为 true，只校验本机已有资源。在线下载先调用 `await context.begin()` 保存已验签的 `download.qsu`，然后按块检查 `signal` 和 `await context.probe()`，全部资源就绪后调用 `await context.probe(true)`。新版本到达时让异常原样向外传播。准备成功才会替换队列。独立使用 `openUpdater` 仍按原协议传递单个载荷。

`release.etag` 将条件请求标记绑定到 HTTPS 地址及签名文件的 SHA-256。重启命中 304 仍需完成剩余下载。下载意图独立于已确认版本，失败后允许继续相同序号与原始内容，或改用更高序号。`context.retained()` 提供准备、试运行和已确认版本的已验签内容，便于清理缓存时保留必要资源。
