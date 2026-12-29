# QuietShift Native 0.7.0

安装 `quietshift@0.6.0` 和 `quietshift-native@0.7.0`。用 `npx --offline quietshift-native --help` 查看命令。适用于已接入 quietshift/desktop/1 的 Python/Tk 和 Tauri 2 单窗口应用。安装包固定启动策略和信任公钥。仅接收可信发布者签名的程序。子进程拥有当前用户权限。

`openProject({root, python, cacheDir, tasks})` 从工程读取发布配置。`python` 为本机可信解释器的绝对路径，只要允许 Python 宿主就需要。`openNative` 接受显式配置。`check()` 返回已排队版本或 null，显示与确认由 `onPhase` 和 `onRelease` 报告。`close()` 关闭窗口和更新通道，调用方另行关闭任务客户端。
