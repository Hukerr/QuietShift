# QuietShift Studio 0.9.0 验收记录

环境为 Windows x64、Node.js 24.22.3、Python 3.14.2、Rust 1.93.1。服务另测 WSL2 Ubuntu 24.04、Node.js 22.22.0、OpenSSL 3。全部使用临时应用、测试密钥和回环 HTTPS。Windows 实窗测试在独立 Win32 桌面运行，核对进程、窗口句柄、窗口位置和输入焦点。测试驱动负责输入文稿和选区。

打开[实测回放](report.html)可查看故障时间线、分组和延迟。数据来自[保护记录](protection.json)、[负载记录](fleet.json)及[三种客户端记录](evidence.json)。图表为离线记录，控制台的在线指标由设备回报生成。

## 两台登记安装与五个签名版本

两份独立安装运行 Python/Tk 织笺。每轮设备 A 先成功确认新版。设备 B 进入观察期后停止 Studio，结束 B 的候选进程。SDK 在服务离线时恢复原窗口、原 PID、草稿、选区和焦点，留下 1 个待发的健康失败记录。重启服务后由客户端自动补报。两轮均采用至少 2 台、失败率达到 50% 的策略。

| 场景 | B 的窗口 PID | 结果 | 从开始重启服务到检测出决策 |
| --- | --- | --- | ---: |
| v2 自动暂停 | 51136 → 14764 → 51136 | 离线退出客户端再重开，PID 72856。补报触发暂停，新设备收到 v1。人工按 v1 重发 v3，B 确认进程 66412 | 76 ms |
| v4 自动回退 | 81316 → 22432 → 81316 → 28732 | 补报触发一次系统签发，按 v3 内容发 v5，新设备收到 v5。内容源于 v1 | 1923 ms |

- 两轮合计 6 次成功、2 次刻意触发的健康失败。v3、v5 均由两台设备分别确认。服务在收到补报后作出判断。耗时包含重启、客户端重试与轮询等待，只代表本次实验。
- 首轮离线重开用于确认没有进程内队列也会补发。重开后由测试重新写入同一份文稿。窗口交接和同进程本地回滚验证草稿延续，关闭应用后的业务数据保存由宿主负责。
- 两次故障均真实结束观察期进程。没有在管理数据库插入模拟健康票，没有调用验证台来触发保护。其他测试另用受控事件覆盖丢失回执、延迟、重复、不合格设备和旧版迟到结果。

## 千台和万台同时检查

每个系统分别运行 1000 和 10000 台模拟设备。服务和客户端分进程。客户端每批准备 48 条 TLS 连接，待所有连接验明证书且本地端口互异，再依次在同一个事件循环回合发出整批请求。每台先收到 200 和签名清单，再发条件请求得到 304。逐条核对响应状态、ETag、正文大小和摘要。服务端核对每台设备的版本及分配记录。

| 环境 | 模拟设备 | 首轮连接准备 | 首查 P50 / P95 / P99 | 复查 P50 / P95 / P99 | 错误 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Windows | 1000 | 680.3 ms | 80.8 / 129.4 / 130.9 ms | 52.3 / 91.1 / 91.9 ms | 0 |
| Windows | 10000 | 6252.3 ms | 554.9 / 1050.4 / 1102.6 ms | 443.4 / 816.4 / 864.2 ms | 0 |
| WSL2 Ubuntu | 1000 | 653 ms | 77.2 / 132.3 / 134.4 ms | 57 / 104.6 / 105.4 ms | 0 |
| WSL2 Ubuntu | 10000 | 4936.4 ms | 514.8 / 964.1 / 1088.5 ms | 405.6 / 727.3 / 761.8 ms | 0 |

- 共 44000 次检查。25% 目标灰度下，1000 台中 245 台获 v2，10000 台中 2517 台获 v2。其余使用 v1。两个系统的分组一致。万台首查清单正文总计 39830000 字节，复查正文为 0。
- 延迟从开始发送整批请求计至各响应读完，包含分发排队，不含前置 TLS 准备。万台首查分发分别用 232.2 和 112.1 ms。服务进程记录到的峰值内存分别为 904848 和 880084 KiB。压测专用连接上限设为台数加 32。普通启动默认上限 128，请按系统和内存预算调整。
- 服务按应用合并最多 128 个请求，最长等候目标 2 ms。实际调度受事件循环影响。提交前重新判断灰度和暂停，按目标版本验签和事务登记。测试覆盖排队时触发暂停、某版清单损坏、分配写入失败和回滚。
- 全部请求限于本地生成的测试端点。单次样本只能说明该环境的表现。未验证跨机公网、万台同时建立新连接、同时下载完整更新包或持续多日负载。

## 三个实际应用

| 应用 | 宿主 PID 顺序 | v2 与 v3 | 成功更新平均耗时 | 计入节省的字节 | 下载资源字节 |
| --- | --- | --- | ---: | ---: | ---: |
| Electron 44.8.0 折页 | 7584 → 62752 → 76876 | 2 次成功 | 1546 ms | 228531 | 1924 |
| Python 3.14.2 / Tk 8.6.15 织笺 | 53628 → 22904 → 34548 | 2 次成功 | 2417 ms | 17271 | 7 |
| Tauri 2.13.0 织笺 | 41816 → 52040 → 41816 → 26104 | 1 次主动诱发的健康失败、1 次成功 | 2442 ms | 7582215 | 7 |

- 折页落在第 2704 桶。1% 灰度时停在 v1，扩大到 100% 后交接。输入过程中保留反向选区和两个滚动位置，功能由字节数变成行数。按 v1 重发 v3 后恢复字节数。两个原生应用只替换了 7 字节的资源。三端采用回退版时均未下载资源块。耗时包括等待空闲和观察期，不能当作输入停顿。资源字节不含清单与协议开销。
- Tauri 0.7.0 的窗口在本轮独立桌面出现过持续等待。WebView2 子控件已获焦点，顶层焦点标记仍为假。另行交付 `quietshift-tauri-0.7.1.crate`。Windows 分支检查窗口线程、活动窗口、焦点子控件、可见性和可用的前台窗口信息。仍要求页面获得焦点，保留空闲、输入法和窗口状态限制。用新 crate 重新编译织笺，最小化 726 ms 和隐藏 728 ms 期间均未交接，恢复后通过。v2 观察期进程被主动终止后，v1 原窗口和草稿恢复。旧的已编译程序需重新构建才能使用此修复。
- 保护和并发复核脚本用 Python、cryptography 独立验证 13 份签名清单，从原文件还原资源摘要和版本来源，按全部设备 ID 重算每轮灰度分组和字节。脚本检查时序与分位数顺序，未存储逐请求时间序列。修改 26 项关键字段均被拒绝。另有 22 项窗口、草稿、焦点、隐藏状态及资源计数的负例。记录复核的目标是发现不一致，原始运行由下面的独立测试重现。

## 服务、界面与迁移

Windows 和 Linux 各通过 31 项服务测试。覆盖三角色和跨项目权限、构建中撤销、设备凭据、限额、预检、密钥轮换、预检后内容变更、分配与回报事务、签名失败保持冻结、重启重放决策、断网补交、回执丢失、磁盘写失败、备份损坏与恢复、HTTP 条件请求和范围请求、工作区互斥、进程中断及私有证书。

浏览器验证桌面和窄屏下的中文管理界面、预检、设置策略、授权和撤销、观察员视图、导出登记配置、备份、检查与恢复。验证台与已登记客户端分开。真实 0.8.0 建立独立项目，保留已暂停的 v2 和历史监控。通过 0.9 的命令行备份、验证和恢复。旧客户端能使用原配置验签并安装恢复副本签发的 v3，v4 开启新策略。原数据库摘要不变，旧版重开仍为 v2。

另外回归 108 项，含核心 Node 23、Python 25、桌面 14、对话 14、打包 6、接入层通道和镜像 13、传输 13。复核过往协议兼容性及 0.6 和 0.7 发行物。旧版 500 MiB 和多任务记录沿用原有证据。

## 复验

源码包根目录需要 Node 24、OpenSSL 3、Python 3.11 以上及 cryptography。三个既有 SDK 包已随源码提供。Windows 本地证书生成使用系统 PowerShell。

```powershell
python -B -X utf8 studio/build.py deps
node --test --test-concurrency=1 studio/tests/studio.test.cjs studio/tests/health.test.cjs studio/tests/access.test.cjs studio/tests/outbox.test.cjs studio/tests/backup.test.cjs studio/tests/preflight.test.cjs
python -B -X utf8 studio/tests/audit.py
python -B -X utf8 studio/tests/reliability.py
python -B -X utf8 studio/tests/report.py --check
```

容量脚本只在本机开启临时服务。全量运行前预留数 GiB 可用内存、足够的临时端口和文件描述符。传入 `--quick` 可只跑千台。脚本的 JSON 输出文件名应未被占用。

```powershell
node studio/tests/fleet.cjs fleet-local.json
```

Windows 图形测试需要 WebView2、可用的桌面会话，以及 `dist/` 下完整的 `QuietShift-Leaf-0.6.0-win-x64` 和 `QuietShift-Weave-0.7.0-win-x64` 目录。迁移测试还需原版 `QuietShift-Studio-0.8.0-win-x64`。Tauri 编译需要 Windows Rust MSVC 工具链和已缓存的 Cargo 依赖。逐条运行，使用全新输出目录和文件名。

```powershell
node studio/tests/migration.cjs
python -B -X utf8 studio/tests/tauri.py --target local-build --out local-crate
python -B -X utf8 integration/tests/isolate.py node studio/tests/windows.cjs electron.json
python -B -X utf8 integration/tests/isolate.py node studio/tests/native.cjs native.json local-build/release/quietshift-weave.exe
python -B -X utf8 studio/tests/audit.py electron.json native.json local-build/release/quietshift-weave.exe
python -B -X utf8 integration/tests/isolate.py node studio/tests/protection.cjs local-protection.json
python -B -X utf8 studio/tests/reliability.py local-protection.json fleet-local.json
```

构建 Windows 包需要折页 0.6.0 内的原始 Node.js 24.22.3 和许可证，或用 `--leaf` 指向具有相同 `runtime/node.exe` 和 `licenses/node.txt` 的目录。`verify` 校验三个 ZIP 的文件与内容、展开目录和 SHA-256 清单。便携测试用内置 Node 启动 `start.cmd`，禁用自动打开浏览器，验证独立工作区、设备登记、预检、权限、真实更新、停服离线重启和加密快照。

```powershell
python -B -X utf8 studio/build.py archive
python -B -X utf8 studio/build.py verify
python -B -X utf8 integration/tests/isolate.py node studio/tests/portable.cjs
```

未实测 macOS、企业身份系统、跨机容灾和第三方正式生产部署。当前仅为本地预览版。
