# 便笺 · 本机自动更新

在 QuietShift 仓库根目录执行 `node examples/quickstart/run.cjs`。先写几句，等控制台打印 `v1.0.1` 后停止输入，窗口保持前台，不要最小化或最大化。新版会在标题中显示字数。继续编辑或直接关闭窗口。请勿保存重要内容。

**试一试自动检查设置**。在第 7 秒前从「自动检查更新」选择「关闭」，等控制台提示新版已发布。此时仍可在旧版写字。改选「1 分钟」，重新启用会先检查一次。也可以保持关闭，点「立即检查」。升级后，下拉框保留选择。

| 文件 | 负责什么 |
| --- | --- |
| [main.py](main.py) | 交接草稿和光标，控制窗口能否编辑，提供健康检查 |
| [edition.py](edition.py) | 首版只有标题 |
| [v2/edition.py](v2/edition.py) | 第二版在同一标题显示字数 |
| [run.cjs](run.cjs) | 临时创建应用、密钥、首包和更新目录，启动客户端，约 7 秒后替换业务文件并签发更新 |

演示脚本把发布端和客户端放在一台电脑上。临时工作区使用本地文件，默认间隔 1 秒，带少量随机延迟。关闭窗口后删除整个临时工作区和示例偏好。普通安装会保留偏好，详见[设置页和接口](../../docs/checks.md)。在真实应用中，密钥只留在发布侧，用户安装的启动器通过 HTTPS 获取更新。

## 常见问题

- 出现缺少 Tk 的提示，先运行 `python -m tkinter` 验证，关闭它的测试窗口。部分 Linux 发行版需单独安装 `python3-tk`。
- 多个 Python 并存时可显式选择。例如在 PowerShell 执行 `$env:QS_PYTHON = "C:\Python314\python.exe"` 后再运行示例。使用实际安装路径。
- 没有图形桌面时可先运行 `node --test auto/tests/auto.test.cjs` 验证本机签名与 Git 分发。
- 需要自动断言时执行 `node examples/quickstart/run.cjs --self-test`。测试会打开真实窗口，核对版本、进程变化、预填文本、光标、字数、暂停检查、修改间隔与手动检查后退出。Windows 上也可使用[隔离桌面](../../CONTRIBUTING.md#本机验证)。

想把这个例子变成自己的 GitHub 发布项目，按[首次接入](../../docs/getting-started.md)复制两个 Python 文件。`run.cjs` 是演示工具，正式安装入口为 `bundle` 生成的 `start.cjs`。
