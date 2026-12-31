# 升级失败后怎么查

QuietShift Auto 从 RC3 开始在本机记录失败。RC4 新增的 SDK 后台检查失败只写入本地，可用 `node start.cjs logs` 查看。应用更新失败时，桌面环境会先弹窗，让你决定是否把**这一次的摘要**发到 [Hukerr/QuietShift 的公开 Issues](https://github.com/Hukerr/QuietShift/issues)。应用的发版仓库、下载地址和签名文件都不能改变这个目的地。

![试运行失败，原版本已经恢复。确认弹窗列出将公开的版本、阶段、错误和结果](../auto/evidence/diagnostics.png)

开发者核对配置、实际安装文件、应用和 SDK 两个定时器，或者排查旧管理员组件时，请先用[只读 Doctor](doctor.md)。它不需要故障日志，也不会代用户提交反馈。

## 先试一次，不用真的弄坏软件

在 QuietShift 仓库里双击 [报错弹窗演示.cmd](../auto/quietshift-auto/报错弹窗演示.cmd)，也可以在仓库根目录执行以下命令。需要 Node.js 24.5+。

```sh
node auto/quietshift-auto preview
```

演示使用虚构的试运行故障。所有选项只演示操作，不写失败日志、不开网页、不提交。真实故障时，点击 Windows 弹窗里的「本地日志已保存」能打开这一份记录。

## 真实报错时怎么选

| 选择 | 发生什么 |
| --- | --- |
| **仅保留本地**、按 Esc、关闭窗口 | 不创建 Issue，也不把报告留待以后自动发送。初始焦点在取消按钮上 |
| **发送本次报告** | 由本机的 GitHub CLI 在 `Hukerr/QuietShift` 创建一条公开 Issue，成功后显示链接。只授权本次 |
| **在网页填写** 或 **前往 GitHub 提交** | 用默认浏览器打开预填表单。摘要会进入 GitHub 请求地址和浏览器历史。你可以修改，最终发布要再点网页上的提交按钮 |

想直接发送，先安装 [GitHub CLI](https://cli.github.com/) 并用 `gh auth login --hostname github.com` 登录。可用 `gh auth status --hostname github.com` 核对当前账号。使用本机默认配置中已登录的账号，需要有创建 Issue 的权限。未找到 `gh` 时提供网页方式。不要把开发者令牌打进客户端，也不要让用户把令牌粘到诊断框里。

发送失败或结果不确定时，保留本地记录，不会自动重试、补发或另开网页。先查看仓库，避免重复发帖。**网络恢复后更新检查可以自动重试，发报告仍需你自己决定。**

## 当时没发，稍后再看

在接入应用的项目根目录执行第一组命令。拿到安装目录的测试者在含 `start.cjs` 的目录里用第二组。

```sh
node quietshift-auto logs
node quietshift-auto report
```

```sh
node start.cjs logs
node start.cjs report
```

- `logs` 显示诊断目录 `folder`、从新到旧的编号 `ids` 和最近一条记录 `record`。`report` 重新打开确认窗口。两者都可以在末尾加一个日志编号，例如 `node start.cjs report 1766534400000-0123456789ab`。编号不带 `.json`。
- Windows 默认目录为 `%LOCALAPPDATA%\QuietShift\Auto\app-<应用ID>-<摘要>\diagnostics`，其他系统通常为 `~/.local/share/QuietShift/Auto/.../diagnostics`。配置损坏或尚未初始化时，日志按目录归入 `setup-<摘要>`。配置修复后也可在同一 Auto 目录下找到它。
- 同一启动器内相同问题一分钟内合并记录。保留最近 60 份。已有日志中同阶段、版本、原因和结果的错误，24 小时内只自动提示一次。弹窗已打开时其他错误仍可记到磁盘。手动 `report` 不受提示间隔限制。要清理时只删除 `diagnostics` 下的日志文件，保留缓存、密钥和应用数据。
- Windows 用系统 PowerShell 和 WPF。macOS 用系统对话框，Linux 图形桌面需要 `zenity` 和 `xdg-open`。没有可用桌面、处于 CI 测试或设置了 `QUIETSHIFT_NO_PROMPT=1` 时不自动弹窗。禁用交互时 `report` 可在终端预览摘要。若桌面组件启动失败，可以随时用 `logs` 看记录。写盘失败不改变原有的升级决定。

## 看哪几个字段

| 字段或代码 | 意义和下一步 |
| --- | --- |
| `where`、`from`、`to`、`outcome` | 失败发生在哪一步、之前在用哪版、尝试哪版、有没有恢复。签名无效时不会信任候选版本号 |
| `SIGNATURE`、`IDENTITY` | 比对客户端公钥、签名密钥、应用 ID 和清单来源。保留校验，不要放宽验签 |
| `HTTP_MANIFEST`、`HTTP_BLOCK`、`NETWORK`、`TLS` | 从 `http`、`system` 和 `transfer` 区分入口、资源、DNS、代理和证书问题。首次发布前可能返回 404 |
| `INTEGRITY` | 检查资源上传顺序、大小和代理缓存。`transfer` 记录中断时已下载、复用及验证的字节数 |
| `HOST_LOST`、`HOST_SLOW`、`REJECTED`、`HEALTH` | 检查 `history` 中的交接顺序和 `method`、`exit`（如可用）。试运行之后出现 `restored` 表示原窗口已恢复。结合宿主自身日志查具体崩溃原因 |
| `MISSING`、`ACCESS`、`DISK`、`LOCK` | 检查运行时、目录权限、剩余空间、重复启动或资源占用 |

**本机记录**包括时间、失败阶段、可识别的错误码、排查建议、版本与框架、最近操作、传输计数和有限的 SDK 文件名与行号。**公开摘要**只含预览中的标题、Auto 版本、框架、系统和架构、Node 和应用版本、失败阶段、标准错误标识、可用的 HTTP 状态或退出码、回退结果。不会提交完整日志文件。生成摘要时会重新核对字段，不原样拼接磁盘文本。

诊断器不保存原始异常文本、完整调用栈、任意标准错误输出、连接地址、环境变量、凭据、截图、远控会话、剪贴板或用户草稿。只知道进程断连时，记录的是断连事实。它无法替代业务崩溃分析器。原应用及自定义 `onError` 自行记录的内容不受此过滤器管理。若故障涉及安全漏洞或隐私，请选择仅保留本地，参考[安全说明](../SECURITY.md)。

## 接入到已有程序

- 已集成 Auto 的项目，更新整个 `quietshift-auto/` 后，保留已有配置和密钥，重新 `bundle` 并通过受信任的安装渠道更新启动器。普通应用 Release 更新的是应用内容，不能替换旧启动器。不要重新执行 `init` 或另生成签名密钥。
- 标准 `start.cjs` 默认启用。使用 `openAuto(root, options)` 自定义启动时，可设 `prompt: false` 只记日志，通过 `onDiagnostic({file, record})` 接收本地诊断。`file` 为空表示本次未成功写盘。指定 `home` 时目录改为 `<home>/diagnostics`，查看相应目录即可。
- 本机执行 `init`、`bundle`、`release` 出错也会记录。GitHub Actions 的签发任务继续使用作业日志。该功能不接管独立 Rust 启动器、其他版本的 SDK、Studio 或应用内所有业务异常。
