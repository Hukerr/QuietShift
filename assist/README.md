# QuietShift Assist 0.9.8

给已有的 Python/Tk 桌面程序接入无感更新。`qs-assist` 扫描一个源码目录，在新的目录生成适配入口和常驻启动器。启动器负责拉取并验证版本、等待空闲、切换窗口、观察健康状态和回退。应用仍然负责业务规则和持久化。

**先看效果**　Windows x64 解压 `quietshift-assist-0.9.8-win-x64.zip`，双击 `体验连续升级.exe`。也可直接打开[实测回放](replay.html)。[使用说明](START.md)介绍两个入口、热键和数据位置。[验证记录](VALIDATION.md)包含构建命令、故障注入和计时口径。

## 可直接接入的程序

- 一个可导入的 `tkinter.Tk` 子类。构造函数无参，或只接收一个 SQLite 仓库。一个 Tk 主循环可以带多个 `Toplevel`。入口模块须可安全导入。
- 可选的仓库通过 `Store(path)` 创建，在构造函数中用 `self._conn = sqlite3.connect(path)` 一类的写法保存连接，支持 `:memory:` 建库。实际属性名由扫描结果决定。业务方法每次都应访问仓库的当前连接。
- 工具只收集 `.py` 模块。选择应用包目录，排除虚拟环境和构建目录。扫描最多 4,000 个目录项、16 层、220 个 Python 模块，单个模块上限 1 MiB。已有的图标、动态库、模型、配置和依赖需另行安排。
- 让宿主管理主循环和关闭动作。标准输入输出供交接协议独占，日志用 `stderr`。直接启动旧入口的退出处理、工作目录和命令行参数不会自动沿用。

本轮验证的桌面环境是 Windows x64、CPython 3.14.2、Tk 8.6.15 和 Node.js 24.22.3。工具要求 Python 3.11 或以上，开发机需有 Tk、SQLite 和 Node.js，建议用 Node.js 24 LTS。wheel 自带固定版本的 QuietShift Core 0.6.0 与 Native 0.7.0，无需联网安装 npm 包。Windows 免安装示例已包含运行时。

## 五分钟试用

从开发资料 ZIP 解压后的根目录运行。下面用 PowerShell 和随包的上游副本，选择全新的工作目录即可多次试验。若要换成自己的项目，把 `$source` 改成实际源码目录，并指定独立且固定的应用编号。

```powershell
$work = Join-Path $env:TEMP ("qs-assist-" + [guid]::NewGuid().ToString("N"))
python -m venv "$work\env"
$py = "$work\env\Scripts\python.exe"
$qs = "$work\env\Scripts\qs-assist.exe"
& $py -m pip install --no-index --no-deps .\dist\quietshift_assist-0.9.8-py3-none-any.whl
& $py .\assist\upstream.py "$work\src"
$source = "$work\src\expense_tracker"
$app = "$work\project"
$key = "$work\demo-private.pem"
$id = "trial.ledger." + [guid]::NewGuid().ToString("N")
& $qs scan $source
& $qs init $source --id $id --out $app
Get-Content -Encoding utf8 "$app\assessment.json"
Get-Content -Encoding utf8 "$app\image\adapter.py"
```

`scan` 只读语法树并编译检查，不导入应用。`--json` 适合自动化。出现 `block` 时退出码为 2，生成器会拒绝项目。`review` 需要人工复核，包含模块路径和行号。原版示例有 7 条提示，涉及 SQLite、启动时调用主循环、弹窗和文件输出。检查生成的入口是否绕过旧的主循环，确认所有外部写入只在活动窗口发生。静态扫描无法覆盖动态导入、所有运行依赖或源码中隐藏的敏感信息。只构建可信应用。

确认后构建 v1，并在另一个 PowerShell 窗口打开应用。可在金额框输入 `23.60`，先不要按回车。

```powershell
& $qs build $app --key $key
Start-Process -FilePath $qs -ArgumentList ('start "' + $app + '"')
```

保留上述终端，在项目副本 `image/` 修改业务代码。以下命令先为本例改标题，发布后切回应用并停止输入片刻。窗口标题改变后按一次回车，检查账目是否只新增一次。

```powershell
& $py -c "from pathlib import Path; import sys; p = Path(sys.argv[1]); s = p.read_bytes(); assert b'Expense Tracker' in s; p.write_bytes(s.replace(b'Expense Tracker', b'Expense Tracker v2'))" "$app\image\expense_tracker\app.py"
& $qs publish $app --key $key
& $qs history $app
```

需要退回旧功能时，在原终端运行下一组命令。它将 v1 的内容重新签成更大的版本号 v3，保留已入账的数据。

```powershell
& $qs rollback $app 1 --key $key
& $qs history $app
```

**文件和信任边界**

- `init` 不修改输入源码，拒绝复用非空或已存在目录。`image/` 是独立副本，后续修改需要同步到这里。`assessment.json` 只反映生成时的审查结果。每次改动都应重新审查项目并测试候选版本。
- `build` 建立受信任的本地基线和公钥。示例首次生成项目外的 Ed25519 私钥，仅适用于一次性实验。正式使用时放到受限目录并独立备份，保留原密钥和版本历史。不能把密钥放在项目、分发包或源码仓库中。不同信任链使用不同应用编号。
- `publish` 自动构建、签名并写入本地 `quietshift/feed/`。`history` 校验历史。发布时不向公网传输数据。远程部署需自行托管 HTTPS 源，保留相对的 `blocks/` 和签名清单，仅从可信安装端配置更新源及公钥。签名只确认来源和完整性，应用代码拥有本地用户权限。
- `start` 使用当前 Python 运行环境。虚拟环境在 Windows 下由真实的基础解释器启动，单独加入该环境的包目录，不执行虚拟环境中的 `.pth` 文件。测试前确认第三方依赖能在隔离解释器中导入。
- 默认用户目录为 `%LOCALAPPDATA%\QuietShift\Assist\app-<id>`，其中 `application.db` 是新建的应用数据库。试用不会读取已有账本。接入生产资料前先离线备份，在副本上核对结构、导入路径和数据。不要让旧程序另开连接同时写入。

## 复用窗口和数据库适配

生成的 `image/adapter.py` 有两个入口。`build(session)` 创建主窗口，必要时调用 `session.sqlite`。`configure(session)` 在窗口构建后、回放快照前执行，用于注册额外行为。业务数据写入 `session.home` 下的受控位置，当前镜像目录会随旧进程退出而清理。

| 能力 | 接入方式 |
|---|---|
| 主窗口及附属窗口 | 自动记录位置、大小、可见性和焦点。保持控件路径稳定，或用 `session.windows.name(widget, "稳定名称")` 显式命名 |
| 动态窗口 | 首次打开时命名，注册同名 `session.windows.factories["名称"]` 无参工厂。工厂返回新的 `Toplevel`，子控件应有稳定名称 |
| 输入与列表 | 自动恢复 Text、Entry、组合框的内容、光标和选区，以及支持的滚动位置。Listbox、Treeview、Notebook、PanedWindow 记录选择、标签或分隔条位置。列表内容由 `session.refresh` 刷新，Treeview 需稳定的行 ID |
| 特殊状态 | 用 `capture_extra()` 和 `restore_extra(state)` 传递额外 JSON，不能包含密码。用 `session.windows.ignore.add(widget)` 排除特定控件，子控件要分别排除 |
| 业务保护 | 通过 `session.busy` 返回布尔值推迟升级，`session.healthy` 检查试运行，`session.activate(enabled)` 启停业务回调。在程序自行修改界面后可调用 `session.changed()` 提交快照 |
| 系统资源 | Windows 下的独立进程在版本切换时保留托盘与热键，切换期的操作暂存，最多 16 条。`session.actions` 注册消息处理函数 |

例如，以下配置适用于应用有 `memo` 子窗口和 `editor` 文本框的情况。需要隐藏的窗口可通过 `withdraw()` 保留实例。

```python
def configure(session):
    window = session.root
    session.windows.name(window.memo, "memo")
    session.windows.name(window.editor, "editor")
    session.actions["memo"] = lambda data: window.memo.deiconify()
    session.busy = lambda: bool(window.saving)
```

启用热键时，保留 `assist.json` 中由工具生成的 `id`，把 `tray` 从 `false` 换成以下对象。左键显示主窗口，右键和 Ctrl+Alt+Shift+L 调用 `memo`。通知默认关闭，改成 `true` 后会在新版本确认时向系统申请通知，显示效果取决于 Windows。热键冲突时仍可从程序内操作。

```json
{"title": "我的账本", "key": "L", "secondary": "memo", "notifications": false}
```

数据库接管要求同一台机器上的私有本地目录，文件系统支持硬链接与文件锁。首次建库通过内存模板和临时文件完成。预热进程以 `mode=ro` 和 `query_only` 打开，活动进程持有 `.qs-lock` 写锁。交接会关闭旧连接并重新打开新连接，保留行工厂、文本工厂、隔离级别、外键及递归触发器设置。禁止跨切换保留旧游标。表、视图、索引和触发器定义不一致时拒绝接管。数据库迁移、连接池、多库事务以及需要重建自定义函数的场景需另行适配。

## 恢复范围

- 一个应用的不同版本会在不同进程中运行。程序空闲并且可以交接时有短暂的只读阶段。事务、模态抓取以及带内容的密码框会阻止交接。密码框不进入标准快照，普通文本不会自动脱敏。
- 快照上限 900 KiB。只传递已记录的状态，无法搬运整个进程、任意原生控件、富文本样式或撤销历史。异常退出最多可恢复监督进程已收到的快照。持久化草稿需由应用实现。
- 观察期的新版本可以提交账目。应用版本回退时保留已提交记录，未提交事务由 SQLite 回滚。与数据库无关的邮件、网络请求、文件写入等副作用需由业务自行保证幂等。
- 本轮在第二款开源程序 [Tkinter Expense Tracker](THIRD_PARTY.md) 上验证。原版只使用生成入口。双窗口版的应用扩展和测试代码分别计数，详见[验证记录](VALIDATION.md)。目前没有对任意 EXE、Qt、Electron 或 Tauri 自动生成同等适配的承诺。
