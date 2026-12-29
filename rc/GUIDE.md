# QuietShift RC1 开发与发布手册

先按 [快速开始](README.md) 跑一次本机体验。以下说明适用于 `quietshift-rc@1.0.0-rc.1`。首次接入需要修改程序并给每台设备安装受信任的基线。此后只要运行环境、数据格式、权限与签名信任保持兼容，就可以直接从 Studio 发布。

## 1　分开三个目录

| 位置 | 由谁维护 | 需要保留 |
|---|---|---|
| 项目目录 | 开发者 | 业务源码、资源、状态适配器和 `quietshift.project.json` |
| Studio 工作区 | 发布管理员 | 密钥、证书、SQLite、签发历史和资源块。用「备份与恢复」做加密备份 |
| 设备目录 | 客户端 | 设备身份、已验签基线、缓存、待补报事件和业务数据。禁止克隆给其他设备 |

安装包或 SDK 放在第四个独立目录。所有目录都使用本地普通文件系统。工作区、设备目录、登记文件、导出的备份和会话文件只允许对应账户读写。不要放在网盘、网站目录和版本库中。相对路径按执行命令时的目录解析。

Windows 便携版使用 `.\qs.cmd`。通过本地 npm 包安装则使用 `npx --offline qs`。下文简写为 `qs`。首次安装与后续运行都要保留对应的启动器及指定的运行时路径。

## 2　声明应用与可发布内容

每个应用 ID 绑定一个框架和一条版本线。使用小写字母或数字开头，可含点、短横线和下划线，最长 80 个字符，末尾不要用点。将不同系统、CPU 架构或不兼容的数据结构分配给不同 ID。接入工具生成的最小 Python 项目配置如下。

```json
{
  "format": "quietshift/project/1",
  "id": "org.example.notebook",
  "kind": "python",
  "mode": "standard",
  "entry": "paper.py",
  "files": ["paper.py"]
}
```

`kind` 为 `electron`、`tauri` 或 `python`。`mode` 默认是 `standard`，自动接入的 Python 应用写作 `assist`。用斜线列出文件，包含入口和实际用到的每个资源，禁止通配符、父目录、链接、重名和大小写冲突。文件路径按 NFC 规范化，最长 180 个字符。不要包含配置文件自身、`node_modules`、本地数据库、签名私钥或令牌。构建时只复制清单中的文件，保密内容检查只能识别部分常见格式，仍需人工复核。

### Python/Tk 自动适配

```powershell
qs scan .\expense_tracker --python C:\Python314\python.exe
qs init .\expense_tracker --kind assist --id org.example.expenses --out .\expenses --python C:\Python314\python.exe
```

输入是 Python 包目录。`scan` 解析语法树，不执行被扫描的代码。遇到 `block` 先按文件和行号修改，`review` 逐项人工核对。自动模式针对单个可构造的 Tk 主窗口，以及可识别的可选单连接 SQLite 仓库。生成后以 `expenses/image` 为发版内容，入口是 `image/adapter.py`。修改原源码目录不会同步到生成目录。请维护自己的更新合并流程。已生成的 Assist 0.9.8 项目用 `qs init .\expenses` 导入，不重复生成。

检查 `assessment.json`、仓库连接与刷新逻辑、附加窗口创建顺序、状态恢复和自定义控件。不要在导入模块时打开窗口、写业务数据或启动后台工作。只在取得活动写权限时提交事务。应用目录临时解包，持久文件放在提供的 `folder` 下。示例使用 `data/application.db`。切换程序不会替你撤销数据库写入，新增字段和索引应先让旧版也能读取。

### Python/Tk 自定义宿主

```powershell
qs init .\notebook --id org.example.notebook --kind python --entry paper.py
```

`quietshift-native` 自带加载器和 `quietshift_tk`，入口调用 `run(factory)`。工厂接收 `root, host`，返回实现 `capture`、`restore`、`set_active`、`is_busy`、`health_check` 和 `on_job` 的对象。协议占用标准输入和输出，日志走标准错误。完整参考见开发包的 `platforms/example/paper.py`。示例中的绘图任务还需由监督进程配置任务服务。

### Electron

```powershell
qs init .\editor --id org.example.editor --kind electron
```

在 `package.json` 声明 CommonJS 入口和具体的 `files` 清单，其中只列一个 HTML 文件。主进程导出 `createWindow({show, preload})`，同步返回一个隐藏的 `BrowserWindow` 并加载指定本地页。使用传入的 preload，开启 sandbox 和 contextIsolation，关闭 nodeIntegration。被导入时不要自行创建第二个窗口或要求全局单实例。参考 `integration/leaf/main.cjs`。

检查生成的 `quietshift-hooks.source.js`。默认模板处理一个 textarea，必须根据业务调整。`page`、`hooks`、`entry` 和 `files` 都写入项目配置，资源列表包含钩子文件。Studio 在 HTML 的 `</body>` 前注入同目录 `quietshift-hooks.js`，不要重复引用。打包前先把需要的运行依赖合并成静态文件。每次预热使用独立浏览器配置，不依赖旧窗口 localStorage 自动共享。

### Tauri 2

将开发包中的 `quietshift-tauri-0.7.1.crate` 解包为本地 Rust 路径依赖。使用 `quietshift_tauri::builder()` 创建单窗口宿主，在前端调用 `window.quietshift.registerState(...)`。参考 `studio/tauri` 和 `platforms/example/tauri`。示例工程保留旧版路径和锁文件，`studio/tests/tauri.py` 演示如何在临时副本中切换至 0.7.1。

```powershell
qs init .\bundle --kind tauri --id org.example.weave --entry weave.exe --file accent.txt
```

先在目标环境编译应用，放入 `bundle`。如需操作系统代码签名，应在构建发布包前签署最终二进制。Studio 接收编译产物，不替应用编译 Rust、安装 WebView2 或执行系统签名。原生应用要求构建机、Studio 和目标设备使用相同的系统与架构。

### 交接约定

- Electron 与 Tauri 的 `capture` 返回小型、可 JSON 序列化且有架构号的状态。`restore` 拒绝不兼容状态。正确处理光标、选区方向、滚动和活动视图。单条进程消息上限 1 MiB，保留封装余量。
- `isBusy` 表达长事务、对话框、拖动及不可打断操作。失焦、最小化或编辑时允许等候。`healthCheck` 检查关键数据、控件和功能是否可用。接受输入前完成最终恢复，允许短暂只读。
- 在观察期保留旧进程。试用失败可返回旧窗口，能恢复的内容以上次成功送达的快照与已提交数据为限。旧进程和新进程不能同时执行只允许一次的操作。跨进程任务由稳定的监督进程持有，显式配置 `openClient` 的 `tasks`，并按任务键去重。

## 3　建立本机发布源

在一个终端启动服务，在第二个终端管理同一实例。下面假设已经生成 `expenses` 且尚未发布。

```powershell
qs studio --open
```

```powershell
qs create .\expenses --name 我的账本
qs build .\expenses --out .\edition1.qsrelease
qs preflight .\edition1.qsrelease
qs publish .\edition1.qsrelease --title 支出总览 --notes 首次交付
qs status org.example.expenses
```

`create` 默认创建独立的 Ed25519 签名密钥和从 1 开始的序号。也可以从 Studio 新建匹配 ID 和框架的应用，选择现有私钥引用。`build` 和 `enroll` 拒绝覆盖文件，请使用新路径。构建输出位置需支持同卷硬链接。`preflight` 不占用发布序号。`publish` 再次执行预检，将签名指纹与清单摘要绑定到本次提交，随后回读上线的 QSU 并核验签名和摘要，成功返回 `signatureVerified: true`。

## 4　为每台设备安装一次

```powershell
qs enroll org.example.expenses --name 设备甲 --out .\a.studio.json
qs install .\a.studio.json --device .\device-a --runtime C:\Python314\python.exe --report
qs inspect .\device-a
qs start .\device-a
```

登记文件通过可信渠道单独交付。设备首次安装必须在线，`--device` 指向不存在的目录。安装核对应用、目标系统、基线签名和分块，通过后才提交设备目录。基线已经是当时分配给该设备的版本。每台设备独立执行登记，不能复用同一文件。`--report` 仅在允许发送版本结果和传输统计时开启。安装本身不会产生一次更新成功投票。

- Electron 的 `--runtime` 指向独立 Electron 可执行文件。Tauri 省略该参数。Python 指向真实解释器。Windows 虚拟环境通常带有重定向启动器，可能导致 PID 不匹配，优先选实际的 `python.exe`。Assist 可通过 `--packages` 指定本机已审核的依赖目录。
- Assist 在 Windows 可用 `--tray .\shell.json` 启用本机托盘。例如 `{"title":"简账","key":"L","notifications":false}`。在部署前检查快捷键冲突、通知权限与应用处理命令的能力。
- 客户端启动后默认每 3 秒检查，`--interval` 接受至少 100 毫秒的整数。部署到更多设备时按服务容量延长间隔。连接异常时仍可启动已验签且文件完整的本地内容。`inspect` 展示基线、已确认序号和本地补报计数，无法证明前台程序健康。
- 由宿主自行接入时可调用 `require('quietshift-rc')` 导出的 `scan/init/build/provision/inspect/refresh/openClient`。`openClient` 返回 `check/status/checkpoint/job/flush/reportStatus/close`。在退出路径等待 `close()`。本机自签证书模式需要向 `provision` 和 `openClient` 显式传入 `local: true`，仅在专用 Node 进程使用。该选项会追加本进程默认信任，系统证书库保持原样。声明见 `index.d.ts`，类型用例见 `tests/use.ts`。

## 5　后续只上传一个文件

修改 `expenses/image` 后执行 `qs build .\expenses --out .\edition2.qsrelease`。打开目标应用的「发布新版本」，使用「导入 .qsrelease」。核对文件数、入口、变更清单和预期的索引摘要。先预检，确认目标平台、签名指纹、说明、版本和比例再签发。原有客户端保持运行，无需重装。切回客户端暂停输入，观察「更新监控」。打包成功或已分配版本都不能证明客户端已通过健康检查。

也可通过 CLI 执行同一流程。下例假设已发布 v1，有多台完成登记、开通回报且确认可回退的测试设备，v2 尚未发布。先启用策略，再发版。

```powershell
qs policy org.example.expenses --mode rollback --minimum 2 --threshold 50 --ack
qs publish .\edition2.qsrelease --title 分类小计 --percent 20
qs status org.example.expenses
```

| 场景 | 操作 |
|---|---|
| 小范围观察后需要暂停新增设备 | `qs rollout org.example.expenses --version 2 --percent 20 --pause` |
| 保持原比例继续发布 | `qs rollout org.example.expenses --version 2 --percent 20` |
| 已核对结果，扩大到所有设备 | `qs rollout org.example.expenses --version 2 --percent 100` |
| 人工恢复 v1 功能 | `qs rollback org.example.expenses --from 1 --title 恢复支出总览` |
| 只冻结后续有问题的版本，人工判断 | `qs policy org.example.expenses --mode pause --minimum 20 --threshold 10` |
| 后续不使用自动保护 | `qs policy org.example.expenses --mode off --minimum 20 --threshold 10` |

以上动作分别适用不同状态，不要顺序照抄。首版和回退必须全量发布。灰度仅限最新一期，比例 1 到 100，只能持平或增大。暂停时保持原比例。灰度没有完成时，可以回退或扩大比例。已经领取版本的设备可以继续下载。分组依据应用 ID 和设备身份稳定计算。三台设备按 20% 灰度可能一台都未选中。

### 何时自动回退

1. 客户端先验证签名、序号、平台和资源内容，在后台准备新窗口。忙碌状态解除后交接，观察期通过才确认。试用失败可就地返回保留的旧进程，客户端隔离失败序号。这个过程可以在与 Studio 断连时完成。
2. 回报在设备侧落盘。服务恢复后可补报。Studio 只统计已登记设备针对最新、仍在观察的普通版本的第一条有效结果。成功、激活失败、交接失败或健康失败可参与。下载中断、跳过、普通共享配置和模拟验证不参加决策。
3. 当样本量达到 `minimum` 且失败比例达到或超过 `threshold`，Studio 立即冻结该版。`pause` 等待管理员处理。`rollback` 会用当前签名私钥，将上一版内容以全新序号全量签发。策略配置只影响之后的普通版本，首版和历史重签不会递归触发。自动恢复的内容固定为紧邻上一序号，发布前先验证它可用。
4. 若密钥、磁盘或历史资源异常导致签发失败，版本保持冻结。管理员修复后在发布保护页重试。检查 `qs status` 的 `decisions`、`history` 和每台客户端的 `qs inspect`，不要把“已签发”当成“已全部恢复”。

`minimum` 取 2 到 100000，`threshold` 取 1 到 100 的整数百分比。`2 / 50%` 仅为演练。设备首次安装在故障版本上时没有上一进程可切回。完全离线、未启用回报、进程来不及生成收据或设备失联，均可能使平台无法及时作出判断。对数据格式执行不可逆迁移前，停用自动回退并另行设计恢复流程。

### 结果口径

`--report` 默认关闭。开启后发送版本、尝试标识、结果与原因、完成时间、耗时和下载、复用、续传字节数。关闭时客户端仍须用通道和设备标识请求更新，Studio 会记录分配信息。统计不上传表单、聊天或业务数据库内容。`reports` 目录按通道隔离。受限的本机目录应能持久写入。每个通道的待发加拒收记录上限为 1024。达到上限会丢弃新记录并报告异常。写盘失败时只能先留在内存。永久拒收保留为 `.rejected`，检查权限与凭据，不要改写已提交的结果。

## 6　签名与配置更新

| 对象 | 核查方式 |
|---|---|
| 开发工具和便携包 | 从可信来源取得独立 SHA-256 清单，解压前对照。RC1 启动器没有 Authenticode 签名 |
| `.qsrelease` | 原始资源、UTF-8 索引和 72 字节尾部。索引记录每 4 MiB 的 SHA-256，检查误传或损坏。只接受来源可靠的构建产物 |
| `.qsu` 与 `.qsb` | Studio 使用 Ed25519 签发应用 ID、单调递增的序号和清单。客户端先验签，再核对资源块和整个文件。部署需保留相应的资源块 |
| 设备配置 | 通过受控渠道独立核对应用 ID、HTTPS 源、公钥指纹和设备登记。任何能替换首次配置的人都可能改变信任来源 |

**密钥轮换。** 私钥在工作区 `keys` 中，本机生成的是未加密 PKCS#8 文件。保护工作区访问权限。项目最多信任 4 把 Ed25519 公钥。先添加新公钥，再从可信 Studio 导出同一应用的通用配置。退出客户端，执行 `qs refresh .\device-a --profile .\trust.studio.json`。刷新保留该机登记，只接受相同应用、框架和端点。新配置带有登记时必须与原登记一致。程序会复核基线及仍在使用的签名缓存。确认设备都接收新信任后再切换签名密钥。若基线仍由旧密钥签名，不能简单删除该公钥。需先通过可信部署重新建立基线并妥善迁移数据。

**撤销设备。** `qs retire .\a.studio.json --ack` 撤销这台设备的回报资格。项目更新通道仍为持有路径的设备提供下载。若需要逐台限制读取，应在网络侧部署身份和访问控制。登记、回报和灰度均不能代替业务身份认证。

## 7　局域网部署与运维

默认只允许本机体验。两台物理机器不能共享 `127.0.0.1`。在预定服务机使用独立工作区，并在首次登记前设置可达的域名、网卡地址、服务端证书链和 TLS 私钥。下面是需要替换的示意值，管理界面仍只监听本机。

```powershell
$env:QS_FEED_BIND = "10.0.0.12"
$env:QS_FEED_ORIGIN = "https://updates.example.org:17371"
$env:QS_TLS_CERT = "D:\qs-tls\chain.pem"
$env:QS_TLS_KEY = "D:\qs-tls\service.pem"
qs studio --root D:\qs-private\studio --session D:\qs-private\ops.session.json --open
```

在管理命令中传同一 `--session`。管理员凭据和登录链接仅供本机受信任人员使用。默认根目录在 Windows 的 `%LOCALAPPDATA%\QuietShift\RC1\studio` 或其他系统的 `~/.local/share/QuietShift/RC1/studio`，默认会话文件在其上一级。更改工作区时同时指定不同的会话文件。管理端用 `--port`，更新端用 `--feed-port`。退出用页面的停止操作或 `qs stop`。关闭标签页不会停止服务。

- `QS_FEED_ORIGIN` 必须是规范 HTTPS 源，不含路径和末尾斜杠。证书域名和端口应与客户端访问地址匹配。客户端使用私有 CA 时，在启动该进程前配置 `NODE_EXTRA_CA_CERTS`。本机模式证书约 60 天到期，重启服务时若不足一天将重新生成，设备需用同地址的新配置刷新信任。
- 只允许受控网段访问更新端口。保留 Range、ETag、原始字节和返回码。关闭重定向、共享缓存及含凭据的路径日志。不要把管理端口公开到局域网。签名私钥与 TLS 私钥分别管理。
- 管理员可以签发有时限、按项目划分的发布者或观察者权限。能发布的人可以向设备交付可执行代码，需按高权限管理。管理员会话不是只读密钥。
- 通过「备份与恢复」创建、校验、转存加密备份。另行保管口令、外部证书与运行参数。恢复到新工作区，核对最新序号不低于客户端已接受的版本再让设备连接。不要让两个进程同时打开同一工作区。

## 8　排查

普通命令成功返回 JSON，帮助和版本为文本。`start` 持续输出阶段事件。CLI 操作失败通常退出 1，参数或执行错误写到标准错误，包含 `code` 和 `message`。`scan` 发现阻断项时在标准输出保留完整报告并退出 2。

| 提示 | 检查项 |
|---|---|
| `USAGE`、`CONFIG`、`JSON` | 用 `qs --help` 复核命令和 UTF-8 配置，除 `--file` 外不要重复选项 |
| `ASSIST`、`PLATFORM` | 核实解释器和源码目录，确认原生发行目标匹配当前 Studio |
| `PATH`、`SECRET`、`CHANGED`、`BUNDLE` | 清理路径冲突、凭据与链接，从停止写入的构建目录重新生成新文件 |
| `EXISTS`、`BUSY` | 指定新输出目录，或先退出原客户端，不删除所有权文件 |
| `SESSION`、`ENOENT`、`ECONNREFUSED` | 确认当前工作区、进程、端口和会话文件对应同一实例 |
| `SOURCE`、`CERT`、`DEVICE` | 重新核对已登记设备和可信端点，保留 TLS 验证 |
| `STUDIO_409` | 重新读取版本或保护状态。可能已有发布、正在灰度或触发冻结 |
| `RECEIPT` 或提交时断网 | 操作可能已成功。先查历史、序号和摘要，确认后再决定是否重发 |
| `waiting` 持续 | 切回应用，结束输入法组合、弹窗和长事务，核对自定义忙碌回调 |
| 已签发却无回报 | 核对登记、`--report`、设备实际获配版本及本地 `pending/rejected`，检查服务连通性 |

完整测试条件与边界见 [兼容性清单](COMPATIBILITY.md) 和 [验收记录](VALIDATION.md)。
