# Studio 客户端接入

Studio 管理发布和下发，开发者在应用安装端负责选择可信启动器、运行时、状态迁移及数据兼容策略。客户端使用 QuietShift 现有的单窗口适配器。一个应用固定一种框架，更新不会替换 Node.js、Electron 运行时、Python 解释器或更新管理器本身。

## 先在自己的电脑验证

1. 用 [启动说明](README.md) 打开 Studio，创建折页示例，停在 v1。进入「密钥与接入」点击「导出接入配置」。文件名为 `应用ID.studio.json`，其中含通道访问凭据和受信任的公钥。只通过可信渠道交付给对应客户端，核对项目和公钥指纹。不要将其放在待发布的资源目录中。
2. 客户端目录保留 `client.cjs`、`outbox.cjs`、`run-client.cjs` 和随包的 `node_modules/`。客户端需要 Node 24，便携包已有 `runtime/node.exe`。运行折页还需受信任的 Electron 运行时。Studio 服务端不会替你运行上传的程序。
3. 下例从项目的 `dist/QuietShift-Studio-0.9.0-win-x64` 目录用 PowerShell 执行。假设首个示例的配置已放进个人下载目录，且同级保留了折页 0.6.0。若只下载了 Studio，请替换 `$electron` 为自己安装的 Electron 绝对路径，本次验证使用 44.8.0。将配置路径和证书路径调整为界面显示的值。

```powershell
$profileFile = "$HOME\Downloads\studio.leaf1.studio.json"
$stateDir = "$env:LOCALAPPDATA\QuietShift\StudioClients\leaf1"
$electron = (Resolve-Path '..\QuietShift-Leaf-0.6.0-win-x64\electron\electron.exe').Path
$env:NODE_EXTRA_CA_CERTS = "$env:LOCALAPPDATA\QuietShift\Studio-0.9\tls\localhost.pem"
.\runtime\node.exe .\run-client.cjs $profileFile $stateDir $electron --report
```

4. 在折页输入草稿。回 Studio 发布 v2，目标设为 100%。切回折页，继续编辑，再停笔几秒，观察版号、配色和草稿。启动器每 3 秒检查一次，空闲后交接，再通过观察期确认。关闭折页窗口会结束本次客户端。使用同一目录再次运行可以保留设备 ID 和更新缓存。应用文档的持久化由业务代码负责。
5. 选中 Studio 的「更新监控 → 客户端」。首次安装会登记清单分配，v1 到 v2 成功后才有首条在线更新报告。对 v1 执行紧急回退，客户端收到 v3。停服后再次打开客户端，已确认的版本可离线使用。每次冷启动仍要求可信配置可读、应用目录和公钥有效。

在专用的 PowerShell 会话中设置证书变量，退出会话即恢复。仅为同机测试引入本机证书。面向其他机器时按私有部署说明使用独立证书与可达域名。本机证书有效期 60 天，服务启动时会在剩余不足一天时更换，客户端进程需重启以读取新证书。请勿关闭 TLS 校验。

## 让指定设备参与发布保护

以上通用配置可用于监控。要让安装结果参与健康决策，使用「发布保护 → 登记设备」**逐台**导出专属配置，替换示例中 `$profileFile` 的路径，首次运行使用新的专用目录并启用 `--report`。同一配置不能分发给多台设备。准备至少两台已经运行稳定基线的设备，再设置下次发布的策略。客户端每台只计一次有效结果。

设备凭据在导出时只提供一次。`registration.id` 必须与本机 `studio.id` 相同。已有通用配置的安装不能直接换用一个不同 ID 的专属配置。需要纳管时请另行准备新安装或在自己的安装器里实现显式迁移。**不要删除旧缓存来强行改号。** 密钥轮换时，保留每台现有的 `registration`，从经核验的新配置更新公钥和端点。撤销登记会拒绝该凭据的后续回报，不会禁止使用共享的更新通道。管理和迁移规则见 [发布保护与运维](OPERATIONS.md)。

## 原生应用

为两个应用分别创建项目、上传已接入 QuietShift Native 0.7 的应用和依赖资源、导出配置。每个应用使用独立目录。Python 端以隔离模式读取开发者指定的解释器和 Tk 依赖。Tauri 端运行经过验签和完整性检查的目标平台二进制，运行时参数填写单个 `-`。示例路径请换成自己的项目 ID 和配置位置。

```powershell
$py = python -c "import sys; print(sys.executable)"
.\runtime\node.exe .\run-client.cjs "$HOME\Downloads\my.tk.studio.json" "$env:LOCALAPPDATA\QuietShift\StudioClients\tk" $py
.\runtime\node.exe .\run-client.cjs "$HOME\Downloads\my.tauri.studio.json" "$env:LOCALAPPDATA\QuietShift\StudioClients\tauri" -
```

可选的 `--report` 开启结果回报。首次安装需要连接服务并校验清单和文件。每个新设备会使用自己被分配的版本作为安装基线，灰度中的设备可能直接安装灰度版。首次安装没有更早版本可自动恢复。需要有固定出厂基线的产品，请用可信安装程序提供基线，再接入更新通道。

## 接入现有启动器

在稳定的 Node.js 进程中引入 `client.cjs` 和适配器。由本地策略固定应用 ID、平台和运行权限。不要从网络自举受信任的公钥，也不要允许普通用户随意替换客户端配置或运行时。用 `deviceId(设备目录, config.registration)` 创建和读取随机设备编号。保留 `studio.id`，不要把已经生成的设备目录克隆给多台设备。

```js
const path = require('node:path');
const { connect, deviceId } = require('./client.cjs');
const { QuietShift } = require('quietshift-electron');

async function startEditor(config, installed, hooks) {
  if (config.appId !== installed.appId || config.kind !== 'electron') {
    throw Error('应用或框架不匹配');
  }
  const channel = connect(config, {
    device: deviceId(installed.home, config.registration),
    outboxDir: path.join(installed.home, 'reports'),
    telemetry: installed.reportUpdates === true,
    onPhase: hooks.onPhase,
    onProgress: hooks.onProgress,
    onRelease: hooks.onRelease,
    onReportError: () => console.warn('更新结果暂未送达')
  });
  const editor = new QuietShift({
    ...channel.options,
    baseFile: installed.baseFile,
    version: installed.version,
    cacheDir: installed.cacheDir,
    electron: installed.electron,
    checkInterval: 300000,
    onError: hooks.onError
  });
  await editor.start();
  return {
    editor,
    async close() {
      await editor.close();
      return channel.close();
    }
  };
}
```

- `config` 是可信导出的 JSON。`installed` 是开发者提供的本地策略，包含应用 ID、基线文件和版本、私有可写目录、缓存目录及运行时的绝对路径。`hooks` 包含自定义回调。连接对象已设置 `appId`、`publicKey`、`updateUrl` 和三个事件钩子，额外钩子应传给 `connect`，直接覆盖会影响结果统计。
- 原生应用将适配器换为 `await openNative({ ...channel.options, baseFile, version, cacheDir, frameworks: [config.kind], python })`。`openNative` 来自 `quietshift-native`。只对许可的目标使用对应的 Python 或 Tauri 启动策略。需要独立后台任务时，继续在可信启动器中为适配器配置 `tasks`。最小示例启动器没有开放任务管理权限。
- 如按需进行初装，参阅 [run-client.cjs](run-client.cjs)。`install(config, 目标目录, 设备ID)` 使用已存在的父目录和**尚不存在**的目标。全量验证后再将准备目录改名为目标目录。后续用 `installed(config, 目标目录)` 核对已签名基线和清单。调用方应保证目录为私有本地目录。不要通过删除安装或缓存来执行回退。
- 成功轮换签名需要仍然能够验证本地的出厂基线、已确认版本及缓存。迁移全部基线前保留旧公钥，最多四把。配置无私钥，任何能写入配置或可信程序目录的人都可能改变设备运行的代码。

## 数据口径

即使关闭回报，更新请求也会带随机设备编号，供服务端分配版本、授权相关资源和统计清单分配数。服务端在处理清单 GET 时登记分配，其中包括条件请求。这个数不能证明客户端已下载或启动。每个应用独立统计，设备重装可能得到新编号。

| 界面指标 | 计算方式 |
| --- | --- |
| 更新成功率 | 已回报的成功次数除以成功和失败次数之和。被更高序号取代的跳过次数单列。没有可用结果时显示横线。 |
| 平均更新耗时 | 成功更新从在线分块阶段开始到版本激活确认，含等待用户空闲、候选窗口启动与观察期，单位为毫秒。 |
| 已节省流量 | 成功更新复用和续传已有的资源字节。按资源计数，清单、HTML 内联内容、TLS、HTTP 开销另计。 |
| 下载量 | 所有有效回报中的资源下载字节总和，含失败和跳过。资源重复或跨次重试时，不能等同于物理链路账单。 |
| 失败原因 | 回报区分资源传输、窗口接管和观察期健康检查。失败会按上报的分类汇总。 |
| 设备和版本 | 设备按应用内随机编号去重。最近回报显示编号前缀和最多 60 条记录，图表展示最多 30 个有结果的版本。按版本筛选会同步更新图表、设备数和各项指标。 |

结果回报默认关闭。启用后发送设备编号、随机尝试编号、版本、耗时、分类和资源计数。不会把草稿、附件、窗口内容和错误堆栈作为遥测发送。回报另带设备端完成时间，服务端按此估计延迟至少一分钟的条数，时钟偏差会影响该指标。首次安装、离线启动、清单阶段的网络或验签错误、进程退出和回报丢失都可能没有结果。应用自行接入 `onError` 和本地日志时请过滤通道地址。通道凭据是项目级共享值，回报只适合作为运维观测数据。

## 断网和退出

`run-client.cjs --report` 将每个已完成的更新尝试先落到设备目录的 `reports/`，再用 HTTPS 投递。自定义接入需要同时开启 `telemetry: true` 和传入 `outboxDir`。只开启回报时使用内存队列，进程退出后无法续发。关闭回报时不会读取积压记录。

- 队列按完整更新地址和设备 ID 的摘要分区。文件里没有通道地址、登记密钥和用户内容。切换源地址前先排空旧队列。要求同一目录、同一时刻只有一个回报进程。
- 网络失败、超时或服务暂时不可用会延迟重试。单次上限 3.5 秒，等待时间带随机抖动，最多 60 秒。重启同一配置的进程后自动继续。服务按应用、设备及尝试编号去重，只有确认收件后才删除待发文件。发送成功但回执丢失不会增加计数。
- 单个分区最多保留 1024 条待发和隔离记录。服务明确拒绝的记录及格式错误的文件会被标记为 `.rejected`，不会阻止后续结果。达到上限后新增结果会丢弃并回调报错。请检查授权、磁盘和记录后再归档隔离文件。
- `channel.reportStatus()` 提供待发数 `pending`、隔离数 `rejected`、本次运行丢弃数 `lost`、磁盘目录就绪状态 `durable` 和仅在内存中的数量 `volatile`。未开启回报返回 `null`。写盘失败会通知 `onReportError`，并尝试在本进程中投递。`flush()` 等待一轮尝试，关闭应用后调用 `close()` 停止定时器并返回状态。离线退出仍可能有待发记录。
- 尚未产生最终结果时强行终止整个进程，不保证留下可补报的记录。队列只补发已记录的结果。更新和发布保护不会拿网络超时替代应用健康结果。
