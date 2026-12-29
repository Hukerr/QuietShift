# QuietShift

**开发者照常发布，用户接着用。**

给桌面应用接入一次 QuietShift。之后开发者在 GitHub 上发布正式版，客户端就会自动检查、下载和验签。用户正在输入时，旧版继续工作。等到短暂停顿，新版接手草稿和光标。新版在试运行期崩溃，原窗口恢复。

## 先看十秒钟

Windows 用户打开便携包中的 **自动更新演示.exe**，写几个字，停一下。晴笺会从 1.0 升到 2.0，右侧多出字数统计，刚写的文字还在。演示在本机模拟发布，退出后清空草稿。

![晴笺更新后的真实窗口](../auto/evidence/note2.png)

## 接入自己的应用

使用 [QuietShift Auto](../auto/README.md)。复制一次工具目录，运行 `node quietshift-auto init`，接入窗口状态、配置签名和首包。日常只需发布 GitHub Release。无需管理后台或 QuietShift 账号。

支持配合交接协议的 Electron、Tauri 2 和 Python/Tk。各框架的接入要求、GitHub 限制和自建 HTTPS 方式见[开发者指南](../auto/quietshift-auto/README.md)。

项目免费开源，QuietShift 原创代码采用 [MIT 许可](../LICENSE)。第三方程序、库、运行时和模型保留各自许可。
