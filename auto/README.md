# QuietShift Auto

**开发者发正式版，客户端自己更新。** 这是 QuietShift 1.0.0-rc.4 的默认用法。

## 想看看效果

双击 Windows 便携目录里的 **自动更新演示.exe**。随便写几个字，停一下。大约十秒后，晴笺从 1.0 变为 2.0，原文和光标留在原处，右侧多出字数统计。

只会打开一个便笺窗口。新版已经随包带好，演示在本机定时发布，无需联网。每次启动都是新的体验，关窗后清空草稿。请勿用它记录重要内容。

| 写字时 | 继续写了几句，更新后 |
| --- | --- |
| ![晴笺 1.0](evidence/note1.png) | ![晴笺 2.0](evidence/note2.png) |

## 想接入自己的程序

把 `quietshift-auto` 整个文件夹复制到项目根目录。已适配的项目或符合要求的 Electron 应用可以运行一条初始化命令。

```sh
node quietshift-auto init
```

它会识别 GitHub 的 `origin`，生成文件清单、更新地址、签名密钥和 Actions 工作流。首次接入仍需适配窗口、保存签名密钥并把带更新能力的首版交给用户。详见[开发者指南](quietshift-auto/README.md)。

之后，开发者在 GitHub 点 **Publish release** 发布 `v1.0.1` 等正式版。工作流把签好的更新写到独立分支。客户端启动时自动检查，运行中默认每 15 分钟再查一次。检查时间和网络缓存都会影响实际到达时间。

无需注册 QuietShift 服务，无需上传到 Studio。需要分组灰度、健康投票等能力时仍可单独使用已有的 Studio 方案。

## 让 QuietShift 自己更新

现有标准 Auto 项目更新工具目录后，执行 `node quietshift-auto sdk compatible`，用原密钥重新打包并交付一次。以后应用与 SDK 各自验签、各自更新。默认关闭。[版本策略与迁移](../docs/sdk-updates.md) · [已有原生更新器](native/README.md)

## 遇到报错

失败会先写到本地。你可以关闭弹窗，或核对摘要后选择发送到 [Hukerr/QuietShift Issues](https://github.com/Hukerr/QuietShift/issues)。双击[报错弹窗演示](quietshift-auto/报错弹窗演示.cmd)可安全试用，不会发帖。详见[日志和反馈](../docs/diagnostics.md)。

## 范围与许可

支持配合交接协议的 Electron、Tauri 2 和 Python/Tk。普通 EXE 需要先适配。框架测试、GitHub 环境限制和构建命令见[验证记录](VALIDATION.md)。应用发布在本地通过真实 Git 推送、HTTPS 和运行中的客户端验证。SDK 的兼容升级与回退用独立测试密钥模拟后续版本。

QuietShift 原创代码采用 [MIT](../LICENSE)，可免费使用、修改、分发和商用。第三方资产遵循各自许可。托管平台的网络、存储和构建额度由平台提供方决定。
