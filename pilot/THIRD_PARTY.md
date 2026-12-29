# 试点使用的第三方组件

- [SavioCodes / bloco-notas-inteligente](https://github.com/SavioCodes/bloco-notas-inteligente/tree/3fadb256e1d479f94891de85a1e76b5940d05124) 0.2.0，MIT。保留版权和许可全文。本试点在上游副本中为构造器增加可选的 Tk 根窗口，补丁见 `upstream.patch`。拾页的窗口协调、简体中文界面、任务和分发由本项目添加。无上游背书。
- [Node.js 24.22.3](https://nodejs.org/)，附带组件许可在 `licenses/node.txt`。本项目复用 QuietShift SDK 0.6.0 和 Native 0.7.0。
- [CPython 3.14.2](https://www.python.org/) Windows x64、Tcl/Tk 8.6.15 和本地 SQLite 支持。见 `licenses/python.txt`、`licenses/tcl.txt`、`licenses/tk.txt`。SQLite 采用[公有领域声明](https://sqlite.org/copyright.html)。Python 自带的 OpenSSL 许可见 Python 发行许可。Rust 启动器链接的标准库声明见 `licenses/rust.html`。
- [Qwen2.5-0.5B-Instruct-GGUF](https://www.modelscope.cn/models/Qwen/Qwen2.5-0.5B-Instruct-GGUF) Q4_K_M，保留原权重，Apache 2.0，许可全文在 `licenses/Qwen.txt`。本地 CPU 推理由 [llama.cpp b13710](https://github.com/ggml-org/llama.cpp/releases/tag/b13710) 提供，MIT，见 `licenses/llama.txt`。

第三方许可适用于各自组件。本地包不代表 QuietShift SDK 已公开发布或已经选定开源许可。
