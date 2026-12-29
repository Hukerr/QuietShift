# QuietShift for Node.js · 0.2.0

适用于 Node.js 20+、Electron 主进程和后端服务。支持 ESM、CommonJS 和 TypeScript 声明，无运行时第三方依赖。在已有 `package.json` 的应用目录中安装本地包。

```sh
npm install ./quietshift-0.2.0.tgz
```

## 本地跑通一次更新

首次在发布机生成密钥。准备好内容为 `{"unitPrice":80}` 的 `rules.json` 后，运行下面的命令。演示时可以在同一临时项目里完成。实际发布只把 `public.pem` 放入客户端，私钥单独保管。

```sh
npx --no-install quietshift keygen secret.pem public.pem
npx --no-install quietshift sign secret.pem com.example.checkout.rules.v1 1 rules.json rules.qsu
npx --no-install quietshift verify public.pem com.example.checkout.rules.v1 rules.qsu
```

将以下内容保存为 `app.mjs`，执行 `node app.mjs`。首次输出 `activated` 和 `240`，再次启动则从本地缓存恢复，检查返回 `unchanged`。

```js
import { readFile } from 'node:fs/promises';
import { openUpdater } from 'quietshift';

const rules = await openUpdater({
  id: 'com.example.checkout.rules.v1',
  source: './rules.qsu',
  publicKey: await readFile('./public.pem', 'utf8'),
  cacheDir: './app-data/checkout-rules',
  fallback: { unitPrice: 100 },
  intervalMs: 0,
  prepare(bytes) {
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!Number.isSafeInteger(data?.unitPrice) || data.unitPrice < 0) throw Error('Invalid price');
    return Object.freeze({ unitPrice: data.unitPrice });
  },
  onError: error => console.warn(error.message),
});

try {
  console.log(await rules.check());
  console.log(await rules.run(rule => rule.unitPrice * 3));
} finally {
  await rules.close();
}
```

CommonJS 使用 `const { openUpdater } = require('quietshift')`。TypeScript 可按需导入 `Updater<T>`、`UpdaterOptions<T>`、`UpdaterStatus` 和 `ShiftResult` 类型。`prepare` 的输入按 `Uint8Array` 声明，具有独立的 ArrayBuffer，可安全转移到 Worker。

## 接入持续运行的应用

生产环境将 `source` 换成不跳转的 HTTPS 静态文件地址，去掉示例中的 `intervalMs: 0` 和手动检查。把服务器的整个生命周期放进 `try`，先停止接收请求、关闭迭代器，再在 `finally` 中关闭更新实例。每次发布递增序号，上传完整文件后再替换固定地址。

| 选项 | 含义 |
| --- | --- |
| `id`、`source` | 唯一组件 ID，以及 HTTPS 地址或文件路径，均为字符串 |
| `publicKey` | PEM SPKI 公钥字符串，换钥期间可用 1 至 4 个字符串组成的数组 |
| `cacheDir` | 本机私有目录，每个组件和实例独占，避免网络盘 |
| `fallback`、`baseVersion` | 必填的内置实例及其序号，序号默认 0 |
| `mode` | 默认 `'live'`，设为 `'next-start'` 只暂存，下次初始化再准备 |
| `intervalMs`、`timeoutMs` | 成功后轮询间隔默认 3600000 毫秒，0 关闭自动检查。HTTPS 超时默认 15000 毫秒 |
| `maxInstances` | 0 表示不限，默认 0。也可指定至少为 2 的安全整数，限制活跃、保留和清理中的组件总数 |
| `requireConfirmation` | 默认 false。开启时保留上一版，等待宿主确认或回滚 |
| `prepare(bytes, version)` | 默认解析 UTF-8 JSON。可异步加载、校验和预热，返回独立实例，失败时自行清理并抛错 |
| `dispose(value, version)` | 可异步释放资源，旧实例最后一个任务结束后调用，也适用于内置组件 |
| `onError(error)` | 接收自动检查、启动恢复、辅助缓存和清理错误。主动检查失败需要调用方捕获 |

`await rules.check()` 返回 `activated`、`staged` 或 `unchanged`。并发调用共用同一次检查。`rules.version`、`rules.stagedVersion` 可读取序号。`rules.status()` 返回冻结的快照，包含 `version`、`stagedVersion`、`highestVersion`、`trialVersion`、`confirmedVersion`、`activeTasks`、`retiring`、`pauseReason`、`checking`、`lastCheckedAt`、`lastResult`、`consecutiveFailures` 和 `closed`。

`pauseReason` 为 `'capacity'` 时实时更新已满额，为 `'trial'` 时等待试运行决策。两种情况主动检查均返回 `unchanged`，跳过源访问。暂停解除后，已经到期的后台检查自动补查最新包。`null` 表示没有这两种暂停原因。上限按组件个数计算，不限制单个组件的内存开销。

### 流式任务

`run` 持有组件直到回调返回或其 Promise 完成。若回调直接返回一个生成器，实际迭代可能还没开始。用 `stream` 将生命周期延长至迭代结束。下面代码放在上方 `try` 中。

```js
const amounts = rules.stream(async function* (rule, version) {
  for (const count of [1, 2, 3]) yield { version, total: rule.unitPrice * count };
});
for await (const row of amounts) {
  console.log(row);
  if (row.total > 100) break;
}
```

第一次 `next()` 时绑定版本。`for await` 提前退出会调用迭代器的 `return()`。手动迭代时应在 `finally` 中 `await amounts.return()`。如果上游在等待网络，先用宿主的 `AbortSignal` 取消它，避免关闭一直等待。

### 试运行

将 `requireConfirmation` 设为 true 后，在启动恢复及检查后执行以下决策。示例的价格上限是宿主业务规则。自动轮询时宿主也需要定期观察试运行状态。

```js
const candidate = rules.status().trialVersion;
if (candidate !== null) {
  const ok = await rules.run((r, v) => v === candidate && r.unitPrice <= 1000);
  if (ok) await rules.confirm(candidate);
  else await rules.rollback(candidate);
}
```

两种决策都要求传入序号，已过期的决策返回 false。确认写盘失败会抛错，仍可重试或回滚。未确认就退出时下次恢复原版，曾尝试的序号不会自动重试。试运行期间新任务已使用候选组件，不能用它代替生效前的兼容性检查。

不要在当前实例的 `prepare`、`dispose` 或错误回调中等待新的更新操作。`close()` 会等待在途检查、所有任务和资源回收，应从任务和回调外部调用。同步耗时工作会阻塞事件循环，建议放到 Worker 或子进程。
