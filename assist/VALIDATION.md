# QuietShift Assist 0.9.8 验证记录

本轮检查两个问题。一个已有的 Tk 账本是否能用生成的入口跨进程更新。加上第二个窗口和真实写事务后，失败的候选版本能否把业务交回旧版本。

[回放](replay.html)读取这两轮试验的汇总结果。数字来自同一台 Windows x64 开发机上的单次采样，不代表延迟承诺。界面图来自另一次无测试驱动的体验版运行，使用 48 笔合成数据。

## 接入工作量

[上游来源](THIRD_PARTY.md)固定到 `fb1e55d2a39f7044163947c32373928628bbc6eb`，保留 MIT 原文。`upstream.py` 验证 ZIP 的 SHA-256 和许可后读取 6 个模块。两种接入都逐文件比较原始字节。

| 对象 | 数量 | 验证方法 |
|---|---:|---|
| 原版源码 | 6 个模块，0 处编辑 | 比较扫描摘要、生成文件和签名镜像的逐项摘要 |
| 原版入口 | 自动生成 18 行，手写 0 行 | 从已安装 wheel 调用 CLI。等待 v1 金额输入后再送出 v2 |
| 双窗口接入 | 手写 8 行 | 在生成的入口增加 2 行，另有 `ledger/hook.py` 6 行 |
| 可选应用功能 | 156 + 32 行 | `ledger/desk.py` 负责中文界面、备忘、样例账目等。`ledger/1.py` 到 `3.py` 分别为 8、12、12 行统计逻辑 |
| 测试驱动 | 仅故障试验 | 在独立构建中额外导入 `tests/drive.py` 并接入两行调用。正常发行包不含该驱动 |

以上行数包含空行，按分发文件统计。8 行只计算应用与适配器的连接代码。通用库、常驻进程、额外业务功能、测试工具和打包脚本都单独维护。此前拾页的 1,279 行也包含附加业务和系统功能，两个试点不能直接相除估算节省比例。

## 原版账本

在带空格的中文目录创建空虚拟环境，从本地 wheel 安装。提取上游副本后，用安装的 `qs-assist.exe` 接入原始账本。扫描结果为 0 个阻断和 7 项复核，分别覆盖主循环、4 个对话框、数据库连接和 CSV 文件输出。1,248 ms 是本机执行原版提取、扫描、生成、建立基线、发布以及核对历史的时间，不含安装依赖、人工审查和窗口测试。

[原版记录](evidence/bare.json)保留生成代码、文件清单、公钥、签名和窗口采样。v1 与 v2 使用相同的应用源码，用来独立检验接入是否可行。测试向专用桌面上有焦点的原生控件投递按键消息，v1 输入 23.60 并确认表为空。程序由 PID 36344 切换到 41764，两次窗口外框相同。v2 按一次回车，SQLite 仅有一行 2,360 分的 Food 记录。

另按 [README](README.md) 中的 PowerShell 命令启动全新实例。把标题改成 `Expense Tracker v2` 后发布，再用 `rollback 1` 恢复原始标题。三个版本使用三个不同 PID，v3 仍只有同一笔 2,360 分的账目。

## 双窗口与故障恢复

[双窗口记录](evidence/journey.json)包含 7 次完整状态采样、阶段事件、三个签名包和最终数据库记录。`tests/journey.cjs` 通过常驻进程驱动真实 Tk 事件循环，使用 `node:sqlite` 只读核对落盘内容，另用 `tests/frame.py` 观察原生窗口、键盘焦点及写锁。自动导出和删除仅替代文件选择及确认对话框，实际保存、删除和导出走原程序方法。

| 阶段 | 进程 PID | 核对结果 | 本次耗时 |
|---|---|---|---:|
| v1 等待 v2 | 42120 | 持有 `BEGIN IMMEDIATE`，候选进程的两个窗口均隐藏，写锁仍由旧进程持有 | 观察 1,108 ms |
| v1 交给 v2 | 42120 → 42724 | 结束事务后切到分类小计，保留筛选和备忘 | 118 ms |
| v2 交给 v3 | 42724 → 6440 | 改为单笔最高和均值，观察期内提交一笔并再次编辑 | 109 ms |
| v3 终止 | 6440 → 42724 | 恢复原 v2 的两个原生窗口句柄、备忘焦点、最新草稿和已提交账目。重复送出 v3 不会再启动 | 207 ms |
| v2 交给 v4 | 42724 → 39408 | 以更高序号重新签发 v2 内容，核对 `origin=2` | 119 ms |
| 关闭后离线重开 | 44548 | 删除临时更新源和远端块副本，从已确认的 v4 启动，数据库与备忘一致 | 未计时 |

交接使用监督进程时钟，从 `switching` 到 `observing`，不含等待、预热和 2,900 ms 观察期。恢复计时从请求终止 v3 到原 v2 返回 `idle`。事务等待时长包含原生窗口采样开销。测试先确认新备忘已送到监督进程，再结束 v3。尚未送达的按键和撤销栈不在恢复保证中。

两扇窗口在各采样点保持位置、尺寸，备忘保留中文、表情、末尾空行、滚动首行、光标 `32.2` 和选区 `32.2–35.2`。主窗口保留表单、备注选区、餐饮筛选和第 19 行的选中状态。48 笔样例加 3 笔提交，再删除 1 笔，最终逐行核对 50 笔。CSV 在删除前导出，含标题和 8 行筛选结果。清理后写锁可重新取得。

## 独立核验与回归

| 项目 | 检查范围 |
|---|---|
| `tests/audit.py` 与 `tests/images.py` | 不导入适配器，按固定原文和模板重算应用资源，独立验证两组公钥下的 4 份 Ed25519 签名、进程顺序、状态、数据与时间。分别篡改 32 处记录，逐一拒绝 |
| `tests/scan.py`、`tests/database.py`、`tests/shell.test.cjs` | Windows 与 WSL2 Ubuntu 24.04 各通过 8 + 5 + 2 项。包含不执行源码、拒绝错误构造及危险路径、发布历史、单写者、外键、递归触发器、故障后未提交写入回滚、托盘操作延后投递 |
| `tests/widgets.py` | 真实 Tk 窗口，验证动态窗口销毁和两次重建、密码遮蔽、模态抓取、末尾换行、输入框、列表、分隔条、组合框和树表 |
| `tests/shell.py` | Windows Explorer 会话下用隐藏托盘图标和投递消息，验证快捷键注册、冲突、释放、重新注册及通知载荷。没有请求可见通知 |
| `tests/launch.py` | 使用随包运行时和仅含系统目录的 PATH 启动正式 EXE。验证内置自检、体验版四个版本、固定资料版从 v1 到 v4，输入 42.80 后在 v4 保存一次并再次冷启动 |
| 原程序与已有项目 | 上游 20 项 pytest 通过。已有 108 项回归通过，覆盖组件 23 + 25、桌面 14、聊天 14 + 6、接入与传输 13 + 13。另核对历史签名兼容性、安装包及先前各阶段校验器。Studio 的 31 项服务测试也通过 |

操作系统焦点由 `GetGUIThreadInfo` 检查，窗口自动化运行在独立 Win32 桌面。样例截图仅获取测试实例窗口。未测试实体键盘、真实中文输入法组合过程、多显示器切换、通知实际可见性、长期生产运行或 macOS 桌面。WSL 只做非图形回归。

## 本地复验

在开发资料根目录操作。Windows 自动化需交互式登录会话，建议逐条执行。原机使用 CPython 3.14.2、Tk 8.6.15、SQLite 3.50.4、Node.js 24.22.3、cryptography 46.0.4。WSL 使用 Python 3.12.3 和 Node.js 22.22.0。应用运行无需安装 cryptography，独立签名校验需要它。

```powershell
python -B -X utf8 assist/package.py --verify
python -B -X utf8 assist/tests/audit.py
python -B -X utf8 assist/tests/scan.py
python -B -X utf8 assist/tests/database.py
node --test assist/tests/shell.test.cjs
python -B -X utf8 integration/tests/isolate.py python -B -X utf8 assist/tests/widgets.py
```

单独测试 Windows 托盘时，在有 Explorer 的普通会话运行 `python -B -X utf8 assist/tests/shell.py`。测试会短暂注册 Ctrl+Alt+Shift+L。请先关闭使用该快捷键的演示程序。

将 Windows 应用 ZIP 解压至开发资料的 `dist` 目录，保留顶层文件夹。下列命令安装到临时环境，并在新目录写入两份测试记录。

```powershell
$app = (Resolve-Path .\dist\QuietShift-Assist-0.9.8-win-x64).Path
$proof = Join-Path $env:TEMP ("assist-proof-" + [guid]::NewGuid().ToString("N"))
python -B -X utf8 assist/tests/installed.py --python "$app\python\python.exe" --reports $proof
python -B -X utf8 assist/tests/audit.py --reports $proof
python -B -X utf8 integration/tests/isolate.py python -B -X utf8 assist/tests/launch.py $app
python -B -X utf8 assist/build.py validate
```

把两个 ZIP 和 `SHA256SUMS-assist-0.9.8.txt` 也放入 `dist`，可执行 `python -B -X utf8 assist/build.py verify`。`archive` 从同一批输入重新打包，拒绝覆盖不同内容的现有发行文件。开发资料包含原始应用、许可、两份固定 npm 包、wheel、适配器源码、测试与回放。Windows 包不包含签名私钥、测试驱动或真实用户数据。

## 重新构建

- wheel 使用 `python -B -X utf8 assist/package.py --out 新建目录`，需 setuptools 70.1 以上，原机为 81.0.0。不要直接用源码目录替代装配命令，后者会加入经校验的两个 npm 包。
- 原始应用和全部上游测试可用 `python -B -X utf8 assist/upstream.py 新建目录` 取出，进入该目录运行 `python -B -m pytest tests`。
- 从源码编译启动器需要 Windows x64 SDK、Rust 1.93.1 和相同的 MSVC 构建环境。使用 `python -B -X utf8 assist/build.py assemble --out 新建目录 --runtime 已解压的应用目录`。运行库从本次 Windows 包或 0.9.5 拾页包按 990 个固定摘要复用。编译器或系统工具差异可能触发固定启动器摘要检查。
- 新建的演示构建使用一次性密钥，生成的公钥和签名会变化。用新的发行目录保留它。持续发布请使用 [README](README.md) 中显式指定密钥的流程。
