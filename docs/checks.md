# 让用户选择多久检查一次更新

QuietShift Auto 从 **1.0.0-rc.5** 起支持运行中更改应用检查间隔。默认 **15 分钟**。普通用户可选 1 分钟、5 分钟、15 分钟、30 分钟、1 小时、6 小时、24 小时、关闭或跟随应用。开发者可以提供自己的选项。

[在电脑上试一下](../examples/quickstart/README.md) · [设置页代码](#接入应用的设置页) · [WinDeck 和 AirPane](../auto/native/README.md#让用户自选应用检查间隔)

## 软件周期选项可以保留 6 小时

应用设置页可提供 `1m`、`5m`、`15m`、`30m`、`1h`、`6h`、`24h` 和 `off`。这组选择只决定应用清单何时检查。便携版取两份清单仍是一次应用检查，不要为每份指针各设一个计时器。SDK 计划由开发者配置，默认 1 小时，用户关闭应用检查后仍独立运行。

用新版 [Doctor](doctor.md) 一起检查后端和设置页。只含 `<option value="6h">6 小时</option>` 的选项无需删除。若 `SIX_HOUR_LITERAL` 指向 SDK 任务或 `SDK_PER_APP_CHECK` 指向检查回调，复核是否应改用 `native --sdk-plan` 和缓存检查。用户界面不接收 SDK 周期、运行状态或日志。

## 只改这台电脑

适用于通过新版 `start.cjs` 启动的应用。在**该应用安装目录**使用随附的 Node 或本机 Node.js 24.5+。下列命令按需选一条。

| 目的 | 命令 |
| --- | --- |
| 改成 1 分钟 | `node start.cjs checks 1m` |
| 改成 30 秒 | `node start.cjs checks 30s` |
| 改成 6 小时 | `node start.cjs checks 6h` |
| 只保留手动检查 | `node start.cjs checks off` |
| 恢复应用默认值 | `node start.cjs checks default` |
| 查看保存的选择与实际间隔 | `node start.cjs checks status` |

使用启动应用的同一个系统账号。标准启动器约每 500 毫秒检查一次本机设置文件是否有变化。通过程序接口保存后直接生效。设置按用户、应用 ID、公钥和目标平台隔离，保留到下次启动。若启动时用 `openAuto(root, {home})` 指定了其他目录，请在该实例上调用接口。命令行默认使用系统用户目录。

**应用检查和 SDK 自更新分别控制。** 这里的 `off` 停止发起新的应用自动检查，仍可手动检查。已经开始的下载、签名验证、已入队更新和试运行按原流程完成。开发者单独开启的 [SDK 自更新](sdk-updates.md)在后台继续工作。`checks` 接口只读写应用更新偏好。设置页和前端消息中不应展示或传递 SDK 检查策略、频率和运行记录。

## 开发者选择默认值

新项目在[初始化命令](getting-started.md)末尾加 `--interval 15m --checks-ui`。已初始化的项目保留公钥、应用身份、更新源和现有适配代码，替换整个 `quietshift-auto` 工具目录，**不用再执行 init**。

在**应用源码根目录**执行 `node quietshift-auto checks 5m` 设置首包的默认间隔。`node quietshift-auto checks status` 查询，`node quietshift-auto checks default` 恢复 15 分钟。要让窗口直接读写用户设置，在已有 `quietshift.auto.json` 中合并这两个字段，保留其他内容。

```json
{
  "checkInterval": "5m",
  "checksUI": true
}
```

- 接受 1 秒至 168 小时的正整数时长，支持小写 `s`、`m`、`h` 或 `off`。`60s` 与 `1m` 等长。`0`、小数、无单位数字、负数和带空格的值会被拒绝。秒级适合本机测试，线上请考虑流量和服务端限制。
- 使用优先级从高到低依次为**用户明确选择、启动代码的 `checkInterval`、首包的 `checkInterval`、内置 15 分钟**。用户选 `default` 时跟随开发者设置。启动代码仍可传旧版整数毫秒值 100 至 2147483647。
- `checksUI` 默认关闭。只需要程序端调度时可以省略。启用后，接入交接协议的活动窗口才能通过下方接口操作检查设置，后台窗口无权更改。已有任务服务仍按自己的类型和权限处理，启用后请为检查功能预留 `quietshift.checks` 类型。
- 完成后用原项目密钥通过 `bundle` 重打首包，按可信安装渠道交付一次。已有 RC4 的引导器不会被应用或 SDK 通道替换。以后用户在设置页调整，不用再发版。自行管理检查的 Rust / Go 应用还需接入自身的调度器。

## 接入应用的设置页

### 标准 Node 启动器

适合自己调用 `openAuto` 的项目。一个实例只维护一个应用检查计时器。若已经运行 `node start.cjs`，无需再开第二个实例。

```js
const { openAuto } = require('./start.cjs')

async function start() {
  const app = await openAuto(__dirname, {
    checkInterval: '15m',
    checksUI: true,
    onCheckSchedule(state) {
      console.log(state.choice, state.nextCheckAt)
    }
  })
  return app
}
```

| 在设置页或后台任务中调用 | 行为 |
| --- | --- |
| `app.checks.status()` | 读取当前只读快照 |
| `await app.checks.set('1m')` | 保存并立即重新计算下次检查时间 |
| `await app.checks.set('off')` | 关闭自动检查，清除定时器 |
| `await app.checks.reset()` | 恢复跟随应用，等价于保存 `default` |
| `await app.check()` | 发起或加入一次手动检查。完成后可能仍在等待空闲切换 |
| `app.checks.setOnline(false)` | 宿主报告离线，暂停自动检查 |
| `app.checks.setOnline(true)` | 宿主报告已联网，从离线恢复时补查一次 |
| `app.checks.setOnline(null)` | 撤销宿主覆盖，恢复自动网络判断 |

快照的 `choice` 是原始选择。`defaultInterval` 是开发者默认值，`intervalMs` 为实际间隔，关闭时为 0。`presets` 为内置选项。`lastCheckedAt`、`lastSuccessAt`、`nextCheckAt` 是 Unix 毫秒时间戳，尚无时间则为 `null`。还包括 `enabled`、`online`、`checking`、`failures`、`invalid`、`closed`。文件损坏时 `invalid` 为真且自动检查暂停，重新选择即可恢复。写入失败会拒绝这次修改，页面应保留原选项并提示用户。

### Electron 和标准 Tauri 2 窗口

使用 `checksUI: true`，在现有 `onActive(true)` 后或设置页打开时读取状态。仅在读写成功后更新选项。切换窗口、读取失败或旧客户端不支持时，隐藏或停用该控件。以下代码在活动页面执行。

```js
function requestChecks(input) {
  return window.quietshift.tasks.submit({
    key: 'settings',
    type: 'quietshift.checks',
    input
  })
}

async function loadSettings() {
  const state = await requestChecks({ action: 'status' })
  return { choices: ['default', ...state.presets], selected: state.choice }
}

async function saveSelection(interval) {
  return requestChecks({ action: 'set', interval })
}

async function checkNow() {
  return requestChecks({ action: 'check' })
}
```

`check` 返回已受理时的快照。展示「正在检查」即可，避免直接提示「已是最新版」。安装和交接结果仍通过原来的更新事件提供。写入时禁用控件，并在 `isBusy` 中返回忙碌。请勿另起计时器轮询。

### Python/Tk

[可运行的便笺示例](../examples/quickstart/main.py)包含下拉框、恢复默认和「立即检查」。在活动窗口里调用 `host.tasks.submit("interval", "quietshift.checks", {"action": "set", "interval": "1m"})`。返回 Future，使用 `add_done_callback` 处理结果，不要在 Tk 主线程阻塞等待。切换后从新窗口重读 `status`。

## 什么时候发出请求

| 场景 | 标准 Auto 行为 |
| --- | --- |
| 启动、从关闭改为开启、检测到联网恢复 | 先检查一次，默认随机延后不超过 2 秒。已关闭则不发起 |
| 正常完成 | 从检查结束起等待选定间隔，再加 0 至 10% 的随机延迟，偏移最多 60 秒。例如 1 分钟的常规检查间隔为 60 至 66 秒 |
| 运行中换间隔 | 从上次完成时间重新计算。如果已经到期就马上检查，在途请求完成后按新设置排下一次 |
| 连续检查失败 | 等待时间按 2 倍、4 倍、8 倍递增。基础等待上限为 24 小时或原间隔中较长的一项，另加随机延迟。成功或 HTTP 304 后清零 |
| 离线、重连和重复点击 | 离线时停止自动请求。网络恢复补查与手动、自动请求合并，同一时刻只执行一次检查 |

启动选项 `checkJitter` 控制随机偏移比例，范围为 0 至 0.5，默认 0.1。本机测试需要精确间隔时可用 0。偏移只会推迟定时请求，手动检查不等待偏移。

对远程 HTTPS 地址，启动器每 10 秒读取本机网卡地址，无需请求第三方探测站。网卡消失时暂停，重新出现时恢复。更换地址且上次失败时也会补查。本地文件、localhost 和本机环回演示无需联网。网卡仍连接时，上游断网、DNS 或代理修复可能没有本机事件，此时靠退避重试。能取得系统联网事件的宿主可以调用 `setOnline`。服务端缓存、网络耗时、电脑休眠和应用忙碌也会影响实际更新时间。
