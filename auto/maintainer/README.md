# 发布 QuietShift 自己的 SDK

仅供 **Hukerr/QuietShift 维护者**。接入方按[接入指南](../../docs/sdk-updates.md)配置，不生成 QuietShift 官方签名密钥，也不向自己的仓库上传任何 QuietShift 私钥。

## 通道与信任

- 1.2.0 起，`quietshift-sdk` 分支同一提交发布 [两份签名文件](CHANNELS.md)。客户端只读 `auto-v1.qsu`。构建器读取 `tools-v1.qsu`，身份分别为 `org.quietshift.auto.v1` 和 `org.quietshift.tools.v1`。两者都使用 [quietshift/1](../../PROTOCOL.md) 的 Ed25519 签名，分别限制为 API 1、160 项和 4 MiB。
- 使用原 [trust.json](../quietshift-auto/bootstrap/trust.json)。安装信任配置不进在线包。按[运行时列表](runtime-files.json)与[模板及适配清单](../quietshift-auto/tools/files.json)封装。维护原生源码时复核离线摘要。`pack.cjs` 校验本地字节，[工作流](../../.github/workflows/sdk-channel.yml) 校验发布提交、两份原始附件与共享文件一致性。不要改为读取远程公钥。
- 当前签名工作站在 Windows 当前用户的 `~/.quietshift/sdk-signing/auto-v1.dpapi` 存储由 DPAPI 保护的 Ed25519 私钥。`key.cjs create` 只供**全新信任域首次建立**，不能恢复丢失的旧密钥。使用原账户、原签名环境，保留受控的系统与用户恢复备份。单独拷贝 DPAPI 文件不能保证可恢复。不要上传私钥或备份到 Git、Actions、聊天或应用端。遗失私钥需通过原渠道迁移客户端信任。
- 启用方信任该密钥签署的代码。保护签名工作站、受信任维护者权限和正式标签，审核包括依赖与工作流在内的每次更改。不要在签名工作站运行未经审核的 PR。

## 每个兼容正式版

1. 使用比当前通道更高的正式版本。更新 `auto/quietshift-auto/package.json`，对齐发布验证工具、变更记录和文件清单。保留兼容的 API 1、首次安装信任、应用签名和缓存协议。新版运行时要能在已发出的旧引导器上运行。破坏性变更走新接口和新首包。
2. 在 Windows 和 Linux 跑下面的单元测试，完成[实机验证](../VALIDATION.md)。确认发布提交已经推送并通过 CI，签名工作树干净，最好从已审核提交新建干净克隆。示例中 `v1.2.0` 换成实际标签，输出路径必须不存在。

```sh
node --test auto/tests/auto.test.cjs auto/tests/diagnostics.test.cjs auto/tests/sdk.test.cjs auto/tests/clock.test.cjs auto/tests/sdk-clock.test.cjs auto/tests/doctor.test.cjs auto/tests/components.test.cjs auto/tests/tools.test.cjs
node auto/maintainer/pack.cjs sign ../auto-v1.qsu v1.2.0
node auto/maintainer/pack.cjs sign-tools ../tools-v1.qsu v1.2.0
node auto/maintainer/pack.cjs check ../auto-v1.qsu v1.2.0
node auto/maintainer/pack.cjs check-tools ../tools-v1.qsu v1.2.0
python -B -X utf8 auto/tests/sdk_audit.py --signed ../auto-v1.qsu --tools ../tools-v1.qsu
```

3. 在 GitHub 从同一提交建立正式发布草稿，标签必须带 `v`。在发布前上传`auto-v1.qsu` 和 `tools-v1.qsu` **各一份**，分别核对 SHA-256。再按需附开发者工具、源码包和说明。确认无误后发布正式 Release。先点发布再补附件不会触发正确流程。
4. 查看 **Actions → Publish signed SDK channel**。工作流只接受本仓库发布的正式版，核对事件、提交、版本、文件大小、签名和清单内每个文件的原始字节。签名在本地完成，CI 只负责验证和快进推送。若用默认 `GITHUB_TOKEN` 发布 Release，GitHub 通常不会触发下一个工作流，应从网页或授权的维护者账号发布。
5. 从同一次分支提交核对两份附件，并复查公网 [运行时](https://raw.githubusercontent.com/Hukerr/QuietShift/quietshift-sdk/auto-v1.qsu) 与 [构建工具](https://raw.githubusercontent.com/Hukerr/QuietShift/quietshift-sdk/tools-v1.qsu)。分别运行 `check`、`check-tools` 和独立的 Python 核验。再用旧版已授权安装与未改源码的构建项目验收。注意 GitHub Raw 缓存延迟，两个地址可能在不同时间刷新。

## 故障处理

正式通道已完成初始化。1.2.0 是从只发布运行时切到双文件的首版。发布逻辑支持读取更早的历史，不允许从两份回到一份。遇到缺件、签名错误、同版改写、降级、签发源码不符或并发冲突，工作流会拒绝推送。检查事件、原始附件、受信标签和日志。不要强推，不要单独替换其中一份。坏版本通过更高版本修复。

客户端把已验证的包、当前版、上一版和试运行标记放在各自的用户缓存中。引导器在新代码运行前写入标记，随后用单独进程做限时探测。异常退出后下一次启动会隔离未通过的版本。恢复只针对可检查的加载、启动及接管故障。若确认有更深层的缺陷，冻结签发并先检查受影响的应用和数据。
