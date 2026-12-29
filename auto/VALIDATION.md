# QuietShift Auto 验证记录

## RC4 · 应用和 SDK 各自更新

[查看双通道实测记录](evidence/sdk.json)。实测使用测试密钥签发模拟后续版本，版本号仅用于测试。两个源通过本机 HTTPS 提供，窗口运行在独立的 Windows 桌面。SDK 测试包在执行应用检查时写入版本，记录中的 `witness` 来自实际执行的模块。

| 测试 | 观察结果 |
| --- | --- |
| 应用保持 v1.0.0 | 篡改 SDK 签名被拒绝。1.0.1 接手，1.0.2 健康检查失败，1.0.3 接手。应用清单摘要保持不变，未请求业务资源。进程 66452、窗口 72159152、焦点和 20 字草稿未变 |
| 两条通道同时更新 | 应用 v2.0.0 试运行时，SDK 1.0.4 等待。应用确认后才切换 SDK，新进程 62868 恢复相同草稿 |
| SDK 能检查更新但完整启动失败 | SDK 1.0.5 热切换后，关闭两个源，下一次启动故意在窗口创建之后抛错。失败窗口及锁被释放，程序用 1.0.4 离线启动，保留应用 v2.0.0 |
| Electron、Python/Tk | 忙碌时先只变更 SDK，窗口进程保持不变。再发布应用 v1.1.0，解除忙碌后核对草稿、反向选区、焦点和位置。新进程分别为 37584、47692，再次启动采用新版 SDK |
| Rust、Go | 实际编译两个调用示例，各自在没有应用响应时更新 SDK。在临时安装目录验证模拟清单及 WinDeck v0.2.11 公开签名清单，拒绝篡改和错误 ID。未修改或替这两个上游项目发布软件 |

Windows Node 24.22.3 与 WSL2 Ubuntu 24.04 Node 24.5.0 各通过 31 项 Auto 测试。覆盖默认关闭、兼容范围、精确锁定、应用与 SDK 密钥隔离、签名与序列、试运行被强制终止、回退与缓存损坏、并发关闭、原生调用、临时 Git 远端发布及重复发布。模拟发布使用本地裸仓库。真实正式版 Release 触发仍需在正式签发时验收。

```sh
node --test auto/tests/auto.test.cjs auto/tests/diagnostics.test.cjs auto/tests/sdk.test.cjs
python -B -X utf8 auto/tests/pipeline.py ../hosts ../dual.json --dual
python -B -X utf8 auto/tests/native.py
python -B -X utf8 auto/tests/sdk_audit.py
```

第二条依赖 Windows 图形桌面、下文的 `hosts` 和隔离测试组件。第三条依赖 Go、Rust 和本地依赖缓存。第四条独立回读记录并拒绝 14 种篡改，可加 `--signed 文件路径` 校验对应版本的官方签名包、版本序号、文件白名单和文件内容。RC4 签名基线包含 49 个运行时文件，共 312,797 字节，SHA-256 为 `8735effb2499c9a70ba2f6eda8767bc7795e3834ef3a43fd776261e8073ba1e1`。参见[SDK 更新指南](../docs/sdk-updates.md)和[维护者步骤](maintainer/README.md)。

## RC3 · 本地诊断与按次反馈

`node --test auto/tests/auto.test.cjs auto/tests/diagnostics.test.cjs` 覆盖三种框架打包、本机发布、损坏的首包、缺失的解释器、初始化或签发错误、手动检查、日志保留和重复抑制。隐私测试把敏感测试串放进路径、异常、附加字段和回调，用固定的公开字段重建 GitHub 正文，核对预览与提交内容一致。提交失败、收据异常和取消都不产生第二次请求。

Windows 可运行 `python -B -X utf8 auto/tests/prompt.py`。测试在独立 Win32 桌面打开真实 WPF 弹窗，使用伪造的应用内容触发启动校验失败。Esc 取消，重新启动不重复提示。关闭和直接回车的外发次数均为 0，确认发送只触发一次模拟 POST，网页方式只触发一次模拟打开操作。外部动作均由测试函数代替，未在真实仓库发帖。未实测 macOS 或 Linux 桌面弹窗。可用 `node auto/quietshift-auto preview` 在本机安全试用。

复测了下文的 HTTPS 故障和试运行崩溃。验签失败时记录 `SIGNATURE`，不采信候选版本。客户端在网络恢复后能完成更新，离线重启保留新版。试运行时终止 2.0，日志记录 `HOST_LOST`、`health` 和 `restored`，原窗口的 27 个字仍在，诊断中未包含便笺文本。图示为[合成故障的 Windows 报告预览](evidence/diagnostics.png)。

## RC2 · 原始桌面交接记录

测的是同一款正在使用的应用，开发者发布后，用户是否能在原位置接着写。未使用外部 GitHub 账号或真实用户数据。下列耗时来自本机单次测试，无法推算公网发布时间。

## 三条实际路径

| 场景 | 操作和判定 | 实测 |
| --- | --- | --- |
| [持续输入](evidence/success.json) | 用户在发现新版、验签和预热时继续输入，确认新窗口隐藏。停笔后观察进程、窗口坐标、输入焦点和全文 | PID 51360 → 7912。交接前后 25 字、光标和位置一致，字数统计开始工作，继续写到 27 字。进入 switching 到 observing 为 20 ms |
| [试运行崩溃](evidence/rollback.json) | 切到 2.0 后再输入两个字，等状态到达监督进程，强制结束新版进程 | PID 21344 → 36220 → 21344。恢复原 HWND 和全部 27 字。提取状态 recovering 到 idle 为 102 ms。失败版没有再次启动 |
| [从发版到收到更新](evidence/pipeline.json) | 两个正式标签，两次独立浅克隆。输入模拟的 GitHub 事件，运行工作流相同的签发命令，正常推送到本地裸 Git 仓库。用本机 HTTPS 直接提供分支中读取的资源 | PID 34856 → 15200。先返回篡改过的签名，客户端拒绝，未请求任何资源，原版保持可写。恢复正确响应后自动获取，22 字全文和光标相同。停止服务后重新打开，PID 39796 仍为 2.0 |

最后一项实测中，客户端复用 273,918 字节，下载 16 个资源块合计 7,326,210 字节，共还原 7,600,128 字节的 Windows 程序。数字不含清单、响应头和 TLS。两版都是独立编译的 Tauri 程序。

便携演示启动 7 秒后提供内置的签名新版，每 350 ms 自动检查，约 1.1 秒无输入后才交接，试运行 1.4 秒。原始启动器无参数实测约 10 秒完成，位置不变并正常退出。自动化状态测试把发布时间缩为 2.1 秒，HTTPS 测试使用 300 ms 轮询。正式客户端启动即检查，之后默认每 15 分钟检查。上述测试都没调用手动检查接口。

这里只保留用户最后一次已上报的状态。试运行成功后旧进程会退出。崩溃回退不能撤销已提交的数据库事务。交接需要应用配合，可能有短暂的只读期。没有测试所有物理键盘和输入法。

## 测试范围

- Windows x64，Node 24.22.3、Python 3.14.2、Rust 1.93.1、Tauri 2.13.0、WebView2。使用隔离的 Win32 桌面，检查实际 HWND、GUI 线程焦点和物理边界。输入通过受测窗口的 WM_CHAR 发送。两张 PNG 是实际便笺窗口截图。预热后的切换是新进程接手。
- Electron 44.8.0 的折页和 Python/Tk 8.6.15 的织笺各接入 Auto，使用本地签名目录自动从 v1.0.0 切到 v1.1.0。两者在忙碌时保持旧版，解除后验证草稿、反向选区、焦点、边界和新进程。Electron 同时验证滚动和功能变化。
- Windows 与 WSL2 Ubuntu 24.04 各通过 8 项 Node 测试，覆盖三类程序签发、初始化、版本顺序、仓库识别、重复执行、竞争发布和保护无关分支。actionlint 1.7.7 检查了三种生成的工作流。两项 Actions 都固定到具体提交。仅本地模拟了正式 Release 事件，未验证 GitHub 托管执行环境、仓库写权限、Raw CDN 缓存和多地区网络。未测试 macOS GUI。
- 旧版 108 项回归、31 项 Studio、8 项 RC1 测试和原 RC1 发布包核验通过。Studio、旧应用和历史发布包仍可独立使用。

## 复现

在源码包的 QuietShift 目录执行。开发工具可脱离项目安装，无 npm 依赖。源代码检查和打包使用 Python 3.11+ 及 cryptography。

```sh
node --test auto/tests/auto.test.cjs auto/tests/diagnostics.test.cjs
python -B -X utf8 auto/deps.py
```

使用 RC4 发布工具时，解压同版 Windows 包到 `dist/QuietShift-Auto-win-x64`，或对下面的 inspect 和 verify 添加 `--app <解压后的应用目录>`。inspect 检查两个 Ed25519 签名、应用 ID、版本、资源散列、实际 x64 程序、运行时、启动器及测试记录。verify 还需要把三个 ZIP 和 SHA256SUMS 清单放在 dist 下，或使用 `--out` 指定位置。archive 可向空目录重建 RC4 发行包。若同名文件夹已存在，请保持原样，用 `--app` 指向新解压的副本。原 RC2 和 RC3 演示保留独立的 ZIP 摘要和安装文件核验。

```sh
python -B -X utf8 auto/release.py inspect
python -B -X utf8 auto/release.py verify
python -B -X utf8 integration/tests/isolate.py python -B -X utf8 auto/tests/exe.py dist/QuietShift-Auto-win-x64/自动更新演示.exe
```

要自行编译晴笺，使用有 Windows SDK、MSVC、Rust 和 Cargo 锁定依赖缓存的 Windows x64 环境。`hosts` 解出固定版本的 QuietShift Tauri 适配器，在临时目录编译，输出目录须为新路径。`bundle` 从已核验的 Windows 包获取 Node 和许可，生成一次性 Ed25519 密钥签发两个版本，随包只保留公钥。每次新签发的签名不同。发行核验针对本次交付的程序散列。

```sh
python -B -X utf8 auto/demo.py hosts --target ../cargo-output --hosts ../hosts
python -B -X utf8 auto/demo.py bundle --hosts ../hosts --runtime dist/QuietShift-Auto-win-x64 --out ../experience
python -B -X utf8 auto/tests/pipeline.py ../hosts ../transport.json
```

状态测试经 `integration/tests/isolate.py` 启动 `node auto/tests/notes.cjs <应用目录> <完整的python.exe路径> <报告路径> success`。可把 success 改成 crash 或 photo，截图还需要 pywin32 和 Pillow。跨框架测试经同一隔离脚本启动 `node auto/tests/other.cjs`，通过 `QS_ELECTRON` 和 `QS_PYTHON` 指向已安装的受信运行时。一次只运行一组 GUI 测试。

项目根目录的快捷方式仅供当前电脑使用。单独复制到根目录的启动器曾在隔离桌面返回 `0xc0000142`，具体原因未定位，已移除多余副本。现在用 Windows 快捷方式指向经过无参数验证的便携入口。移动项目后请直接打开便携包中的 EXE，或在根目录没有同名快捷方式时执行 `python auto/shortcut.py --create`。不要把 EXE 单独取出。程序未做 Windows Authenticode 签名。
