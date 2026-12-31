# 首次接入 · 从首包到第一次更新

下面用一款 Python/Tk 便笺走完 GitHub 发版。**把示例中的 `my-notes` 换成你的项目目录。** 如果你已经有 Electron 或 Tauri 2 应用，先看[框架接入](frameworks.md)，然后跳到第二步。

如果项目已有 `quietshift.auto.json`，先读 [AI 维护手册](../auto/quietshift-auto/AGENTS.md) 并运行只读 `doctor`。保留现有配置和密钥，跳过初始化。

准备 Git、Node.js 24.5+ 和一个你有管理权限的公开 GitHub 仓库。初次建议只接一个应用、一个目标平台，先用测试仓库验证。没有公开仓库可以用[自己的 HTTPS 服务器](releasing.md#使用自己的-https-服务器)。

## 1. 准备一个能交接的应用

先在 GitHub 创建你自己的测试仓库并克隆到本地。假设目录如下。

```text
工作目录/
  QuietShift/       从 Hukerr/QuietShift 克隆
  my-notes/         你自己的应用仓库，已有 GitHub origin
```

在 `my-notes` 中执行。仅空白示例项目需要复制这两个 Python 文件，已有项目请保留自己的入口。

**Windows PowerShell**

```powershell
Copy-Item ..\QuietShift\examples\quickstart\main.py, ..\QuietShift\examples\quickstart\edition.py .
```

**macOS / Linux / Git Bash**

```sh
cp ../QuietShift/examples/quickstart/main.py ../QuietShift/examples/quickstart/edition.py .
```

[main.py](../examples/quickstart/main.py) 用 `quietshift_tk.run(Note)` 注册窗口，在 `capture` 中保存文本和光标，在 `restore` 中还原并检查。启动器负责载入适配器。请用第三步生成的启动器试跑这个入口。

## 2. 复制 Auto 并初始化

从 `my-notes` 运行。只需复制一个文件夹，内含所需 SDK。若目标已有同名目录，请先检查版本及本地修改，避免覆盖。

```powershell
# Windows PowerShell
Copy-Item -Recurse ..\QuietShift\auto\quietshift-auto .\quietshift-auto
```

```sh
# macOS / Linux / Git Bash
cp -R ../QuietShift/auto/quietshift-auto ./quietshift-auto
```

按项目选一条。工具从已有的 `origin` 读取公开仓库名。若识别失败，在 `init` 后加上实际的 `owner/repo`，例如 `node quietshift-auto init octo/my-notes --kind python --entry main.py --file edition.py`。

```sh
# 示例便笺，--file 可重复指定
node quietshift-auto init --kind python --entry main.py --file edition.py --interval 15m --checks-ui

# 已按约定配置 package.json 的 Electron 单窗口项目
node quietshift-auto init

# 已编译且接入适配器的 Windows Tauri 2 程序
node quietshift-auto init --kind tauri --entry app.exe
```

便笺的 `--checks-ui` 启用窗口中的间隔下拉框和「立即检查」。`--interval 15m` 是默认值，可设为 `1m` 等时长。其他应用可以按需接入[自选间隔](checks.md)。

想让应用不发版时也能接收 QuietShift 的兼容更新，可在初始化命令末尾加 `--sdk compatible`，或在打包前运行 `node quietshift-auto sdk compatible`。SDK 自更新默认关闭。启用后，标准启动器在启动时检查 SDK，随后默认每小时查一次。仅开发者可用 `--sdk-interval 30m` 等参数调整，不需要接入界面。请先确认[SDK 签名、更新范围和故障恢复](sdk-updates.md)。

使用 1.2.0 开发工具时，还可以单独加 `--tools compatible`。之后使用原构建命令即可自动取用签名工具。原生项目请接入[编译前步骤](build-updates.md)。1.1.0 正式版没有此参数。

检查终端返回的 `id`、`target` 和 `url` 是否正确。Python 和 Tauri 按初始化机器的平台和架构确定目标。工具会创建以下内容。

| 位置 | 你要做什么 |
| --- | --- |
| `quietshift.project.json` | 核对入口和 `files`。明确列出要公开分发的业务资源，新增文件时同步改清单 |
| `quietshift.auto.json` | 核对应用 ID、仓库、更新地址和公钥。安装后的客户端会信任这套配置 |
| `quietshift.tools.json` | 指定 `--tools` 时生成。随项目提交，只供构建机使用 |
| `.github/workflows/quietshift.yml` | 查看构建机和签发步骤。编译项目必须在签发前生成清单里的文件 |
| `quietshift-hooks.source.js` | Electron 生成此文件。按业务定制草稿、忙碌状态和健康检查 |
| 输出中的 `keyFile` | **私钥在仓库外，勿提交、勿打进安装包。** 加密备份并限制读取权限 |

在 GitHub 打开**你的应用仓库**，依次进入 **Settings → Secrets and variables → Actions → New repository secret**。名称填 `QUIETSHIFT_SIGNING_KEY`，值填 `keyFile` 里的整段多行 PEM，包含首尾两行。请勿发到聊天、Issue 或日志。若你已通过 `gh` 登录并在应用目录中，可用下面的 PowerShell 命令替代网页操作。

```powershell
$keyFile = Read-Host "输入 init 返回的私钥文件实际路径"
Get-Content -Raw -LiteralPath $keyFile | gh secret set QUIETSHIFT_SIGNING_KEY
```

该命令把密钥提交到当前项目对应的 GitHub 仓库，先核对 `gh repo view` 的目标。只允许受信任的发布者创建正式标签和改动工作流。[签名安全与密钥管理](../SECURITY.md)

## 3. 打包首版并修改软件启动入口

在应用根目录执行，输出目录必须尚不存在。此命令不会发布任何版本，也不会上传私钥。

```sh
node quietshift-auto bundle v1.0.0 ../my-notes-install
```

把**整个生成目录**随应用分发。为了让使用者继续点击原来的图标，请把快捷方式或启动器改为运行受信任的 Node.js 和该目录的 `start.cjs`。不能只把更新配置放在原 EXE 旁边。

用 Python 示例试跑首包，Node 和 Python 可以先用开发机已安装的版本。Windows PowerShell 示例会取真实解释器路径。

```powershell
$python = python -I -c "import sys, tkinter; print(sys._base_executable)"
node ..\my-notes-install\start.cjs "$python"
```

```sh
# macOS / Linux
node ../my-notes-install/start.cjs "$(python3 -I -c 'import sys, tkinter; print(sys._base_executable)')"
```

| 类型 | 正式安装时的运行时要求 |
| --- | --- |
| Python/Tk | Node.js 24.5+，带 Tk 和业务依赖的 Python。Windows 可在安装目录放 `python/python.exe`，也能把绝对路径作为 `start.cjs` 的第一个参数 |
| Electron | Node.js 24.5+，匹配应用的 Electron。Windows 默认找 `electron/electron.exe`，或传 Electron 可执行程序绝对路径 |
| Tauri 2 | Node.js 24.5+ 和目标系统 WebView。直接执行 `node ../my-notes-install/start.cjs`，已签名首包包含应用本体 |

正式安装时建议随包携带所需运行时，并保留其许可声明。首包、Node、启动器和系统依赖应由你的可信安装渠道负责更新。应用数据放在独立的用户数据目录，窗口的临时运行目录会被清理。

**第一次发布前，更新地址可能返回 404**。这时选择「仅保留本地」，用 `node quietshift-auto logs` [查看诊断记录](diagnostics.md)，确认首版仍能启动。等首个正式 Release 发布成功再验收联网更新。

## 4. 发布 v1.0.0，再用 v1.0.1 验收

在应用仓库提交 SDK、清单、工作流和业务文件。以下命令以已建好 `main` 分支的示例便笺为例。已有项目按原流程合并，Electron 还要提交交接脚本。

```sh
git add quietshift-auto quietshift.auto.json quietshift.project.json .github/workflows/quietshift.yml main.py edition.py
git diff --cached --stat
git commit -m "Enable signed desktop updates"
git push origin main
```

1. 在应用仓库的 **Releases → Draft a new release**，从包含这次提交的分支创建标签 `v1.0.0`，发布正式 Release。看 **Actions → QuietShift** 是否成功。首次安装包由你原有的渠道交付，工作流只负责后续更新源。
2. 通过 `start.cjs` 打开首版。在便笺写几句话，保持它运行。把 `edition.py` 换成[第二版](../examples/quickstart/v2/edition.py)，提交并推送，照常发布 **`v1.0.1`**。
3. 核对 `quietshift-updates` 分支已有 `latest.qsu` 和 `blocks/`。客户端启动后检查，运行中默认间隔 15 分钟，另有少量随机延迟。也可点「立即检查」。等便笺处于前台且暂停输入，核对标题、草稿和光标。

从这里开始，每次只需要按原有流程发布更高的正式版本。第一次接入前已经安装的老版本，需要通过原渠道升级一次。只推送标签、改 Release 附件或发预发布版都不会触发默认工作流。

[没有收到更新时排查](releasing.md) · [返回首页](../README.md)
