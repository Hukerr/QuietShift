# QuietShift 0.2.0

QuietShift 是一个可嵌入 Node.js 和 Python 应用的组件更新 SDK。开发者定义一次任务的起止，SDK 在后台获取签名包、准备新组件，并让后续任务使用新版。已经开始的对话、订单或文件处理可以继续用原来的实例，结束后再释放资源。用户无需点击更新，也无需依次安装中间版本。

适合能独立加载的规则、模板、算法和插件。宿主主程序、运行时、安装器以及数据库迁移仍由应用和平台负责。项目处于本地测试阶段，尚未公开发布，未指定开源许可。

## 一分钟看效果

拿到 `dist/quietshift-0.2.0.zip` 后解压，进入 `QuietShift` 目录。使用 Node.js 20+ 即可运行，两个示例均在临时目录完成，离线可用。

```sh
node examples/stream.mjs
node examples/demo.mjs
```

第一个示例启动本机 HTTP 服务器，用可重复的本地词流模拟模型输出。客户端通过真实的 SSE 连接逐帧读取回复。脚本自动发布、破坏和替换组件，并逐帧断言结果，无需模型账号。

| 发生的事 | 用户看到的效果 | 脚本核对的结果 |
| --- | --- | --- |
| 第一条回复输出首帧后发布 v2 | 第二条回复先完成 | 第二条全程使用 v2，第一条仍用 v1 |
| 第三条回复占用 v2，下载到损坏的 v3 | 新请求继续用 v2 | 验签失败，没有切换 |
| 发布 v4，第三条回复断开 | 后续请求使用 v4 | 服务端终止被取消的生成器，释放 v2 |
| 第一条回复完成，宿主关闭 | 收到 v1 的所有内容 | 帧完整且有序，v2、v1、v4 各释放一次 |

[HTTP 宿主](examples/stream-host.mjs) 展示了怎样处理断流和写入背压。[验收场景](examples/stream-scenario.mjs) 包含发布与客户端代码。接入实际模型时，把 `tokens(signal)` 换成支持取消的模型流。

第二个示例用 [WebAssembly 计价插件](examples/price.wat) 更新单价。新订单先完成，三件共 240，稍后完成的老订单仍为 300。要让 Python 和 Node.js 读取同一份签名插件，可在 Python 3.10+ 虚拟环境中运行以下命令。`wasmtime` 仅供此示例使用。

```sh
python -m pip install "cryptography>=42" wasmtime
python examples/demo.py --both
```

## 嵌入自己的应用

把安装包从 `dist/` 复制到自己的项目中，再选择相应命令。两个 SDK 共享 [签名协议](PROTOCOL.md)，同一份更新文件可以被不同语言的宿主读取。

| 环境 | 项目内安装 | 从生成密钥到运行的完整示例 |
| --- | --- | --- |
| Node.js 20+，支持 TypeScript | `npm install ./quietshift-0.2.0.tgz` | [Node.js 指南](node/README.md) |
| Python 3.10+，依赖 cryptography 42+ | `python -m pip install ./quietshift-0.2.0-py3-none-any.whl` | [Python 指南](python/README.md) |

1. 选一个能独立升级的组件，为它定义唯一 ID、数据格式、内置值和私有缓存目录。把可信公钥随客户端发布。
2. 在发布环境里用私钥签名，运行 `verify` 验包，把完整的 `.qsu` 原子替换到固定 HTTPS 地址。静态文件托管即可，也支持可信文件路径。每次发布递增整数序号。
3. 宿主启动时创建一个共享的更新实例。在 `prepare` 中检查兼容性并预热组件。没有可用缓存时使用内置值。默认启动后异步检查一次，成功后每小时检查一次。
4. 把整个操作放在一次任务中。下面两段使用相同的计价规则。

```js
const total = await rules.run((rule, version) => rule.unitPrice * count);
```

```python
with rules.use() as (rule, version):
    total = rule["unitPrice"] * count
```

对于会延迟消费的返回值，请直接使用 Node.js 的 `stream` 或 Python 的 `stream`、`astream`。关闭宿主前，先停止接收新任务并结束仍在消费的流，再等待更新实例关闭。

## 选择切换方式

| 需求 | 配置 | 行为 |
| --- | --- | --- |
| 允许新旧实例并存 | `live`，默认 | 准备成功后切换，新请求使用新版 |
| 启动时才能初始化组件 | `next-start` | 后台验签暂存，下次创建更新实例时尝试启用 |
| 希望业务探针确认新版 | 在任一模式加 `requireConfirmation: true` 或 `require_confirmation=True` | 保留原实例。宿主确认后持久生效，回滚后新任务恢复原版，未确认就退出会在重启时恢复 |
| 大型插件需要限制内存占用 | `maxInstances: 2` 或 `max_instances=2` | 允许两个实例同时存在。满额时暂停实时更新，旧任务结束且清理完成后再检查最新包 |
| 只由宿主触发检查 | `intervalMs: 0` 或 `interval=0` | 关闭启动检查和定时检查，仍可显式调用 `check()` |

试运行由宿主代码决定，终端用户无需参与。新版在试运行期间已经处理新请求。宿主用 `status()` 读取试运行序号，用 `confirm(version)` 或 `rollback(version)` 决策。旧的健康报告不能确认另一个版本。未决期间暂停获取新发布，**没有内置的自动确认计时器**。确认后的业务故障要用更高序号重新发布修正内容。SDK 不重放已发生的操作。

长任务可能跨越多次发布。默认允许保留所需的所有旧实例。设置实例上限后，`status().pauseReason` 或 `status().pause_reason` 会标明暂停原因。`capacity` 表示没有空位，`trial` 表示等待试运行决策。若后台检查已到期，暂停解除后会自动补查一次。手动模式仍需调用 `check()`。

## 上线前检查

- 每个更新实例独占本机私有缓存目录。多进程应用可指定主进程管理更新。任务数据兼容、资源隔离和沙箱由宿主负责。
- 服务端应直接返回完整文件，关闭压缩和跳转，整包上限 16 MiB。ETag 随文件变化时，重启也可以复用已验签缓存，减少重复下载。
- 默认只解析 UTF-8 JSON。签名能验证来源及内容完整性。业务约束仍需在 `prepare` 中校验。自定义代码必须来自可信发布链，加载耗时的组件应放到工作线程或子进程。
- 私钥留在发布侧。可随宿主分发 1 至 4 把公钥逐步换钥。请阅读[协议与恢复边界](PROTOCOL.md)和[从 0.1.0 升级](CHANGELOG.md)，特别是试运行、缓存丢失和密钥撤销的限制。

## 从源码验证

具备 Node.js、npm、Python、pip、setuptools 70.1+ 和 cryptography 42+ 后，在项目根目录运行以下命令。默认流程不需要联网，安装测试仅在临时目录中进行。

```sh
python -B tools/check.py
```

[一键检查](tools/check.py) 依次运行双端测试、WASM 与 SSE 演示、构建、逐文件校验和安装互测。`--types` 另测已安装包的类型声明，需要 npm 本地缓存中已有 TypeScript 5.9.3。`--wasm` 另跑 Python 和 Node.js 双端 WASM 示例，需要安装 wasmtime。`--compat` 需要本地保留原始 0.1.0 源码 ZIP，新体验包不捆绑历史版本。

| 单独执行 | 用途 |
| --- | --- |
| `node --test tests/node.test.cjs` | 生命周期、流、异常、并发与确认回滚 |
| `python -B -m unittest discover -s tests -v` | Python 同步与异步任务、跨语言命令行、真实进程退出恢复 |
| `python -B tools/build.py` | 重建当前版本，保留其他版本。仅在本地生成文件 |
| `python -B tools/verify.py` | 核对源文件、发行包、版本与摘要。仅有体验包时加 `--packages` |
| `python -B tests/installed.py` | 隔离安装两个包，用本机 TLS 交叉验签，测试异常响应、缓存、崩溃恢复和流式宿主 |

`dist/` 中的 `.tgz` 和 `.whl` 可直接安装，`-source.zip` 只含源码，`.zip` 含源码与两个安装包。`SHA256SUMS.txt` 对应最近构建，`SHA256SUMS-0.2.0.txt` 保留本版校验值。摘要用于比对文件，分发时还需可信渠道。
