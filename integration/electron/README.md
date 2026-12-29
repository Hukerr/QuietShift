# QuietShift Electron 0.6.0

适用于 Node.js 20+ 启动器和 Electron 38+ 单窗口应用。已验证 Windows x64 和 Electron 44.8.0。开发预览版，本地安装，无需访问公共仓库。

```powershell
npm install --offline --ignore-scripts .\quietshift-0.6.0.tgz .\quietshift-electron-0.6.0.tgz
npx --offline quietshift init
node quietshift/preview.cjs
```

先准备好已安装 Electron 运行时的应用，在 `package.json` 中声明 Electron、CommonJS 入口 `main` 和准确的 `files` 数组，包含一个 HTML 文件及全部本地资源。不要写通配符、目录、密钥或依赖目录。入口导出同步函数 `createWindow`，接收 `{show,preload}`，创建并返回一个 BrowserWindow，加载所列本地 HTML。打开 `sandbox` 和 `contextIsolation`，禁用 `nodeIntegration`。SDK 负责启动和应用生命周期。独立启动时照常创建窗口，被 SDK 加载时只导出工厂。若入口在项目根目录，可用 `require('node:path').relative(__dirname, app.getAppPath()) === ''` 判断独立启动。Electron 默认启动器可能占用 `require.main`。示例见开发套件的 `leaf/main.cjs`。

初始化会检查框架和依赖，独立生成 `quietshift/config.json`、`hooks.js`、`start.cjs`、`preview.cjs`。已存在同名目录时停止。编辑 `hooks.js` 接入业务状态。默认模板适配首个 textarea、可选的 #preview 滚动面板和 #edition 版本标记。`preview.cjs` 用临时密钥从本地同一份源文件生成两次构建，约 3.5 秒后提供 v2，用户空闲后交接。关闭窗口即清理预览目录。`--self-test` 自动检查进程变化和确认结果，窗口需要保持前台。

## 让后台任务跨版本继续

在稳定的 Node.js 启动器调用 `require('quietshift').openTasks({ directory, worker })`，需要 Node 22.13+、23.4+ 或 24+。`worker` 是可信安装提供的固定 `.cjs` 文件，`directory` 是用户专属的本机任务目录。两者都用绝对路径。把客户端作为 `service` 传给 `new QuietShift({ ...options, tasks: { service, types: ['export'] } })`。`types` 显式声明可见类型，最多 128 个。`allowSubmit` 和 `allowCancel` 默认均为 false。启动器负责在退出时 `service.close()`，已执行的工作继续运行。

启用后，已接管的主页面可通过 `window.quietshift.tasks` 异步调用 `list(limit)`、`get(key)`、`read(key, after, limit)`，显式授权后可调用 `submit(request)`、`cancel(key)`。应用在 `registerState` 中通过可选的 `onActive(active)` 启停轮询。隐藏预热期与恢复钩子中不可读取任务。收到 `false` 后丢弃过期的异步结果。新窗口用业务键和已渲染游标续读，读到 `page.next === page.task.seq` 才追上当前进度。`page.done` 表示已读到终态末尾。具体示例见开发套件 `TASKS.md`。任务目录不保存应用草稿，业务仍需管理自己的快照和用户数据。

## 发布

模板将 `runtime.updateUrl` 设为 `./quietshift/feed/latest.qsu`，`release.directory` 设为 `./quietshift/feed`。发布序号与 npm 版本分开维护。先确定唯一的 `runtime.appId` 和可信的首发内容，再运行 `npx --offline quietshift build --base`。完成应用修改后运行以下命令。

```powershell
npx --offline quietshift build
npx --offline quietshift sign
npx --offline quietshift publish
node quietshift/start.cjs
```

- `build` 按 `config.json` 的 `image.files` 打包。需要编译的项目先自行编译。首次构建会补建缺失的初始镜像。自动序号取内置、已签、主更新源已发布和归档记录中最高值加一。可传更大整数。重复构建会更新未签草稿。
- `sign` 复查构建输入。首次签名优先使用环境变量 `QUIETSHIFT_SIGNING_KEY` 指向的外部 Ed25519 私钥文件。未配置且无既有公钥、签名或更新源时创建开发密钥，在标准错误中提示路径。请备份私钥和 `quietshift/release.pem`。`base.qsapp`、对应的 `base.qsapp.blocks/`（如有）、发布公钥、启动器、配置和所需运行时由可信安装渠道分发。
- `publish` 先归档后替换 `latest.qsu`。可用 `--dir` 部署至项目外的专用目录。重复发布同一份内容安全。`history` 核验主目录版本记录。`history --verify` 还逐块重算所有资源摘要。`rollback 2` 重用第 2 版资源，生成更高序号草稿，随后执行 `sign` 和 `publish`。不会改写业务源码。
- `serve --cert SERVER.pem --key SERVER.key [--port PORT]` 使用本机受信任证书，在 `127.0.0.1` 提供 `/latest.qsu` 和 `/blocks/<sha256>.qsb`。默认端口 8443。TLS 私钥须放在项目与更新目录之外。生产环境在现有 HTTPS 服务上按此相对路径先部署块，再部署签名清单。不要公开私钥、工程、备份或整个发布目录。

## 应用接入

启动器用 `new QuietShift(options)` 和 `await updater.start()` 打开窗口。`electron` 传 Electron 可执行文件绝对路径，通常为 Node 中的 `require('electron')`。`appId` 用小写字母或数字开头、至多 128 字节，可含 `._-`。`version` 为内置镜像的正整数发布序号。`updateUrl` 指向一个 HTTPS 文件或本地文件，`publicKey` 为 SPKI PEM 内容或路径，允许 1 至 4 项。`cacheDir` 是本机私有目录。`baseFile` 是可信的随包应用镜像。请按用户、应用、渠道、平台和架构隔离缓存。

`autoCheck` 默认 true，`checkInterval` 默认 1800000，`idleTime` 默认 2000，`quietMs` 默认 750，`observeMs` 默认 3000，`timeoutMs` 默认 15000，`jobTimeoutMs` 默认 120000，均以毫秒计。试运行回退始终启用，`autoRollback` 只接受 true。`check()` 返回新排队序号或 null，最终结果看 `onRelease` 和 `status().updater.confirmedVersion`。`onPhase` 观察窗口阶段。`onError` 处理后台失败。`checkpoint()` 返回最后收到的快照，业务可以持久化并通过 `initial` 在下一次启动传回。`close()` 等待已接任务和资源释放。

渲染器的 `window.quietshift.registerState` 只注册一次。`capture()` 同步返回紧凑的纯 JSON 数据，`restore(state)` 可异步，重复调用必须安全，抛错或返回 false 会拒绝交接。可选 `isBusy()` 同步返回布尔值，`healthCheck()` 必须返回 true 或解析成 true 才能通过检查。输入、滚动和选区变化会自动发快照，其他状态变化请调用 `window.quietshift.changed()`。在显示、隐藏和恢复前后禁止直接改写数据库。首个窗口无初始快照时使用应用默认内容。

启动器可调用 `await updater.job(data)`，由当前版本的可选 `onJob(data)` 执行。返回 `{version,pid,result}`。旧任务仍在原宿主运行，超时、进程崩溃和强制退出均可能中断。建议只做可重入的后台工作。总线单帧上限 1 MiB，状态建议远小于 900000 字节。输入法组字、拖拽、最小化、全屏和失焦时等待。切换有短暂只读期，观察期崩溃时最多恢复启动器已经收到的状态。确认后需要更高发布序号才能更新。

## 构建

`packApp({root,main,page,files,hooks,version})` 返回 Buffer。构建器只打包明确列举的文件，在 HTML 闭合 body 前插入本地状态脚本，原始文件保持不变。脚本从 `document.currentScript.dataset.version` 读取版本。直接调用 `packApp` 默认使用内联格式，完整签名包最多 16 MiB。显式传 `transfer: "blocks"` 和 `blockDir` 可将清单与资源分开，可选 `seedDir` 提供已有的只读块。Electron 运行时、启动器、其他预加载脚本、多窗口、原生扩展、外部数据库与模型不在更新范围内。接入者负责信任发布者、业务兼容和持久化。生产密钥须在应用和更新源之外保存。

## 增量传输

`quietshift init` 生成 `image.transfer` 为 `auto` 的配置。资源和钩子合计超过 8 MiB 自动分块。`blocks` 强制分块，`inline` 强制沿用旧格式。每个应用最多 256 个条目（含钩子），分块模式支持合计最多 2 GiB 的文件内容，源 HTML 至多 1 MiB，签名清单仍受 16 MiB 上限约束。先让所有接收者升级至 0.5 或更高版本，再启用分块或使用独立更新地址，旧客户端只认识内联格式。

客户端逐块校验 SHA-256，复用初始安装或已下载的内容，对未完成块发送 Range 请求。HTTPS 服务器应支持 `206` 和正确的 `Content-Range`，强 ETag 可用双引号包围的小写块摘要。若服务器返回完整 200，客户端仅重取当前块。每次请求受 `timeoutMs` 限制，该设置也影响进程启动握手。磁盘较慢时适当调大。资源按清单重新组装到独立目录，需为缓存、新旧进程和解包保留足够空间。

`onProgress(p)` 和 `status().transfer` 提供当前或最近一次分块准备的快照。`phase` 为 `starting`、`receiving`、`verified` 或 `interrupted`。`totalBytes` 不含内嵌 HTML。`verifiedBytes` 为累计校验的资源字节。`reusedBytes`、`resumedBytes`、`downloadedBytes` 和 `localBytes` 分别统计整块复用、续传前缀、本次接收的 HTTPS 资源和本次从本地更新源读取的资源。`manifestBytes` 为清单载荷大小，不含签名及协议头。统计按每次准备单独计算。`verified` 后还要等窗口完成交接和观察。
