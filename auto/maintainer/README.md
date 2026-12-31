# 发布 QuietShift 自己的 SDK

仅供 **Hukerr/QuietShift 维护者**。接入方按[接入指南](../../docs/sdk-updates.md)配置，不生成 QuietShift 官方签名密钥，也不向自己的仓库上传任何 QuietShift 私钥。

## 通道与信任

- `quietshift-sdk` 分支只放 `auto-v1.qsu`。格式为 [quietshift/1](../../PROTOCOL.md) 的 Ed25519 签名，组件固定为 `org.quietshift.auto.v1`。负载使用 `quietshift/auto-runtime/1`，接口版本固定为 1，整包不超过 4 MiB。首次启用以签名的 RC4 作为验签基线，版本相等时不会执行网络副本。
- 安装时固定 [trust.json](../quietshift-auto/bootstrap/trust.json)。发布端按 [清单](runtime-files.json)读取文件，排除引导器、信任配置、开发工具和私钥。发布包由 [pack.cjs](pack.cjs) 和 [工作流](../../.github/workflows/sdk-channel.yml) 分别对照源码验证。切勿改用仓库可编辑的远程公钥。
- 当前签名工作站在 Windows 当前用户的 `~/.quietshift/sdk-signing/auto-v1.dpapi` 存储由 DPAPI 保护的 Ed25519 私钥。`key.cjs create` 只供**全新信任域首次建立**，不能恢复丢失的旧密钥。使用原账户、原签名环境，保留受控的系统与用户恢复备份。单独拷贝 DPAPI 文件不能保证可恢复。不要上传私钥或备份到 Git、Actions、聊天或应用端。遗失私钥需通过原渠道迁移客户端信任。
- 启用方信任该密钥签署的代码。保护签名工作站、受信任维护者权限和正式标签，审核包括依赖与工作流在内的每次更改。不要在签名工作站运行未经审核的 PR。

## 每个兼容正式版

1. 使用比当前通道更高的正式版本。更新 `auto/quietshift-auto/package.json`，对齐发布验证工具、变更记录和文件清单。保留兼容的 API 1、首次安装信任、应用签名和缓存协议。新版运行时要能在已发出的旧引导器上运行。破坏性变更走新接口和新首包。
2. 在 Windows 和 Linux 跑下面的单元测试，完成[实机验证](../VALIDATION.md)。确认发布提交已经推送并通过 CI，签名工作树干净，最好从已审核提交新建干净克隆。示例中 `v1.1.0` 换成实际标签，输出路径必须不存在。

```sh
node --test auto/tests/auto.test.cjs auto/tests/diagnostics.test.cjs auto/tests/sdk.test.cjs auto/tests/clock.test.cjs auto/tests/sdk-clock.test.cjs auto/tests/doctor.test.cjs auto/tests/components.test.cjs
node auto/maintainer/pack.cjs sign ../auto-v1.qsu v1.1.0
node auto/maintainer/pack.cjs check ../auto-v1.qsu v1.1.0
python -B -X utf8 auto/tests/sdk_audit.py --signed ../auto-v1.qsu
```

3. 在 GitHub 从同一提交建立正式发布草稿，标签必须带 `v`。在发布前上传**唯一一份** `auto-v1.qsu`，核对 SHA-256。再按需附开发者工具、源码包和说明。确认无误后发布正式 Release。先点发布再补附件不会触发正确流程。
4. 查看 **Actions → Publish signed SDK channel**。工作流只接受本仓库发布的正式版，核对事件、提交、版本、文件大小、签名和清单内每个文件的原始字节。签名在本地完成，CI 只负责验证和快进推送。若用默认 `GITHUB_TOKEN` 发布 Release，GitHub 通常不会触发下一个工作流，应从网页或授权的维护者账号发布。
5. [下载公网通道](https://raw.githubusercontent.com/Hukerr/QuietShift/quietshift-sdk/auto-v1.qsu)，对照该标签用 `pack.cjs check` 核验，再从已开启兼容策略的旧安装包检查。注意 GitHub Raw 缓存延迟。原标签和旧包保持只读，坏版本必须用更高版本修复。默认客户端忽略预发布版。

## 初始化与故障处理

RC4 仅在签名通道从未创建时可由签名工作站运行 `node auto/maintainer/deliver.cjs seed ../auto-v1.qsu` 初始化。只允许官方 HTTPS 远端，写入新分支不会修改 main。后续都使用正式发布工作流。工作流拒绝倒退和同版不同内容，遇到并发时不能强推。失败后检查原标签、附件与日志，必要时发布修正版。

客户端把已验证的包、当前版、上一版和试运行标记放在各自的用户缓存中。引导器在新代码运行前写入标记，随后用单独进程做限时探测。异常退出后下一次启动会隔离未通过的版本。恢复只针对可检查的加载、启动及接管故障。若确认有更深层的缺陷，冻结签发并先检查受影响的应用和数据。
