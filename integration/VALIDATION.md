# QuietShift Electron 0.6.0 验收

[四项任务回放](workload-report.html)　·　[原始记录](workload-evidence.json)　·　[长任务接入](TASKS.md)

[交互式分块图](transfer-report.html)　·　[大文件记录](large-evidence.json)　·　[窗口与发布记录](evidence.json)　·　[部署说明](TRANSFER.md)

## 四项长任务跨三次升级和一次异常重启

Windows x64 独立桌面。测试把两个正式交付的本地 npm 包安装进折页的临时副本，在生成回复、下载、上传和视频编码全部开始后，按顺序投递三份签名应用。每轮等到确认再交付下一版。第 4 版已确认时，强制终止编辑器，检查进程失败状态，再强制终止启动器。随后不连接任务客户端，直接对 SQLite 做两次只读查询。新启动器从已确认的第 4 版启动。

| 实测点 | 窗口 PID | 回答片段 | 下载 MiB | 上传 MiB | 已导出帧 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 第 1 版 | 37772 | 3 | 5.25 | 5.50 | 20 |
| 第 2 版 | 55580 | 22 | 10.75 | 11.50 | 47 |
| 第 3 版 | 7028 | 40 | 17.50 | 19.00 | 80 |
| 第 4 版 | 30508 | 59 | 23.00 | 26.00 | 114 |
| 第 7.812 秒，只读查询 | 无 | 62 | 23.50 | 27.50 | 120 |
| 第 9.069 秒，只读查询 | 无 | 89 | 30.75 | 34.75 | 154 |
| 重新打开第 4 版 | 59132 | 105 | 34.50 | 39.75 | 181 |
| 第 30.083 秒，全部完成 | 59132 | 355 | 128 | 128 | 480 |

- **独立执行。** 两个启动器的 PID 分别为 22056 和 33200，工作进程始终为 67856。原启动器在第 7.687 秒已退出。间隔 1.257 秒的两次查询均确认 4 项状态为 `running`，序号等于持久化事件条数。原窗口已消失，原启动器 PID 查询返回 ESRCH。外部模型服务、HTTPS 服务、编码器与测试控制端继续运行。这段记录验证窗口与启动器退出后的行为，不包含整机重启。
- **回复。** 本机 llama.cpp 使用 Qwen2.5-0.5B-Instruct Q4_K_M，单次流式请求自然结束。原始 SSE 含 `stop` 和 `[DONE]`。独立解析得到 355 段非空内容，共 531 个字符。150 个界面样本逐个比对原始回复前缀、文件进度和视频帧数，未发现缺段、重复或回退。
- **文件与视频。** 本机 HTTPS 下载、上传各 134217728 字节。重新生成测试文件，下载后独立重读磁盘，上传由服务器计数并计算 SHA-256，三者相同。上传携带 `Idempotency-Key`。FFmpeg 以 24 帧每秒实际生成 640 × 360 的 MPEG-4 测试视频。ffprobe 逐帧读取 480 帧，时长 20 秒，文件 5060885 字节。归档保留这些实测值与摘要，不附视频和测试文件。
- **重复提交。** 五个窗口每次都用四个相同业务键提交。20 次提交调用里只有首次 4 次创建了任务。四个处理函数各进入一次。服务端只收到一次模型 POST、一次下载 GET 和一次上传 PUT。另有 12 个 Node 客户端同时提交同一任务的测试。未接入收费 API，不能从本次实验推断任意交易系统的扣费保证。
- **窗口与权限。** 每个窗口均核对活动、焦点、矩形、随机草稿和 2 到 8 的反向选区。窗口恢复期访问被拒绝，活动页面也不能提交未授权任务。测试程序在崩溃前单独保存应用快照，重开时恢复。业务文稿由应用保存，任务库只负责后台任务。
- **复验依据。** `workload_audit.py` 从套件重建三份镜像并检查签名、安装包、缓存、进程、请求和进度。另行改坏 17 项证据，包含重复请求、签名、草稿、崩溃间隔、文件摘要、帧数和显示内容，均被识别。复核已有记录时检查视频探测结果，重跑实验时才重新生成并解码视频。

## 500 MiB 应用更新实测

一个独立的 Electron Markdown 编辑器加载真实脚本，附带 500 MiB 可重建二进制文件 `library.bin`。功能脚本使用实际行数统计和 UTF-8 字节统计代码，加上测试用的合成查找表，将每版脚本固定到 200 KiB。大文件由确定性数据生成，无需把它随开发套件分发。

测试安装实际交付的两个 npm 包，调用 CLI 构建并签发 4 个版本。真实 `quietshift serve` 前串接本机 HTTPS 记录服务，按请求统计发给客户端的响应体，包括签名文件，不含 HTTP 头、TLS 和底层网络开销。客户端在独立的 Windows 桌面运行，测试从激活的进程目录重新读取 500 MiB 文件并计算 SHA-256。

| 场景 | 收到的资源 | 收到的签名清单 | 准备更新 | 交接 | 进程变化 |
| --- | ---: | ---: | ---: | ---: | --- |
| 无缓存，强制终止前 | 594,230 B | 107,936 B | 中途中断 | 未进入 | 停止下载进程 33508 |
| 重新打开后续传 | 524,013,543 B | 0 B | 14.270 秒 | 56 毫秒 | 31004 → 79780 |
| 已有资源库，改脚本 | 204,800 B | 107,936 B | 0.953 秒 | 32 毫秒 | 56668 → 69124 |
| 篡改第 3 版资源 | 670,555 B | 107,936 B | 拒绝 | 未进入 | 69124 继续工作 |
| 重试第 3 版途中发布第 4 版 | 670,555 B | 107,936 B | 2.890 秒 | 28 毫秒 | 69124 → 43140 |
| 关停两台测试服务器再离线打开 | 0 B | 0 B | 使用确认版 | 无交接 | 67820，直接打开第 4 版 |

- **无缓存和重启。** 轻量首发版使用独立缓存。7 个完整块共 561,461 字节。第 8 个块已写入 32,769 字节时，保持 HTTP 响应打开，强制终止下载进程，确认没有试运行或排队文件。重启后 16 次清单检查均为 304，首个块请求收到 206，剩余 284,498 字节。前后两次合计 524,607,773 字节资源，没有重复传输已存前缀。此处模拟进程突然退出，未做物理断电实验。
- **只改一个脚本。** 第 1 版自带完整块。第 2 版从内置资源复用 1,368 个块、524,402,973 字节。只下载 1 个块，加清单共 312,736 字节。与无缓存的 524,715,709 字节比较，响应体减少 **99.94%**。未计首发安装成本。签名、版本字段和 HTML 在清单中。此次单脚本改动恰好对应一整块。
- **改大文件内部。** 从第 248,512,869 字节偏移处开始替换 204,800 字节，清单中变化的资源块为 670,555 字节。第一次人为改坏响应内容，客户端拒绝入队。重试传输过程中发布 v4，复用了刚取回的有效块和首发版的统计脚本。v3 收到 `superseded`，只有 v4 被选择、确认。表中故障注入和成功重试分别计量，合计 1,556,982 字节。重启时本地文件与改动后的全文件摘要一致。
- **窗口与工作。** 改脚本及中途换版两组在响应未结束时继续输入。三次交接在预热后继续编辑，再恢复全文、反向选区 5 至 15、两栏滚动位置 196 与约 105.33、焦点和矩形。功能读数依次为 5,667 字节、5,679 字节、122 行。
- **计时口径。** 准备更新指调用 `check()` 到入队完成，包括本地读取、校验和刻意等待编辑或发版。交接从 `switching` 到 `observing`，排除网络、组装、预热、等待空闲和观察期。此组超时为 60 秒，观察期 480 毫秒，空闲阈值 300 毫秒。均为单机单次样本。未测公网吞吐、物理屏幕丢帧或 2 GiB 上限的性能。

## 常规接入、发布和故障恢复

Windows x64、Node.js 24.22.3、Electron 44.8.0。测试先从没有 SDK 的 7 文件项目用 `npm start` 打开原应用。离线安装 SDK 用时 1.583 秒，初始化 0.938 秒，预览至确认退出 6.085 秒，总计时 8.605 秒。各项单独四舍五入。`hooks.js` 26 行，`start.cjs` 20 行。原项目文件摘要全部保持一致。

使用生成的脚本在本地发布后，进程 20396 交给 77884，确认缓存与签发摘要相同。再用独立的工程和密钥启动 HTTPS 服务，保持启动器进程 21184 运行，不手动催促更新。轮询设为 240 毫秒，合并等待 400 毫秒，空闲阈值 620 毫秒，观察期 520 毫秒。共收到 3 次 200 和 29 次 304。

| 操作 | 窗口进程 | 功能读数 | 交接 | 观察至确认 |
| --- | --- | --- | --- | --- |
| 发布第 2 版 | 17156 → 30816 | 5210 字节 | 38 毫秒 | 530 毫秒 |
| 改为行数统计，发布第 3 版 | 30816 → 75892 | 112 行 | 34 毫秒 | 539 毫秒 |
| `rollback 2` 后签发并发布第 4 版 | 75892 → 13760 | 5260 字节 | 36 毫秒 | 528 毫秒 |

另外连续签发 v2 至 v11，随后投递损坏的 v12。最终从 74192 直接交给 43028。最后一次操作后等待 513 毫秒，交接 33 毫秒。第 8.650 秒确认 v11，第 12.897 秒 v1 返回原有 161 行、去除换行后 3909 个字符的结果。之后投递有效 v12，在观察期终止其进程，231 毫秒后 v11 再次就绪，最后编辑内容保留。v13 被健康检查拒绝，v14 在内联更新断线重试后确认，最大化窗口离线重开成功。

## 复核交付记录

在未修改的开发套件解压根目录执行。需 Python 3.11+ 和 `cryptography`。实测 3.14.2 和 46.0.4。只复核记录无需 Electron、网络或预置大文件。

```powershell
python -B -X utf8 tests/workload_audit.py --negative
python -B -X utf8 tests/workload_report.py --check
python -B -X utf8 tests/audit.py --negative
python -B -X utf8 tests/large_audit.py --negative
python -B -X utf8 tests/report.py --check
```

1. `audit.py` 从 npm 模板、原始应用、功能代码和测试驱动独立重建 4 个内联镜像并验签。比对安装、编辑、观察、旧任务、恢复和发布历史。21 项单独改坏的记录均被拒绝。
2. `large_audit.py` 确认 npm 包摘要，复验 4 份 Ed25519 签名。独立按顺序重建原始和修改后的资源，逐块比对摘要和文件总摘要，核算每个 HTTPS 响应、续传偏移、版本选择、窗口状态和输入。17 项单独改坏的记录均被拒绝。
3. `workload_report.py --check` 比较任务回放的 HTML 与原记录，回放只显示实测点。`report.py --check` 从同一份已核对记录生成分块图并比较 HTML 字节。图中每格代表一个块，面积不表示大小。可以点击或用滑杆检查文件偏移和接收量。分发渠道仍需可信，记录没有第三方时间戳或公证。

## 在另一处重新实测

Windows x64 下使用 Node.js 24、npm、Python 3.11+、cryptography 和已缓存的 Electron 44.8.0、TypeScript 5.9.3、@types/node 24.19.2。脚本默认离线，读取本机 Electron 下载缓存。没有缓存时可从 [Electron 44.8.0 官方发布页](https://github.com/electron/electron/releases/tag/v44.8.0) 取得 `electron-v44.8.0-win32-x64.zip`。传 `--electron-zip 路径`。固定 SHA-256 为 `1c9319bab793492715f7668e0be0e6a30bf2a8577275e40035bd33601bf6f573`，脚本还会核对 npm 包中的官方校验表。缺少 npm 依赖缓存时显式加 `--online`，仅允许 npm 获取测试依赖。

```powershell
python -B -X utf8 tests/customer.py --report run.json
python -B -X utf8 tests/audit.py run.json --negative
python -B -X utf8 tests/large.py --report transfer.json
python -B -X utf8 tests/large_audit.py transfer.json --negative
python -B -X utf8 tests/report.py transfer.json --out run.html
```

大文件实验要求临时磁盘可用空间超过 6 GiB。脚本在临时项目生成资源，结束时清理。各组测试按顺序运行，避免窗口争用。

重新运行四任务实验还需 PATH 中的 `ffmpeg` 和 `ffprobe`（实测 8.0.1），以及可信的本地模型目录。可复用澄言 Windows 包的 `chat/ai`，包含 `qwen.gguf` 和配套的 `llama/llama-server.exe`、运行库。模型为 Qwen2.5-0.5B-Instruct-GGUF 的 Q4_K_M，llama.cpp 为 b13710 CPU x64。固定摘要见 `workload_audit.py`。该测试使用本机临时证书和回环服务，任务包不附模型和编码器。使用自己的完整路径替换示例。

```powershell
python -B -X utf8 tests/workload.py --ai "C:\QuietShift-Chat-win-x64\chat\ai" --report jobs.json
python -B -X utf8 tests/workload_audit.py jobs.json --negative
python -B -X utf8 tests/workload_report.py jobs.json --out jobs.html
```

测试要求四项工作在三次确认和重开期间仍全部运行。不同机器上的完成时间与回复可能变化。若任务先结束，本轮不满足重叠条件，测试会拒绝通过。

默认通过 Win32 `CreateDesktopW` 和 `CreateProcessW` 创建独立测试桌面，启动前核对桌面名称，不切换用户桌面。实测记录中 `desktop` 为 `isolated`。通过 `GetGUIThreadInfo` 检查线程的激活窗口与焦点控件，再对照 Chromium 的焦点和可编辑性。用户的输入桌面保持不变，因此记录中 `foreground` 为 false。

如需单独检查系统前台，在 `customer.py` 的命令末尾加 `--interactive`。最后一组实窗测试会等待用户空闲，在登录桌面按 `GetForegroundWindow` 判断。请先保存其他工作，不要在测试期间切换窗口。系统前台策略、远程会话或其他输入可能让该检查失败。`tests/native.py` 只处理当前测试进程的编辑器窗口。脚本会创建并清理临时项目、签名材料、只在测试子进程信任的本机 TLS 证书和一次性浏览器配置。不要在个人项目里单独运行内部驱动脚本。

## 判定依据

| 目标 | 证据与边界 |
| --- | --- |
| 应用接入前独立运行 | 在不含 SDK 的临时项目通过 `npm start` 启动，另传临时浏览器配置目录。`standalone.py` 检查这个进程树中的窗口标题和焦点，发出原生关闭请求并检查正常退出。另用 `baseline.cjs` 检查 Markdown 标题，点击加粗后复核 HTML，确认页面没有 Node 和 SDK 桥接对象。 |
| 普通工程低成本接入 | `customer.py` 从已有 Electron 环境开始计时，包含本地 npm 安装、`npx --offline quietshift init`、预览、真实换版确认和退出。上限 30 分钟。未测陌生开发者学习、改造复杂项目或首次下载 Electron 的时间。 |
| 接入代码不超过 50 行 | 逐行统计 `hooks.js` 和 `start.cjs`，包括空行。配置、临时预览器、原应用和测试驱动不计入。普通应用已有窗口工厂，7 个原始文件逐一对比摘要。业务层没有写管道协议。 |
| CLI 和类型 | 重复初始化保护、缺依赖、ESM、不明确的文件清单、私钥误入、打包防覆盖、签发与验签。安装包用 `tsc --strict --noEmit` 检查。另从不同工作目录运行生成的正式启动器，验证确认文件和关闭退出。 |
| 十次发布 | 独立项目签发 v2 至 v11，在合并时间内逐个投递。再投递损坏的高序号包，v1 只与 v11 交接。v11 增加 UTF-8 实际字节数统计，用功能、活动窗口 HWND、PID 和版本共同判断。接管窗口与隐藏预热时记录的 HWND 必须相同。 |
| 连续输入与状态 | 真实 Chromium 窗口使用合成 DOM 输入、组字开始与结束事件，另由系统调用最小化和恢复。逐次检查旧窗口仍可编辑，并重算 10 次输入后的全文摘要。最后只改变选区和滚动位置，保留实际录入的文本。核对中文、表情、反向选区、草稿与预览滚动、窗口矩形。对照原文和两次快照逐项比对。尚未覆盖真实硬件输入法和多屏切换。 |
| 旧任务完成 | v1 对 161 行文稿分批计数。v11 确认后仍未结束，随后检查返回结果、原 PID、旧进程退出和回收。 |
| 回退和隔离 | v12 观察期间新增编辑，等启动器收到后终止进程。原 v11 的同一 HWND 和编辑内容恢复。重启后拒绝重复序号。v13 业务健康检查主动返回 false，继续使用 v11。 |
| 网络恢复 | 本机 HTTPS 首次发送 4096 字节后断开。SDK 保留原窗口，用户继续编辑，重试收到完整 200 并切到 v14，随后 ETag 命中 304。换成不存在的本地更新源后，以同一缓存和最后快照恢复到最大化的 v14。此场景重试的是内联签名包。 |

## SDK 源码回归

在 `quietshift-electron-0.6.0-source.zip` 中的 `QuietShift` 目录执行以下命令。Windows 实测需要上述依赖和运行时。命令行使用 `python`，WSL 下可指定环境变量 `PYTHON=python3`。

```powershell
node --test integration/tests/channel.test.cjs integration/tests/image.test.cjs integration/tests/bridge.test.cjs integration/tests/tasks.test.cjs
python -B -X utf8 integration/tests/transfer.py
python -B -X utf8 integration/build.py pack
python -B -X utf8 integration/build.py verify-npm
python -B -X utf8 integration/tests/workload.py --report jobs.json
python -B -X utf8 integration/tests/workload_audit.py jobs.json --negative
python -B -X utf8 integration/tests/customer.py --report run.json
python -B -X utf8 integration/tests/audit.py run.json --negative
python -B -X utf8 integration/tests/large.py --report transfer.json
python -B -X utf8 integration/tests/large_audit.py transfer.json --negative
```

| 验证 | 范围 |
| --- | --- |
| 12 项任务与权限 | 并发去重、进程退出、重新连接、结果不确定时拒绝自动重放、取消、工作模块异常、游标、数据清理、权限限制。10 项任务测试另外用安装后的包复测。 |
| 13 项调度与镜像 | 预热撤回、观察排队、离线恢复、文件锁与写入失败、路径和大小、内容校验、20 MiB 文件前部插入数据后复用后续内容。 |
| 13 项传输 | 真 HTTPS 断线、自动重试、304 续传、200 与 416 回退、错误 206、改源、元数据损坏、坏签名、超时、取消、缓存修复、部分块落盘、同号冲突和更高版本抢占。 |
| 14 项安装后 CLI | `customer.py` 中运行 3 项初始化与兼容命令，11 项发布。覆盖签发、密钥、序号、历史、读取中原子替换、并发、发布崩溃、HTTPS、分块损坏与回退。 |
| 82 项既有回归 | 原工程组件 Node.js 23 项、Python 25 项、桌面进程 14 项、聊天服务与调度 14 项、打包恢复 6 项。另通过安装校验、跨语言签发、HTTPS、TypeScript、流式示例及 4 份历史对话回放。 |

上述 52 项接入层测试中，除 3 项初始化外，其余 49 项亦在 WSL2 Ubuntu 24.04 的 Node.js 22.22.0 通过。Linux 仅测无窗口逻辑。未验证 macOS 图形环境。源码中的 `workload.py` 默认查找 `dist/QuietShift-Chat-win-x64/chat/ai`，也可传 `--ai`。

若持有 0.3.0、0.4.0 和 0.5.0 各两个原版 npm 包及 0.2.0 Python wheel，可放在 `dist` 或通过 `--prior 目录` 指定位置，运行 `python -B -X utf8 integration/tests/legacy.py`。脚本校验既有包的固定摘要。实测 0.3.0 发行的第 17 版由 0.6.0 接续为第 18 版，原 Node 版本可验签、激活、解包，旧 Python 包可验签。原有内容按第 19 版恢复。0.4.0 的第 2 版内联工程在同路径升级，发布 10 MiB 分块第 3 版，再按第 4 版恢复内联、第 5 版恢复分块。原密钥、首发镜像和归档保持一致。另从 0.5.0 的第 3 版分块历史切换到 0.6.0 生成内联第 4 版、分块第 5 版，再用原 0.5.0 校验整份发布历史。

`python -B -X utf8 integration/build.py archive` 在 `dist` 中构建开发包、源码包和版本化摘要。`verify` 核对 npm 包、归档、验收数据和图表。归档需要当前两个 npm 包的摘要与三份实测记录相同。修改 SDK 后应重新运行三组实测，核对并更新 `evidence.json`、`large-evidence.json` 和 `workload-evidence.json`，再执行 `integration/tests/report.py` 和 `integration/tests/workload_report.py` 更新两张图。不同系统和 npm 版本可能产生不同归档字节。

在具有 GNU Coreutils 的终端中，进入 `dist` 后执行 `sha256sum --strict --check SHA256SUMS-electron-0.6.0.txt`。若另有 Windows 体验包，可以在同一目录执行 `sha256sum --strict --check SHA256SUMS-leaf-0.6.0.txt`。开发包与体验包各自解压后的根目录也有独立的 `SHA256SUMS.txt`。这些清单用于核对文件传输，首次取得时仍需可信来源。

## Windows 离线体验包

另一个压缩包 `quietshift-leaf-0.6.0-win-x64.zip` 包含完整运行环境。核心和适配器来自这两个 npm 包。`demo.py` 用已安装的 CLI 打包并签发，先后发布第 2、3 版，再恢复第 2 版的功能，以第 4 版发布。随包只分发公钥和签名更新。验证时复核镜像内的资源、签名、npm 文件、官方 Electron 归档、运行时摘要和解压目录。共 132 个文件。Windows x64 的 Rust 启动器未做系统代码签名。

如需重建，在源码包内先完成 `integration/build.py pack`。准备包含 MSVC 链接工具和标准库版权文档的 Rust 工具链，实测 rustc 1.93.1。准备 [Node.js v24.22.3 win-x64](https://nodejs.org/dist/v24.22.3/win-x64/node.exe) 和[对应的 LICENSE](https://raw.githubusercontent.com/nodejs/node/v24.22.3/LICENSE)，与上面同版本的官方 Electron ZIP 放在本机。构建器在使用前校验三者。若使用已有澄言体验目录和本机 Electron 下载缓存，可省略三个路径选项。

```powershell
$inputs = @('--node', 'C:\cache\node.exe', '--node-license', 'C:\cache\node-LICENSE.txt', '--electron-zip', 'C:\cache\electron-v44.8.0-win32-x64.zip')
python -B -X utf8 integration/demo.py build @inputs
python -B -X utf8 integration/demo.py test @inputs
```

每次构建创建临时发布密钥，签完即删除私钥，所以不同构建的 ZIP 摘要会变化。`dist/SHA256SUMS-leaf-0.6.0.txt` 只对应当次 ZIP。`test` 从 ZIP 解压到带空格的中文路径，在独立 Windows 桌面先执行 `折页.exe --self-test`，再无参运行原入口。实测自检依次读到 376 字节、16 行、恢复后的 376 字节，草稿快照保持一致。绘图始终由工作进程 14648 执行。强制结束已确认的第 4 版窗口后重开，继续从第 468 行看到第 1080 行，完整 PNG 的 SHA-256 为 `5c7336222efc70e2b76565accf4f4c12856243af7208952e3b3b869c37f2b24d`。

普通入口依次使用进程 43348、80420、46228、47204。首个更新至少等待 6 秒，逐次检查活动窗口、矩形、身份和确认包。第 4 版确认后正常关闭，检查临时目录已清理，等待 1.3 秒后检查任务仍在前进，再次双击对应的启动程序。两次启动只留下一个绘图任务，工作进程 50688 的记录从第 60 条推进至 126 条并完成。

三轮资源复用率分别为 89.3%、89.4%、100%，从本地源读取 13,102 字节、12,886 字节和 0 字节，另读签名清单。体验包使用小型本地块库，不含模型和编码器。500 MiB 的网络用例由 `large.py` 单独执行。
