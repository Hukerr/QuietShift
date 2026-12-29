# QuietShift 0.9.5 · 第三方桌面软件接入试点

**拾页** 将 [Smart Notepad 0.2.0](https://github.com/SavioCodes/bloco-notas-inteligente/tree/3fadb256e1d479f94891de85a1e76b5940d05124) 接到 QuietShift。上游提供真实的 Tk 界面、笔记模型、SQLite 仓库、回收站、分析、Markdown 预览和备份。新增的助手窗口、托盘、快捷键和下载用于验证升级中更复杂的业务场景。所有改动都在试点副本中完成，无需用户提供原有笔记。

- [免安装版使用方法](START.md) · [实测回放](replay.html) · [验收记录](VALIDATION.md) · [许可与来源](THIRD_PARTY.md)
- [实测编辑器截图](evidence/editor.png) · [实测助手截图](evidence/assistant.png)
- Windows 10/11 x64。打包产物在 `dist/QuietShift-Pilot-0.9.5-win-x64`。先用「体验连续升级」观察 v1 至 v5，再用「拾页」进入固定资料库。

## 接入成本

上游固定在提交 `3fadb256e1d479f94891de85a1e76b5940d05124`，[原始压缩包](upstream/smart-notepad-0.2.0.zip) 和 [MIT 许可](upstream/LICENSE) 已随源码保存。`origin.py` 先检查 ZIP 的 SHA-256、提交号、文件数和许可，再在临时目录生成工作副本。使用 `python -B pilot/origin.py` 查看完整差异。

原应用的 13 个 Python 模块共 2,233 行。只修改 `src/smart_notepad/ui.py` 的窗口构造器，增加关键字参数 `root`，调用方没传时仍自行创建窗口。按统一差异计算为 **新增 2 行、删除 1 行**。其余 12 个模块逐字节保留。SDK、签名协议与 Studio 均沿用已经交付的版本。

实际接入还需要下列独立代码。数字按物理行统计，包括注释、空行和演示逻辑，未计测试、开发工具、文档、模型、依赖与生成文件。

| 位置 | 行数 | 职责 |
|---|---:|---|
| [app/notes.py](app/notes.py) + [app/lease.py](app/lease.py) | 396 | 主窗口状态、只读准备、写锁、保存、恢复与宿主任务 |
| [app/panel.py](app/panel.py) | 214 | 助手窗口、草稿、进度与游标恢复 |
| [app/surface.py](app/surface.py) + `app/editions` | 186 | 中文菜单、布局、主题与不同版本的统计功能 |
| [system.py](system.py) + [shell.cjs](shell.cjs) | 213 | Windows 消息窗口、托盘、全局快捷键、消息转发 |
| [worker.cjs](worker.cjs) | 85 | 本地 Qwen 和 64 MiB HTTP 样本 |
| [start.cjs](start.cjs) + [launcher.rs](launcher.rs) | 185 | 常驻进程、启动入口、升级演示与自测 |
| **合计** | **1,279** | 特定于本试点的应用代码 |

这些数字说明哪些行为需要应用自己定义。换一个宿主时，重点评估窗口状态、保存回调、写权限、后台任务的幂等性与新旧数据格式兼容性。这里没有测算任意应用需要的行数。

## 从开发包重新接入

将源码包和 Windows 包完整解压到同一工作目录。使用 Windows x64、Python 3.12 以上、`cryptography` 和 Node.js 24.22.3。此路径直接复用经摘要固定的 Windows 运行库、两个 EXE 启动器与模型，无需联网、Rust、npm install 或自备私钥。在能看见 `pilot`、`dist` 和 `QuietShift-Pilot-0.9.5-win-x64` 三个目录的位置使用 PowerShell。

```powershell
python -B -X utf8 pilot/build.py integrate --runtime ".\QuietShift-Pilot-0.9.5-win-x64" --out ".\rebuilt"
& ".\rebuilt\QuietShift-Pilot-0.9.5-win-x64\体验连续升级.exe"
```

第一条命令在新目录中完成上游校验与补丁、链接两个现有 SDK 包、生成基础镜像、按顺序构建并签发 v2 至 v4、重新签发 v3 为 v5、逐块比对及复制已核验的运行库。目标应用目录已存在时会退出。`--runtime` 只取固定版本的运行组件，笔记本代码和更新包由当前源码重新构建。完整 QuietShift 仓库也可以直接执行 `python -B -X utf8 pilot/build.py integrate --out .\fresh`。这条完整构建路径需要原有 Weave 0.7.0 运行库 ZIP、Chat 目录、CPython 3.14.2 及其标准库和 DLL、Rust 1.93.1 MSVC、Windows SDK，详见 [runtime.py](runtime.py)。

想单独研究接入时，可用 `python -B -X utf8 pilot/prepare.py .\images`。结果包含新建的 `quietshift` 目录、`node_modules`、补丁和许可。`prepare.py` 核对本地 SDK 摘要并调用真实的 `quietshift-native init / build / sign / publish / rollback / history --verify`。发布目标仅为临时本地目录。每次构建生成一对仅供演示的 Ed25519 密钥，构建结束即销毁私钥，安装目录只含公钥。重建后因密钥和签名不同，整包字节也会变化。长期维护要单独保管固定签名密钥、设置新的应用编号，并管理客户端信任。

## 如何交接

1. Node 常驻管理进程通过 `openNative` 以锁定的解释器和 `python` 框架启动已验证的 Python 镜像。v2 加入字符数，v3 加行数，v4 改成字节数，v5 使用 v3 的应用内容和更高序号。体验包只使用本地更新源。故障测试使用独立 Studio 0.9.0 和回环 HTTPS。
2. 旧进程仍可编辑时，隐藏的候选进程通过 SQLite `mode=ro` 和 `query_only` 读取既有数据。当前窗口有输入、组词、弹窗、尚未完成的搜索、任务提交或窗口状态不合适时保持等待。交接时检查多次快照并短暂限制输入。
3. `capture` 记录当前笔记、标题、标签、搜索、视图、主题、未保存内容、插入点、选区、滚动位置、三个分隔条和助手草稿。旧实例封存时交出 `writer.lock`，新实例通过 Windows `CreateFileW` 独占打开并检查数据库，随后才可写入。编辑器保留刻意输入的尾部空行，修复原版新建笔记的延迟刷新覆盖输入问题。
4. 稳定的后台任务进程独立接收本地模型流和文件数据，按任务键写入 SQLite。界面拿现有序号继续读取，补到最新进度。观察期间的托盘事件排队，确认后才发给存活的实例。稳定的系统消息窗口只在已确认版本改变时更新托盘或请求可选系统提示。
5. 观察期候选进程死亡时，Windows 释放文件锁，SQLite 恢复未提交事务，管理进程把已收到的编辑状态交还给旧实例。失败序号被隔离。重新签发只回退程序内容，已提交的数据仍保留。完整退出后再打开使用已确认镜像，按磁盘已保存的笔记和近期任务重建助手。

## 使用边界

仅使用独立、未加密的试点资料库。请勿将已有私人数据直接拷入测试目录。笔记、任务结果与备份均以明文保存在当前 Windows 用户的本地目录。仅验证同一台机器和一组兼容的数据结构。文件锁约束参与约定的应用进程，无法阻止绕开应用直接修改数据库的第三方程序。签名只能验证发布者与内容完整性，应用代码需要信任。

交接有短暂的只读期。快照协议单帧为 1 MiB，文本和附属状态应留出 JSON 编码余量。撤销栈、尚未交给管理进程的按键、整个操作系统断电前的未持久化编辑、任意数据库结构迁移和第三方快捷键冲突下的全局响应均不在保证范围内。助手只在本机运行，连续生成能力取决于 CPU 与模型。文件是可复核的回环下载样本。实测范围为 Windows x64，未验证 macOS 和公网环境。
