# QuietShift Electron v0.6.0

给已有的 Electron 单窗口应用接入签名更新。开发者在项目里构建、签发、发布。用户在原窗口继续工作，应用空闲后再交给已经预热的新进程。观察通过后确认，试运行失败时恢复原版本。

| 想做什么 | 从哪里开始 |
| --- | --- |
| 查看四项任务如何跨版本继续 | 打开[实测回放](workload-report.html)，对照「退出后」和「重开前」两个时间点。 |
| 接入长任务 | 阅读[后台任务指南](TASKS.md)。用 Node.js 24 和核心包即可运行[命令行示例](tasks/example.cjs)。 |
| 看绘图跨三次升级 | 解压 `quietshift-leaf-0.6.0-win-x64.zip`，双击 `折页.exe`。不用安装 Node.js 或联网。 |
| 给自己的应用接入 | 解压 `quietshift-electron-0.6.0-kit.zip`，先按下方步骤跑通折页。 |
| 配置增量与断点续传 | [大文件传输](TRANSFER.md)说明分块策略、旧客户端兼容、缓存和服务端要求。 |
| 查看 500 MiB 实测 | 打开[交互式传输记录](transfer-report.html)，选择改代码、重启续传或下载中发布新版。 |
| 部署、恢复旧功能、从 0.3 至 0.5 迁移 | 阅读[发布指南](RELEASE.md)，包括目录部署、HTTPS、本机密钥和故障恢复。 |
| 核对真实更新与故障处理 | [验收记录](VALIDATION.md)附可重建并复验的签名。 |

体验包在约 6 秒后准备第 2 版。保持窗口在前台，停手约 2 秒。右下角会先出现绿色的字节统计，再出现浅橙色的行数统计，最后以第 4 版恢复字节统计。每次确认后才安排下一次更新。窗口还会显示从初始安装和缓存复用的比例与本次从本地更新源读入的资源量。试试在过程中继续输入、选中文字或最小化。底部正在生成一幅 1920 × 1080 的风景图。记住工作进程号，绘制结束前关掉窗口并重新打开，检查进程号和进度。**关闭前请复制需要的文稿。** 这份演示每次重开都会重新演示升级，只接回尚未画完的任务，不保留文稿。

## 用开发包接入折页

解压 `quietshift-electron-0.6.0-kit.zip`。下列 PowerShell 命令从解压后的 `QuietShift-Electron-0.6.0` 目录运行。需要 Node.js 20+、npm 和 Electron。Windows x64 实测 Node.js 24.22.3、npm 11.19.1、Electron 44.8.0。首次安装 Electron 需要访问 npm 和 Electron 二进制下载源，已装好可跳过第一条 npm 安装命令。这个演示只保留内存中的草稿，关闭前请复制需要的内容。

```powershell
cd .\leaf
npm install
npm start
```

关闭原窗口，再运行以下命令。SDK 和命令行来自上级目录中的本地包。`--no-save` 适合临时接入，保留正式依赖时去掉它并妥善保存这两份包。

```powershell
npm install --offline --ignore-scripts --no-save ..\quietshift-0.6.0.tgz ..\quietshift-electron-0.6.0.tgz
npx --offline quietshift init
node quietshift/preview.cjs
```

在文稿里输入几句话，选中一段，保持窗口在前台，停手两秒。预览入口用同一份源码生成两版，临时密钥签发 v2，启动约 3.5 秒后提供更新。右下角从「第 1 版」变成「第 2 版」，终端显示进程编号与确认事件。重新运行 `node quietshift/preview.cjs` 可以再体验一轮。`--self-test` 让预览在验证新进程确认后自动退出。

`quietshift init` 在项目内的 `quietshift/` 目录增加五个文件，原应用文件保持原样。重复初始化会停止，手动编辑的钩子也会保留。

| 文件 | 用途 |
| --- | --- |
| `quietshift/config.json` | 应用标识、发布序号、更新文件、空闲时间和资源清单 |
| `quietshift/hooks.js` | 渲染器里的业务状态，模板适配首个 textarea、可选的 #preview 和 #edition |
| `quietshift/start.cjs` | 正常启动器，使用持久缓存和发布公钥 |
| `quietshift/preview.cjs` | 隔离的本地试运行，全程使用临时目录 |
| `quietshift/.gitignore` | 排除构建状态、默认更新源与内置镜像 |

## 试发一个新版

沿用刚才的折页项目，在项目根目录运行。首次构建前先确认 `quietshift/config.json` 中的 `runtime.appId` 独立且稳定。同一用户的不同项目和渠道请分别命名。下面用 `build --base` 固定原始的第 1 版，再给更新版加上绿色页脚。演示会修改解压副本中的 `paper.css`。

```powershell
npx --offline quietshift build --base
node -e "require('node:fs').appendFileSync('paper.css', '\nfooter {background:#d9eee1}\n')"
npx --offline quietshift build
npx --offline quietshift sign
npx --offline quietshift publish
npx --offline quietshift history
node quietshift/start.cjs
```

终端显示 `activated` 且页脚变色时，第 2 版已确认。开发密钥默认建在用户主目录的 `.quietshift/signing/`，工具会提示路径，切勿随软件分发。`history` 中 `live` 为 2，`next` 为 3。启动器的缓存会跨次保留，文稿仍为临时草稿。

在全新项目中，最短流程是安装 SDK 后执行下列四条命令。`init` 只做一次，后续发版只需后三条。如果未预先固定第 1 版，首次 `build` 会从同一次工作目录创建内置版和更新版，此时两版业务内容相同。使用 `build --base` 可先固定不同的首发内容。

```powershell
npx --offline quietshift init
npx --offline quietshift build
npx --offline quietshift sign
npx --offline quietshift publish
```

## 换成自己的应用

1. 在 `package.json` 中声明 `electron` 依赖、CommonJS 入口 `main` 和准确的 `files` 数组。列出入口、一个 HTML 和所需的全部脚本、样式和资源。只列相对路径，分隔符用 `/`。可参考[折页的清单](leaf/package.json)。对已经构建的应用，先把依赖打成可独立运行的资源。HTML 需要一个闭合的 body，内容安全策略应允许从同一目录加载本地脚本。
2. 参考[折页主进程](leaf/main.cjs)导出同步的 `createWindow({show, preload})`。使用传入的可见性和预加载脚本，加载本地页面，返回一个 BrowserWindow。原应用独立启动时自行创建窗口，被 SDK 加载时只导出工厂。下例中 `main.cjs` 位于项目根目录，用 `app.getAppPath()` 判断入口。若入口位于子目录，比较时请改用项目根目录。Electron 默认启动器可能占用 `require.main`，不要直接用它判断是否启动。
3. 按上文安装和初始化，检查 `config.json`，为每个应用、平台、架构和渠道分配唯一的 `appId`。按自己的数据模型改写 `hooks.js`，执行预览。应用不需要写进程通信代码。

```js
const { app, BrowserWindow } = require('electron');
function createWindow({ show = true, preload } = {}) {
  const win = new BrowserWindow({
    show,
    webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile(require('node:path').join(__dirname, 'index.html'));
  return win;
}
if (require('node:path').relative(__dirname, app.getAppPath()) === '') {
  app.whenReady().then(() => createWindow());
  app.on('window-all-closed', () => app.quit());
}
module.exports = { createWindow };
```

### 窗口状态钩子

`capture()` 和 `restore(state)` 是必填项。恢复可能重试，新旧版本必须能双向读取这份状态。捕获返回同步的 JSON 数据。视图重绘、选区和滚动的恢复顺序由应用决定。上限 900000 字节。`isBusy()` 同步判断应用是否忙碌，`healthCheck()` 可异步检查业务是否可用。SDK 还会检查组字、指针、拖拽、最小化、全屏、对话框、焦点和最近一次操作。

```js
const field = document.querySelector('textarea');
window.quietshift.registerState({
  capture() { return { text: field.value, caret: field.selectionStart }; },
  restore(s) {
    field.value = s.text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.focus();
    field.setSelectionRange(s.caret, s.caret);
  },
  isBusy() { return Boolean(document.querySelector('[aria-busy="true"]')); },
  healthCheck() { return field.isConnected && !field.disabled; },
});
```

上面这个最小示例只保留插入点。生成的模板还会保留选区方向与两栏滚动位置。SDK 自动采集输入、滚动和选区变化。程序主动改变未触发事件的状态时，调用 `window.quietshift.changed()`。更新前后有短暂只读阶段。请在应用内实现文档保存、数据库迁移和崩溃恢复，切勿将用户数据写在临时浏览器配置目录里。

### 如何交付

随可信安装渠道交付 `base.qsapp`、配套的 `base.qsapp.blocks/`（分块时）、`release.pem`、启动器、运行配置、SDK 和运行时。发布端保持项目与签名档案。每次准备好业务资源后运行 `build`、`sign`、`publish`。更新源默认写入 `quietshift/feed/latest.qsu`。线上将 `runtime.updateUrl` 设为完整的 HTTPS 文件地址，配置现有服务器提供该文件。分块时先部署同级的 `blocks/` 下的内容，再替换 `latest.qsu`。`publish` 只写本机，`serve` 仅供本机联调。上线前按[发布指南](RELEASE.md)规划密钥备份、渠道和版本号。

客户端启动即检查，之后默认每 30 分钟一次。可调用 `updater.check()` 立即获取，最终以 `activated` 和 `status().updater.confirmedVersion` 为准。想恢复已发布的旧功能时，`rollback 2` 生成继承第 2 版内容的新草稿，仍需签发与发布。

### 大文件与增量

`init` 默认设置 `image.transfer` 为 `auto`。资源与钩子合计超过 8 MiB 时自动分块。要先在小项目验证，可在首次 `build --base` 前把这一项改为 `blocks`。升级旧项目时若仍有 0.4 或更早的客户端，先明确设为 `inline`，待接收端可识别分块格式再切换，或单独开设新地址。`publish` 输出的 `transfer.writtenBytes` 表示本次向更新目录新写入的资源量。客户端实际读取量看 `onProgress`。取决于已安装资源和本地缓存，二者可能相差很大。

本机实测，应用已带 500 MiB 资源库，更新一个 200 KiB 脚本时，HTTPS 共接收 312,736 字节，含签名清单。大文件内改动同等长度的一段，下载的块为 670,555 字节。具体取决于分块边界、构建输出和清单，见[验收记录](VALIDATION.md)。

## 运行中的工作

- 后台下载和验签与窗口切换分开。默认 750 毫秒内的连续发布合并处理。已预热但仍在等待的旧候选可以撤回，焦点已经开始交接时先完成当前尝试。队列持久化，试运行失败的序号会被隔离。发布修复请提高版本号。
- 需要当前窗口参与的短任务使用 `updater.job(data)` 和渲染器的 `onJob(data)`，隐藏后仍可返回结果。任务超时、进程崩溃或强制退出会中断工作。
- 长任务使用 `openTasks`，由独立的 Node.js 工作进程执行。可从 `onActive(active)` 钩子启停当前页面的观察。发布第 2、3、4 版和重新启动后，原有模型连接、文件传输和视频导出都能继续。工作进程本身死亡时，已认领的任务标为 `interrupted`，需核对外部结果。详见[任务指南](TASKS.md)。
- 切换后的观察期默认 3 秒。健康检查失败时尽量取回最终状态，进程已崩溃时最多恢复启动器收到的最后一份快照。可用 `checkpoint()` 和 `initial` 衔接应用自有的持久化。
- 只信任你授权执行本地代码的签发者。签名覆盖组件、整数序号和内联镜像或分块清单。分块清单包含各块和完整文件的 SHA-256。签名包最大 16 MiB，分块时资源总量上限为 2 GiB。应用主进程具有本地权限。SDK 不更新 Electron 运行时或启动器，不迁移任意 EXE、内存、撤销栈和数据库。单窗口和固定的隔离预加载脚本是本次支持的范围。

进一步阅读[适配器接口](electron/README.md)、[版本调度器](core/README.md)和[验收记录](VALIDATION.md)。本版按私有本地包交付。无需发布 npm 或连接外部更新服务。
