# QuietShift Native 0.7.0 验收

[接入指南](README.md)　·　[交互回放](replay.html)　·　[第一轮原始记录](first-run.json)　·　[第二轮原始记录](evidence.json)

## 结果

Windows x64，Node 24.22.3、CPython 3.14.2、Tk 8.6.15、Rust 1.93.1、Tauri 2.13.0、系统 WebView2。启动器、原生子进程和后台任务都实际运行。独立 Win32 桌面使用 `CreateProcessW` 指定 `lpDesktop` 并读回桌面名，不切换用户桌面。窗口证据来自 `GetGUIThreadInfo`、活动窗口及焦点子控件、可见性、物理边框和进程号。测试通过应用回调修改控件和选区，未模拟整套实体键盘或真人输入法。

第一轮从解包的 Rust crate 编译应用，另用隔离解释器安装 wheel，运行控件恢复、异步任务回执、冻结与 EOF 退出。两轮都把原有核心和新 npm 包安装到空工程，运行三项 CLI 测试、严格 TypeScript 消费者和真正的 `quietshift-native start`，分别覆盖纯 Tk、纯 Tauri。第二轮还在两种框架最小化时轮询候选，确认没有提前进入交接，恢复后新版获得焦点并正常关闭。

| HTTPS 场景 | 第一轮切换耗时 | 第二轮切换耗时 | 第二轮窗口 PID 与结果 |
| --- | ---: | ---: | --- |
| v1 Tk → v2 Tauri | 280 ms | 54 ms | 61492 → 52680，确认 |
| v2 → v3 Tk | 193 ms | 100 ms | 52680 → 59820，确认 |
| v3 → v4 Tauri | 72 ms | 57 ms | 59820 → 34528，确认，复用 v2 的 7,583,744 字节 |
| v4 → v5 Tk | 84 ms | 87 ms | 70364 试用时退出，原进程 34528 恢复 |
| v4 → v6 Tk | 未显示 | 未显示 | 故意让新入口初始化失败，继续使用 v4 |
| v4 → v7 Tk | 71 ms | 89 ms | 34528 → 14460，确认 |
| v7 → v8 Tauri | 86 ms | 65 ms | 16064 试用时退出，原进程 14460 恢复 |
| 关闭窗口与任务客户端，停止更新服务 | 852 ms | 855 ms | 离线冷开已确认的 v7，进程 24044 |

耗时由 `switching` 到 `observing` 两个事件相减。预热、等待空闲、观察和下载另计。表末一行表示断开客户端后两次只读 SQLite 取样的间隔。各数值是本机单次测量，不能作为响应时间承诺。试用崩溃后，第二轮两次 `recovering` 到 `idle` 分别用了 101 和 181 ms。

- 两轮均以临时 TLS 证书和独立的 Ed25519 发布密钥，通过本机 HTTPS 提供七个签名发布序号。服务端记录重复验证返回 304。v4、v5、v7、v8 的程序资源无需重下，仍要获取签名清单。损坏签名、未授权框架和损坏块均被拒绝。
- 每轮 14 个窗口样本。前 3 次候选都先保持隐藏，旧版仍可写。检查中文、换行、表情、反向选区和原生焦点。两次在观察期修改草稿并终止新进程，原 HWND 恢复了已提交的内容。第二轮 14 个外框均为 `[1311, 651, 2551, 1565]`，验收容差为每条边 2 个物理像素。
- 第一次绘图进程 39500，在没有任务客户端时从 228 列推进到 238 列。第二次是 62868，从 218 列到 229 列。两种窗口都不能读取未授权任务或取消绘图。两个版本通道的失败测试结束后，测试程序主动保存 `checkpoint()`，关闭窗口、任务客户端和更新服务，再用 `initial` 离线打开。工作进程继续运行。启动器应用层的测试进程仍在，未模拟断电。
- 320 列 × 64 行的最终色号串 SHA-256 为 `8b5423451b2e1b25beeba6366609cd14a88c5fb01ec540ad7af2ca202fbc99aa`。窗口重建的画卷与独立 worker 的结果一致。回放根据第二轮实际像素和四遍绘图顺序重绘，第一轮使用相同结果及自身进度。两轮均用真实记录的草稿与时间戳，按样本播放。浏览器复核了全部 28 个样本以及最终 20,480 个像素。
- 独立脚本校验包摘要、Ed25519、目标系统、入口、资源描述、回滚原件、传输计数、观察期、不同 PID、原窗口句柄和任务序号。每轮分别拒绝 21 项和 24 项单点篡改。签名提供包完整性，记录本身用于回归，生产环境仍要从可信渠道取得安装包和公钥。

## 离线体验包

`quietshift-weave-0.7.0-win-x64.zip` 共 1,012 个文件。启动器自测核对 v1 至 v4、同一画师、草稿和最终画卷。普通启动走无参数的 `织笺.exe`，逐个核对系统窗口、当前签名包、任务进度和关闭后临时目录。测试进程的 PATH 仅含 Windows System32。随包的解释器只供体验程序使用。

一次无参数启动在 v2 停留超过测试时限，已看到 v3 试用文件，未记录到当时的完整焦点状态。后续在验收脚本中追加逐窗口诊断，保留原来的焦点检查和时限。同一 ZIP 重新解压，连续三轮自测和无参数运行均通过，暂时未定位首次超时的确切原因。真实用户在窗口非活动时会等到窗口重新获得焦点。若重现，请保留窗口状态与进程跟踪，勿用强制切换规避。

## 从开发套件复核

在空目录解压开发套件，使用带 `cryptography` 的 Python 3.11+。前四条命令不启动窗口。最后两条在 Windows 上安装实际包并重跑，运行前应准备 WebView2、MSVC、Rust、Tk、npm 与 Cargo 离线缓存。测试用 `typescript@5.9.3` 与 `@types/node@24.19.2`。没有缓存时先在联网的构建环境按依赖和锁文件准备。每次使用独立测试输出文件。

```powershell
python -B -X utf8 platforms/tests/audit.py --negative --first --report platforms/first-run.json
python -B -X utf8 platforms/tests/audit.py --negative
python -B -X utf8 platforms/tests/report.py --check
node --version
python -B -X utf8 platforms/tests/installed.py --report run.json
python -B -X utf8 platforms/tests/audit.py --negative --report run.json
```

如果已有编译好的织笺，可用 `python -B -X utf8 platforms/tests/validate.py --exe PATH --report run.json`，另可传 `--python` 指向需要验证的 Python。此路径只进行 npm 工程与真实窗口验收。两轮自带记录的应用均来自同一 Windows 构建。重新编译的 PE 哈希可以不同。

## 从源码包重建

SDK 源码包独立附带已冻结的 `quietshift-0.6.0.tgz`。源码项目在 `platforms/`，复用的窗口和发布模块在 `desktop/`、`integration/`。构建要求 npm、pip、setuptools 70.1+、Rust 与本地 Cargo 缓存，验收需要 `cryptography`。本机使用 setuptools 81.0.0。包未指定对外发行许可，Cargo 会提示元数据不足，当前仅供本地验证。

```powershell
python -B -X utf8 platforms/build.py pack
python -B -X utf8 platforms/build.py check
python -B -X utf8 platforms/build.py archive
python -B -X utf8 platforms/build.py verify
```

`archive` 和 `verify` 将交付记录与当前包绑定。若修改 SDK，应重新采集对应记录后再发版。`platforms/tests/report.py` 可从两份通过审核的记录生成回放。相同源文件使用不同系统、行尾或包管理器构建时，压缩包字节可能变化。

单独重建体验包需要带 Tk 的 Windows x64 CPython 3.14.2 和折页 0.6.0 体验包中的 Node.js 24.22.3、Node 许可和 Rust 许可文件。在源码树根目录构建，`--node-root` 指向已解压的折页目录。需要已有离线 Cargo 缓存。每次体验包构建使用新临时密钥，不保证 ZIP 摘要相同。

```powershell
cargo build --locked --offline --release --manifest-path platforms/example/tauri/Cargo.toml --target-dir weave-target
python -B -X utf8 platforms/demo.py build --exe weave-target/release/quietshift-weave.exe --node-root dist/QuietShift-Leaf-0.6.0-win-x64
python -B -X utf8 platforms/demo.py test
```

## 回归范围

本次在 Windows 重跑组件 23 项 Node、25 项 Python、桌面 14 项、聊天 14 项 Node 和 6 项 Python，以及接入层 13 项通道与镜像、13 项传输测试。另跑旧发布迁移、安装包类型检查、核心 HTTPS 和证据复验。旧聊天和 0.6.0 的大型实验以既有记录复验。本次新增的多框架图形实测在 Windows x64 上运行。WSL2 Ubuntu 24.04 用 Node 22.22.0 验证三项安装后 CLI 测试和 Python 签名复验。Linux 图形窗口与 macOS 尚未验证。
