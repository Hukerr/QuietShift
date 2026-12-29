# 澄言 0.2.0 验收记录

当用户还在输入，先后收到三个版本时，能否等到停笔，只把窗口交给最后一个版本？在本机两轮长间隔测试中，v2、v3 都已经作为独立进程启动，两次都在后台退出。**用户看到的第一次切换是 v1 → v4**。另外两轮短间隔测试在启动中间版本前就合并了发布。

[交互回放](evidence.html) 可切换四轮记录，拖动查看前台窗口、隐藏进程、模型输出和故障恢复。原始文件来自测试会话。

## 四轮结果

| 发布方式与故障 | 前台进程 PID | 交接耗时 | 恢复耗时 | 生成时长 | 界面采样 | 原始材料 |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| 440 ms 连发 | 45432 → 73588 | 107 ms | — | 18.213 s | 266 | [事件](evidence/upgrade-report.json) · [SSE](evidence/upgrade-response.sse) · [行导出](evidence/upgrade-records.json) |
| 440 ms 连发后终止 v4 | 19272 → 77232 → 19272 | 145 ms | 279 ms | 19.124 s | 288 | [事件](evidence/crash-report.json) · [SSE](evidence/crash-response.sse) · [行导出](evidence/crash-records.json) |
| 2.6 s 间隔 | 72760 → 63224 | 177 ms | — | 19.347 s | 268 | [事件](evidence/spaced-report.json) · [SSE](evidence/spaced-response.sse) · [行导出](evidence/spaced-records.json) |
| 2.6 s 间隔后终止 v4 | 49024 → 63260 → 49024 | 136 ms | 295 ms | 18.406 s | 273 | [事件](evidence/spaced-crash-report.json) · [SSE](evidence/spaced-crash-response.sse) · [行导出](evidence/spaced-crash-records.json) |

交接计时从 `switching` 到 `observing`，包括前台窗口交接，不包括后台预热、等待输入和后续观察。恢复计时从进程退出事件到原窗口恢复 `idle`。生成时长从目标回复第一段到完成事件。各数值仅代表本机单次结果，无法推断所有设备的延迟上限。

四轮测试的目标回复各发出 **1 次请求**，对应 1 个模型响应 ID。每轮 355 段非空正文、531 个 Unicode 字符，结束原因为 `stop`，最后收到 `[DONE]`。原始模型正文和 SQLite 全文的 SHA-256 均为 `8bc2c3f738eda7d9d138915fe95d2e4b0ae0381e53d7f1867487058761d0d764`。1,095 次界面采样的消息序号均未倒退，每次所显示的内容均与模型输出截至该段的前缀一致。

## 拉开间隔后发生了什么

以第三轮为例。管理进程 PID 63764、模型进程 44052 和发布进程 29452 分工独立。时间从第二条会话收到首段文字算起。

| 时间 | 观测 |
| --- | --- |
| 0.528 s | 发布 v2。用户在 v1 保持组字状态。 |
| 2.537 s | 探针确认 v2 进程 77924 没有可见窗口，v1 仍为前台，界面已显示 46 段。 |
| 3.162 → 3.247 s | v3 发布并通过验签，v2 退出。 |
| 5.304 s | v3 进程 36812 在后台等待，v1 显示 100 段。 |
| 5.786 → 5.899 s | v4 发布并通过验签，v3 退出。 |
| 7.897 s | v4 进程 63224 隐藏等待，v1 显示 141 段。随后结束组字并等待空闲。 |
| 9.251 → 9.428 s | 首次交接，v4 接手并恢复输入焦点、反向选区和同一条回复。 |
| 11.058 → 11.081 s | 健康检查通过，确认 v4，v1 退出。此时模型已输出 195 段。 |
| 19.347 s | 再生成 160 段后回复正常结束。移除发布源再打开，离线启动 v4。 |

若用户已停笔、旧候选已开始接手，更新会等本次交接结束再继续。该分支由真实子进程测试覆盖，观察期间在 v2 新增的编辑会随下一轮交给 v4。不能把上表理解为所有发布时间组合都会跳过中间版本。

## 实窗与故障检查

测试平台为 Windows x64、随包 Node.js 24.22.3、SQLite 3.54.1、Tauri 2.13.0、WebView2、llama.cpp b13710 CPU 和 Qwen2.5-0.5B-Instruct Q4_K_M。本地模型使用单个推理线程，日常模式默认三个。测试中使用独立工作区，两条会话各发起一次真实推理。四轮采集之后又补了启动时队列占用重试和原生启动器参数转发，分别有独立回归。

- 第一条会话发送包含 `日程.md` 的问题，确认文件内容进入推理请求。第二条生成童话时切换会话、添加 `下一问.csv`，保留两行草稿、反向选区 2 至 7 和深色主题。WebView 检查 Markdown 标题、表格、强调和代码，禁用原始 HTML 和远程图片。成功轮次还实际查找了一个匹配项。
- [实窗测试](tests/windows.cjs) 用测试入口驱动真实 WebView DOM 和文件事件。[Windows 探针](../desktop/tests/probe.py) 检查可见窗口、前台 PID、HWND 和位置。旧进程保持编辑能力，候选等待时没有可见窗口，窗口切换前后原生矩形一致。输入法事件由程序合成，尚未逐一验证系统输入法、多屏和长时间使用。
- 两轮故障测试先最大化窗口，等 v4 接手，修改草稿并等写入确认。观察期内强制终止 v4。v1 使用原 HWND 恢复，草稿保留“回退也要保留这句”。模型继续原请求，离线重开使用 v1，已尝试的序号 4 保持隔离。
- 各轮关闭程序、移除发布目录，再以离线配置重新打开。2 条会话、4 条消息、2 个附件、两份草稿与偏好均逐行一致。比较原始文件字节和消息归属，检查 SQLite 完整性、外键和旧进程退出后的正文增长。
- [离线复核](tests/replay.py) 检查事件时序、候选 PID、撤回与退出顺序、路由、每个界面前缀、SSE 全文、附件字节与重启摘要。分别改坏临时副本中的 PID、撤回时间、请求次数、候选存活重叠、前台记录、恢复 PID、SSE、数据库内容和界面序号，九份副本均被拒绝。静态材料保留观测结果，原生焦点、真实连接和进程寿命需要重新运行实窗测试才能独立观察。
- 非图形回归包含 8 项发布和窗口权限测试、6 项会话与流式测试、14 项桌面进程测试。Windows 和 WSL2 Ubuntu 24.04 均通过。Windows 另跑了 6 项打包目录切换测试，覆盖临时占用、已有本地改动、同名备份、切换失败和还原失败。
- 两个原生 EXE 的参数测试在临时目录使用随包 Node 和一个参数记录脚本。仅演示入口接收 `--spaced`，日常入口忽略演示选项。两者都清除会改变运行时或窗口来源的三个环境变量。
- 原生入口也在独立的 Windows 测试桌面跑过完整演示。没有持续输入时，一次 2.6 秒间隔演示依次确认 v2、v3、v4，在第 218 段看到 v4 已确认。一次 440 ms 连发只确认 v4，确认时看到第 102 段。两次都生成到第 355 段后自然结束。日常入口另外检查了创建数据库、窗口退出和会话目录回收。
- 另一次测试在演示开始时将真实窗口最小化，保持到生成结束。三次发布都被观测到，第 157 段时 v4 已在后台试运行，v1 进程 60864 仍处于最小化状态。第 355 段自然结束，期间没有新版本被确认，也没有弹出窗口。这个场景单独验收，不计入前面四轮交接。

## 如何复测

在项目根目录执行。前两行只需 Python 标准库。检查已有材料后可重新生成网页。打包方法见[开发指南](README.md)。

```powershell
python -X utf8 -B chat/tests/replay.py
python -X utf8 -B chat/tests/report.py
node --test chat/tests/channel.test.cjs chat/tests/service.test.cjs
python -X utf8 -B chat/tests/test_package.py -v
$pkg = (Resolve-Path .\dist\QuietShift-Chat-win-x64).Path
python -X utf8 -B chat/tests/launchers.py $pkg --args-only
```

以下操作需要 Windows 前台桌面空闲。四轮数据写入新的临时目录，不会覆盖归档的实测记录。最后三行运行实际 EXE，使用独立的测试目录，不启用图形测试接口。`--minimized` 专门检查最小化等待，另外两次要求 v4 在回答结束前完成接手。可在后两行末尾加 `--isolated` 让启动器使用单独的 Windows 测试桌面，避免在用户桌面显示窗口。系统仍可能因前台输入活动而拒绝给测试窗口焦点，导致它一直等到超时。应在系统空闲时运行。此选项只检查入口、可见进程与数据，不作为交互桌面前台焦点的证明。

```powershell
$env:QS_CHAT_APP = "$pkg\chat"
$env:QS_CHAT_AI = "$pkg\chat\ai"
$env:QS_CHAT_HOSTS = "$pkg\chat\build"
$env:QS_CHAT_REPORT = Join-Path $env:TEMP ("qs-chat-" + [guid]::NewGuid())
& "$pkg\runtime\node.exe" chat/tests/windows.cjs
& "$pkg\runtime\node.exe" chat/tests/windows.cjs --crash
& "$pkg\runtime\node.exe" chat/tests/windows.cjs --spaced
& "$pkg\runtime\node.exe" chat/tests/windows.cjs --spaced --crash
python -X utf8 -B chat/tests/replay.py $env:QS_CHAT_REPORT
python -X utf8 -B chat/tests/launchers.py $pkg --isolated --minimized
python -X utf8 -B chat/tests/launchers.py $pkg
python -X utf8 -B chat/tests/launchers.py $pkg --spaced
```
