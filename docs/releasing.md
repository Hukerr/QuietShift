# 日常发版、回退和排错

完成[首次接入](getting-started.md)后，发布者只需在**自己的 GitHub 仓库**正常发布高于当前版本的正式 Release。无需登录 QuietShift，也无需再把文件上传到 Studio。

## GitHub 的触发条件

| 动作 | 默认工作流 |
| --- | --- |
| 从已经接入的提交发布 `v1.2.3` 正式版 | 签名并写入 `quietshift-updates` |
| 只推标签、保存草稿、发布预发布版、编辑说明或替换附件 | 不签发更新 |
| 同一个标签重新执行，内容完全相同 | 返回 `unchanged` |
| 同一个标签构建出不同内容 | 拒绝，使用新版本号 |
| 旧发布晚于新发布完成 | 保留较新的更新 |

标签使用三段整数，可带 `v`，例如 `v1.0.1`。去掉前导零、预发布和构建后缀。版本会按数值排序，详细范围见 [CLI 说明](../auto/quietshift-auto/README.md)。

默认工作流要存在于应用默认分支，发布标签也要包含接入文件。GitHub Actions 从这次发布的提交出发，依据 `quietshift.project.json` 找到实际产物。构建工具、Rust、前端依赖或编译命令需由应用提供。更新程序不会读取你上传的任意安装包附件。

**已经用 CI 创建 Release？** GitHub 默认 `GITHUB_TOKEN` 创建的事件通常不会触发另一个工作流。可在现有发布任务中直接执行下文的 `release` 签发命令并部署到 HTTPS，或按 [GitHub 事件规则](https://docs.github.com/actions/using-workflows/triggering-a-workflow)使用有适当权限的 GitHub App。`node quietshift-auto github` 只处理真实的正式 Release 事件，会核对仓库、标签和检出的提交。

从 Auto 1.2.0 起，可以在项目根运行一次 `node quietshift-auto tools compatible`，提交生成的策略。原命令在构建时自行选择签名工具。先编译原生程序的工作流还需一次性接入 [`tools prepare`](build-updates.md)。签发任务继续使用项目原密钥，按原标签与分支发布。重跑同一标签时固定输入和构建工具版本，避免同一标签对应不同内容。

## 原生多组件发布

在应用根准备 `quietshift.components.json`，保留旧配置、身份和签名密钥。选择一种交付方式。

- **单个 EXE 可直接兼容旧端**。从 1.1.0 起支持[便携模式](../auto/native/portable.md)。保持原来的 `entry` 和只含入口的 `files`。增加 `"portable": { "legacy": true, "sameImage": ["worker", "service"] }`，把示例 ID 换成实际同映像的组件 ID。没有其他角色时可省略 `sameImage`。每个发布标签同时签发原协议 `latest.qsu` 与新协议 `components.qsu`。
- **旧程序与完整安装包分开**。保留 [legacyBridge](../auto/native/components.md) 和迁移安装包。指定的桥接版本发布独立的旧协议宿主，后续版本仅推进新清单。这种方案允许两份清单的内容和版本不同。
- 其他原生集合继续发布 `components.qsu`。普通单宿主仍用 `latest.qsu`。同一更新源不随意切换策略，不移除仍在使用的旧资源。

### 校验便携发布

1. 用同一份验收后的 EXE 构建。发布器核对应用身份、标签、主程序名称、长度、文件摘要和有序块列表。旧端仅见主程序，受保护目录有单独授权签名。应用不得将普通程序签名当作机器安装指令。
2. 运行原 GitHub 工作流或现有受控签发脚本。发布器在同一 Git 树中写入两份清单和按 SHA-256 去重的块，然后一次普通快进推送。并行构建遇到远端前移会重新取头判断。推送被拒时不会只更新其中一个指针。旧标签晚到返回 `older`，同版同内容重复发布为 `unchanged`。版本回退、同版改写或签名不符时不能覆盖已有内容。
3. 以返回的 `commit` 为准，从**同一棵树**重新取回两份指针和相应块，执行 `node quietshift-auto doctor --manifest ../feed/components.qsu --latest ../feed/latest.qsu`。再用 [Go 预检](../auto/native/examples/verify.go) 或项目已有程序验证真实 EXE、平台签名、内嵌依赖与全部块。发布站断线时先查远端，按原标签和原字节重试。
4. CDN 仍可能暂时混用两代响应。新便携事务拒绝跨版组合，保留原程序并在下一轮重试。不应只因为其中一份签名有效就切换。若原来使用内容不同的独立桥接方案，请勿直接改成便携双发。

## 使用自己的 HTTPS 服务器前的注意事项

便携发布在持久的私有准备目录运行 `release`，禁止直接在对外目录操作。工具在 `.quietshift-pair` 持久化双方签名，普通写入失败时恢复原指针。若进程被强制终止，旧指针可能短暂缺失。保留准备目录与历史块，下次用相同输入执行 `release`，工具会复核签名及块并恢复。确认检查通过后，对外原子切换版本目录或源站映射。只提供两个清单和 `blocks/`。无法原子切换的服务应改用 Git 发布，不能逐文件同步到线上。

## 客户端何时生效

1. 标准 `start.cjs` 启动后检查，运行中默认间隔 15 分钟并加少量随机延迟。RC5 起可[随时调整或关闭](checks.md)。更新入口位于 `quietshift.auto.json` 的 `url`。公开仓库默认使用 `https://raw.githubusercontent.com/owner/repo/quietshift-updates/latest.qsu`。
2. 客户端校验 Ed25519 签名、应用 ID 和版本，下载缺少的资源块并校验摘要。网络错误会重试，可用版本保留在本机。
3. 当窗口可交接、应用空闲、输入结束时再切换。切换期间可能出现很短的只读或焦点变化。通过健康检查后才持久确认。Raw 缓存与网络会影响到达时间，发布成功不等于所有设备已收到。

## 回退

试运行期间新版异常时，启动器尝试恢复旧窗口及最近收到的状态。失败版本会被隔离。若 `v1.0.2` 已经确认后才发现业务错误，请把修复或 `v1.0.1` 的业务代码作为 **`v1.0.3`** 发布，保留当前密钥、应用 ID 和更新地址。不要下调版本、强推更新分支或要求客户清空本地缓存。业务数据的回退和补偿另行处理。

## 使用自己的 HTTPS 服务器

私有源码仓库、多目标平台或自建流水线可按平台分别设置一个可直连的 HTTPS 地址。首次接入时用 URL 替代 GitHub 仓库参数，以下为 Python 便笺示例。不要对已初始化的项目重复初始化。

```sh
node quietshift-auto init https://updates.example.org/notes/win-x64/latest.qsu --kind python --entry main.py --file edition.py
node quietshift-auto bundle v1.0.0 ../notes-install
```

后续在受信任的构建环境执行。使用本机初始私钥，或在签发步骤中通过密钥存储注入 `QUIETSHIFT_SIGNING_KEY`。

```sh
node quietshift-auto release v1.0.1 ../notes-feed
```

- 单宿主模式使用串行、持久化的发布目录，先上传 `blocks/`，确认可用后再原子替换 `latest.qsu`。旧客户端可能仍在下载历史资源。只对外提供这两项，保留仍在使用的旧块。
- 地址必须为直接 HTTPS，证书链可信，响应按原字节传输，避免重定向和自动压缩。为清单设置可重新验证的缓存，内容寻址的资源块可长期缓存。支持 Range 时允许断点续传。
- 默认读取端不附带 GitHub 令牌、Cookie 或自定义授权头。私有分发应通过用户可达的受控网络或自行适配传输层。签名保证来源与完整性，更新内容不会被加密。

## 发布完成却没更新

先在安装目录运行 `node start.cjs logs`，查看阶段和回退结果。需要反馈时，`node start.cjs report` 会先显示预览，关闭不会发送。详见[错误日志与公开反馈](diagnostics.md)。优先在一台测试机上复现。

| 现象 | 检查方法 |
| --- | --- |
| 没有 Actions 运行记录 | 确认发布的是正式 Release，默认分支已包含工作流，发布来源符合事件规则 |
| Actions 报找不到入口或路径非法 | 检查 CI 签发前是否生成清单中的文件，文件名大小写、链接和目标平台是否正确 |
| 密钥不匹配 | 检查仓库 Secret 名称、PEM 换行、公钥和首版应用 ID。不要把私钥打印到日志 |
| Git 写入失败 | 核对 `contents: write`、组织策略和分支保护。`quietshift-updates` 只允许清单及资源块 |
| 终端返回 404 或一直是旧版 | 检查分支中 `latest.qsu`、配置的 `url`、Raw 缓存、代理以及当前版本号。第一次正式发布前可能出现 404 |
| 没有自动检查 | RC5 起在安装目录运行 `node start.cjs checks status`，检查用户是否选了 `off`。确认联网、服务恢复后，可在支持的窗口手动检查 |
| 仍使用原来的程序 | 检查软件图标是否真的经 `start.cjs` 启动。让窗口恢复普通大小、位于前台，退出输入法组合状态和模态框 |
| 新版闪过又退回 | 检查 `restore`、健康探针、数据兼容、独占锁和运行时依赖。修复后递增版本号重发 |

[回到接入指南](getting-started.md) · [发布脚本](../auto/quietshift-auto/github.cjs) · [客户端入口](../auto/quietshift-auto/start.cjs)
