# 开发、验证与仓库结构

新应用从 [Auto 接入指南](docs/getting-started.md) 开始。这个仓库还保留早期组件 SDK、框架适配器、实验程序和各阶段的验证记录。子目录中的版本号对应各自的发布批次。

## 本机验证

在仓库根目录使用 Git 和 Node.js 24.5+ 执行。以下命令使用源码和临时目录，不依赖已有的 `dist/` 或 npm 安装。

```sh
node --test auto/tests/auto.test.cjs auto/tests/diagnostics.test.cjs auto/tests/sdk.test.cjs auto/tests/clock.test.cjs auto/tests/sdk-clock.test.cjs auto/tests/doctor.test.cjs auto/tests/components.test.cjs auto/tests/tools.test.cjs
node --test tests/node.test.cjs
node examples/stream.mjs
```

Auto 测试把发布事件交给真实签发逻辑，通过本地临时 Git 仓库验证版本顺序、并发发布、签名和资源块。测试不会向你的远程仓库写入。组件测试覆盖任务交接和失败恢复。CI 仅申请仓库读取权限。

带图形桌面和 Python 3.11+、Tk 的环境可以运行 `node examples/quickstart/run.cjs --self-test`。Windows 上还可将测试窗口放进单独的桌面。

```powershell
python -B -X utf8 integration/tests/isolate.py node examples/quickstart/run.cjs --self-test
```

组件 SDK 的 Python 测试需要 `cryptography>=42`。若要在独立的工作副本内构建 0.2.0 安装包，请准备 npm、pip 和 setuptools 70.1+，再执行 `python -B -X utf8 tools/check.py`。此命令会写入本地 `dist/`。

Windows 的 `python -B -X utf8 auto/tests/prompt.py` 在独立桌面测试真实选择窗口。它替换所有发帖和打开网页的动作，不会向 GitHub 发送报告。

原生组件测试使用本地测试密钥。`python -B -X utf8 auto/tests/components_audit.py` 离线核对签名、下载量与窗口回退。编译 Rust、Go 并验证实际旧版清单的可选步骤见[验证记录](auto/VALIDATION.md)。请在隔离系统验证真实安装授权，回归脚本不请求 UAC。

## 便携版原生验证

使用 Go 1.22+、Python 3.11+ 和 Node.js 24.5+。测试在临时目录构建和运行程序，使用独立测试密钥和本机 HTTPS。完整一致性检查还需准备 [Rust 依赖](auto/tests/conformance.py) 的离线缓存。

```sh
python -B -X utf8 auto/tests/conformance.py --go-only
python -B -X utf8 auto/tests/conformance.py
python -B -X utf8 auto/tests/portable-native.py
python -B -X utf8 auto/tests/native.py
```

Windows 可选设置 `QS_TEST_ACL=1` 追加只读系统检查，需要 Go 1.24+ 和本地已有的 `golang.org/x/sys@v0.36.0`。测试不会安装服务或请求 UAC。CI 运行第一和第三条基础检查，不使用生产签名密钥。第四条验证两种语言使用自动取得的签名适配代码编译并运行，需要本机 Go 和 Cargo 离线缓存。修改原生源码时同步更新 `auto/quietshift-auto/tools/files.json` 的文件名与 SHA-256。`python -B -X utf8 auto/tests/sdk_audit.py` 会独立核对运行时、工具和离线基线。

## 找到对应代码

| 路径 | 作用 |
| --- | --- |
| [auto/quietshift-auto](auto/quietshift-auto) | **当前默认入口**。完整的可复制 SDK、CLI、安装端和应用发版工作流模板 |
| [examples/quickstart](examples/quickstart) | 自包含的本机交接例子 |
| [auto/demo](auto/demo) 与 [studio/tauri](studio/tauri) | Tauri 便笺及 0.7.1 Rust 适配器 |
| [node](node)、[python](python) 与 [协议](PROTOCOL.md) | 独立的组件级更新器、签名格式和跨语言测试 |
| [desktop](desktop)、[integration](integration)、[platforms](platforms) | 桌面交接、Electron、传输、任务服务和 Native SDK 的开发与测试 |
| [studio](studio)、[rc](rc) | 私有管理端和统一入口的早期版本，适合研究灰度和健康回报 |
| [chat](chat)、[pilot](pilot)、[assist](assist) | AI 对话、已有程序接入、SQLite 与多窗口试验 |
| [tools/frozen](tools/frozen) | 早期归档使用的首页、忽略规则和独立校验程序。仅用于按原字节复原特定旧版 ZIP |

各阶段的 `VALIDATION.md` 记录当时的机器、输入和测试结果。源码仓库不包含历史 `dist/`、安装器、运行时或模型权重。旧脚本中涉及特定归档、上游运行时、离线编译缓存的命令需要另行准备这些输入。Auto 文件夹已包含它运行所需的 SDK，日常开发无需重建旧包。

公开仓库已修正 Windows 临时目录使用 8.3 短路径时的签发问题。用 `auto/release.py verify --app 原RC2目录` 可以验证保留的 RC2 便携包和三个原始 ZIP。核验会比对固定的 SHA-256 以及原版工具包中的每个安装文件。新接入请使用仓库里的 `auto/quietshift-auto/`。

## 提交修改

- 说明平台、复现步骤、变更行为和测试命令。涉及窗口接管请验证草稿、输入、焦点和失败路径。涉及更新分发请同时测试旧版本与坏签名。
- 修改 Auto 时直接运行上述测试。内置 SDK 是可独立分发的快照，修改其他历史目录不会自动更新这份副本。避免覆盖旧版证据。
- 不要提交密钥、访问令牌、个人配置、构建目录或真实数据。示例和测试只使用合成数据。[安全说明](SECURITY.md)

## 第三方来源

原创代码使用 [MIT](LICENSE)。下列项目保留各自的版权和许可。

- [Markdown-it 许可](integration/leaf/vendor/LICENSE) 和 [Chat 内的副本](chat/ui/vendor/markdown-it.LICENSE)。
- [简账上游源码](assist/THIRD_PARTY.md) 与[原许可](assist/upstream/LICENSE)。
- [拾页上游源码](pilot/THIRD_PARTY.md) 与[原许可](pilot/upstream/LICENSE)。
- [Chat 运行时来源](chat/THIRD_PARTY.md)、[Tcl 许可](platforms/example/Tcl-LICENSE.txt)。制作自己的发行包时须随附实际依赖要求的许可和声明。
