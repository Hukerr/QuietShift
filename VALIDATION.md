# QuietShift 0.2.0 本地验收记录

这是组件 SDK 的历史验收记录。当前应用更新入口见 [QuietShift Auto](README.md)，源码仓库不包含旧版安装包和个人交接文档。

本次迭代在原项目中完成，保留 `quietshift/1` 和 0.1.0 的四个原始文件。目标是让开发者在频繁发布期间保持已有任务连续，能够从组件故障中恢复，并可从安装包独立验证这些行为。当前交付范围为可嵌入的组件 SDK。交付物未上传外部平台。

## 需求与证据

| 验收项 | 实测结果 | 复查入口 |
| --- | --- | --- |
| 继承既有项目与接口 | 旧目录已空，原始 0.1.0 四项 SHA-256 与迁移前一致。原版与新版用两个语言交叉发布五个序号，成功接续已提交和暂存缓存 | [兼容测试及原版源码摘要](tests/compat.py) |
| 长任务不中断 | 真实 HTTP SSE 客户端确认 v2 先完成，v1 最后仍收到全部有序帧。损坏的 v3 未生效。v4 启用后取消一个 v2 请求，最终按 2、1、4 各清理一次 | [宿主](examples/stream-host.mjs) · [场景断言](examples/stream-scenario.mjs) |
| 连续更新可控 | 两端分别执行 40 次试运行，每次持有 32 项旧任务，每四次回滚一次。合计 2560 项任务保持原值与原序号。每端 41 个实例各释放一次，清理回调抛错也能完成关闭 | [Node.js](tests/node.test.cjs) · [Python](tests/test_python.py) |
| 资源上限 | 可选上限为 2 时，旧流与当前组件占满空间。旧流及其清理结束前不再取包。验证跳过中间发布，从 v1 直接切到 v5 | [Node.js 实现](node/index.cjs) · [Python 实现](python/quietshift/__init__.py) |
| 明确确认和崩溃恢复 | 在 v2 准备期间让 Node.js 进程退出，在 v3 启用未确认时让 Python 进程退出。另一端分别恢复 v1 并跳过问题序号。随后 Node.js 确认 v4，断开源后 Python 从缓存读取 v4。双方运行期间成功拒绝另一进程占用同一目录 | [进程测试](tests/test_recovery.py) · [子进程](tests/recovery-worker.cjs) |
| 信任与输入边界 | 两份 CLI 签发内容逐字节一致。验证空载荷、二进制、最大安全整数和正好 16 MiB 的包。超限一字节、不规范序号、错误组件、篡改和覆盖输入均被拒绝。双端换钥用例覆盖新旧信任交叠及撤销旧钥 | [协议测试](tests/test_protocol.py) · [协议](PROTOCOL.md) |
| 下载与缓存 | 两端先拒绝未受信任的 TLS 证书，显式信任临时测试证书后通过安装互测。每端拒绝 12 类异常响应，允许合法分块响应。跨语言重启缓存测试的 HTTP 序列为 200、304、200、304、200、200、200、304、200 | [安装互测](tests/installed.py) · [条件请求](tests/revalidate.py) |
| 可直接接入 | 在临时项目运行两份指南中的签名、检查、流和确认代码。首轮输出 `activated` 和 `240`，重启输出 `unchanged` 和 `240`。TypeScript 5.9.3 严格检查已安装声明。双端 WASM 演示中 v2 订单 240 先完成，v1 订单 300 后完成 | [指南测试](tests/guides.py) · [类型测试](tests/consumer.ts) · [WASM](examples/demo.py) |
| 构建与分发 | 源码 ZIP 有 40 个文件，体验 ZIP 有 43 个。npm 含 7 个文件，wheel 的 8 个 RECORD 条目已独立核对。体验包不含本地交接与验收记录、私钥或用户目录路径 | [构建](tools/build.py) · [核验](tools/verify.py) · 构建时生成 `dist/SHA256SUMS-0.2.0.txt` |

### 大包内存测试

测试保留三份各含 15 MiB 载荷的原始签名包，衡量三个包验签和头部解析后额外保留的内存。Windows 主环境下，Node.js `process.memoryUsage().arrayBuffers` 增量由 47185920 字节降至 0，Python `tracemalloc` 跟踪的额外保留量由 47188075 字节降至 2056 字节。回归用例给这两项分别设置了 1 MiB 的宽松上限。

此测量不涵盖原始输入、运行时基础占用、原生密码库、下载缓冲区、实际加载的组件或整个进程的峰值。真正送到 `prepare` 时才提供独立载荷。实例数上限也不能代替宿主的 CPU 和内存隔离。

## 实跑环境

| 系统 | Node.js | Python / cryptography | 覆盖 |
| --- | --- | --- | --- |
| Windows 主环境 | 24.22.3 | 3.14.2 / 46.0.4 | 23 项 Node.js、25 项 Python、安装互测、声明、WASM、SSE、兼容测试和源码重建 |
| Windows 隔离环境 | 20.0.0 | 3.10.19 / 42.0.8 | 从最终体验 ZIP 解压，运行 23 + 25 项测试、安装互测及两个 Node.js 示例 |
| Windows 补充 | 24.22.3 | 3.12.10 / 46.0.4 | Python 测试 25 项及其调用的 Node.js 子进程 |
| WSL2 Ubuntu 24.04 | 22.22.0 | 3.12.3 / 46.0.4 | 先安装 Windows 构建的两个包，运行互测。再运行 23 + 25 项测试、WASM、SSE、旧版迁移以及 Linux 本地构建和安装互测 |

Windows 使用 npm 11.19.1，Linux 使用 npm 10.9.4。主构建环境和 Linux 验证环境使用 setuptools 81.0.0，Python WASM 额外使用 wasmtime 51.0.0。运行时依赖见两份接入指南。辅助工具及最低版本运行环境位于独立临时目录。

## 复现

在项目根目录运行下面的命令。第一条适用于已有 Node.js、npm、Python、pip、setuptools 和 cryptography 的本地环境。第二条还需要 npm 已缓存 TypeScript 5.9.3、Python 可导入 wasmtime 和保留的 0.1.0 原始源码 ZIP。两者均会重新构建当前版。

```sh
python -B tools/check.py
python -B tools/check.py --compat --types --wasm
```

仅检查当前交付内容时运行 `python -B tools/verify.py`。解压体验包后可运行 `python -B tools/verify.py --packages` 和 `python -B tests/installed.py`。需要单独体验长回复时运行 `node examples/stream.mjs`。

从最终源码 ZIP 解压至空目录，在同一 Windows 环境重建得到的四个文件与本次交付逐字节一致。在 Linux 中重建时源文件内容和 npm 包一致。两个系统的 ZIP 压缩器、wheel 文件权限和元数据换行不同，导致部分归档摘要不同，应使用各自构建产生的清单。

另在临时副本中分别修改 Node.js 模块、Python 模块、根文档、摘要、体验 ZIP 条目和文档链接。校验工具分别报出对应错误，恢复副本后重新通过。原始交付物未参与破坏性验证。

## 适用边界

- 流式场景使用本机 HTTP 和可重复的词流，未接入外部模型。HTTPS 故障测试只使用本机临时证书和服务器。
- 默认即时切换。试运行保护及实例上限均需宿主明确开启。已确认版本出现业务故障，需要用更高序号发布修正。SDK 不撤销已提交的业务操作。
- 进程退出测试覆盖组件准备和确认前的异常退出。未模拟物理断电、损坏的文件系统、跨主机文件锁、真实桌面安装器或生产网络负载。未在 macOS 上执行。
- 验收对应 `dist/SHA256SUMS-0.2.0.txt` 中的文件。当前 `quietshift-0.2.0.zip` 的 SHA-256 为 `b187a6a06cf28eab6ec2bea0e3278ee35301a1d76e997c381c6d9b80e34dc6d6`。
