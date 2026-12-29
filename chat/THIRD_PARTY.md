# QuietShift Chat 随包组件

本地验证使用以下项目。二进制包内的 `licenses` 目录保留许可文本，OpenMP 许可与推理引擎放在一起。

| 组件 | 版本和来源 | 用途 |
| --- | --- | --- |
| Qwen2.5-0.5B-Instruct-GGUF | [Qwen 官方发布的 Q4_K_M](https://www.modelscope.cn/models/Qwen/Qwen2.5-0.5B-Instruct-GGUF/files)，Apache 2.0 | 原始 GGUF 权重，仅将文件名缩短为 `qwen.gguf` |
| llama.cpp | [b13710 Windows CPU x64](https://github.com/ggml-org/llama.cpp/releases/tag/b13710)，MIT | 仅打包推理服务和相关运行库，OpenMP 许可见 `chat/ai/llama/LICENSE-LLVM-OpenMP` |
| Node.js | [v24.22.3](https://nodejs.org/dist/v24.22.3/)，Node.js 与其依赖的许可见 `licenses/node-LICENSE.txt` | 应用管理进程、SQLite 和 SDK |
| markdown-it | [15.2.1](https://www.npmjs.com/package/markdown-it/v/15.2.1)，MIT | 浏览器发行文件内嵌在窗口，禁用模型 HTML 和外部资源 |
| Tauri | [2.13.0](https://crates.io/crates/tauri/2.13.0)，MIT 或 Apache 2.0 | 窗口框架，构建使用的 Rust 组件清单与附带许可见 `licenses/rust.txt` |
| Microsoft Edge WebView2 | [系统运行时](https://developer.microsoft.com/microsoft-edge/webview2/) | 系统提供，包中未包含安装器 |

源码包中的 `chat/dependencies.py` 固定主要下载地址与 SHA-256。`chat/host/Cargo.lock` 固定 Rust 依赖。`chat/ui/vendor/markdown-it.min.js` 来自 npm 包的 `dist/browser/markdown-it.umd.min.js`，原文件 SHA-256 为 `159c396ab8f3058ee9b7a831c42e9baecf325af16c099de6a632c642ced1e77c`。此版本用于本地验证，未通过商业发布审核或系统代码签名。
