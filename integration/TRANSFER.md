# QuietShift Electron 0.6.0 大文件传输

在已安装的应用中，500 MiB 资源库没有变化，只有一个 200 KiB 脚本换了内容。客户端验签清单后，在内置资源中找到了 1,368 个可用块，只向服务器取回 1 个新块。连同签名清单，HTTPS 响应体共 312,736 字节。[查看逐块实测](transfer-report.html)或[复核完整记录](VALIDATION.md)。

## 先选发布方式

| `image.transfer` | 选择方法 |
| --- | --- |
| `auto` | 新项目默认值。显式文件和状态钩子合计超过 8 MiB 时分块，其余内联。 |
| `blocks` | 固定分块。适合会持续发版的资源库，也便于小应用试用。 |
| `inline` | 固定用旧版单包格式。共用旧客户端的渠道先用此项。 |

- 分块需要 **发布端和接收端都安装同版本的 0.5 SDK**。通过原有安装流程升级启动器和 SDK。0.3、0.4 客户端只认识内联镜像。可用独立目录和地址分开部署，迁移期间保留各自的密钥、编号和缓存。参见[发布与迁移](RELEASE.md)。
- 直接调用 `packApp` 时默认 `inline`。分块模式需要传 `blockDir`，可指定只读 `seedDir` 复用已有块。命令行 `build` 管理这两个目录，旧工程缺少配置时也默认 `auto`。低层 `pack VERSION OUTPUT.qsapp` 服从已有配置，缺省时内联，若分块会在输出旁写 `OUTPUT.qsapp.blocks/`。
- 256 个条目包含自动注入的钩子。分块模式打包前的 HTML 至多 1 MiB，所有文件含注入后页面合计上限 2 GiB。内联包与分块清单各自的签名文件上限均为 16 MiB。内联有 Base64 和 JSON 开销。大图、字典和模型请作为单独列出的二进制文件提供，避免把它们塞进 HTML。

## 先在本地跑一轮

在新的[折页工程](README.md)安装 SDK 并完成 `init` 后，首次构建前运行下列 PowerShell 命令。命令会修改该测试副本的配置和样式。若曾在同一账户试用旧版折页，请给本次测试另取一个唯一的 `runtime.appId`。

```powershell
node -e "const f='./quietshift/config.json', c=require(f); c.image.transfer='blocks'; require('node:fs').writeFileSync(f,JSON.stringify(c,null,2))"
npx --offline quietshift build --base
node -e "require('node:fs').appendFileSync('paper.css', '\nfooter {background:#d9eee1}\n')"
npx --offline quietshift build
npx --offline quietshift sign
npx --offline quietshift publish
npx --offline quietshift history --verify
node quietshift/start.cjs
```

新模板在资源验证完成后输出 `Verified`。只改过样式时，`localBytes` 应是新样式文件大小，未变资源计入 `reusedBytes`。保持窗口在前台并停止输入，待 `activated` 后确认页脚变色。正式应用应接入自己的持久保存。试用结束前请先复制所需草稿。

## 安装、发布和服务器

1. **随安装交付首发资源。** 保留 `quietshift/base.qsapp` 和它旁边的 `base.qsapp.blocks/`，连同公钥、配置、启动器和运行时交给可信安装程序。不要把开发私钥或 `.release/` 随包分发。仅在这次首发内容使用了分块时会有配套块目录。
2. **发布端先写资源。** `build` 在 `.release/blocks/` 中保存新内容，`sign` 重新校验输入。`publish` 把指定版本的完整资源集放到更新源的 `blocks/`，再保留版本归档，最后原子替换 `latest.qsu`。输出 `transfer.resourceBytes` 为逻辑资源大小，`blocks` 为引用数，`writtenBytes` 为此次向目标目录写入的新块大小。首次部署也要照顾从未缓存过的客户端，因此更新源需要完整集合。
3. **按固定相对路径部署。** 例如 `https://updates.example.org/app/latest.qsu` 使用同级 `https://updates.example.org/app/blocks/<sha256>.qsb`。资源 URL 由 SDK 根据清单地址和 64 位小写十六进制摘要生成。清单地址的查询参数不会跟随到资源 URL。不要依赖仅在清单 URL 上携带的临时凭证。文件服务要独立允许两类读取。客户端也支持本地目录，此时从旁边的 `blocks/` 读取。
4. **按引用保留历史。** `history --verify` 在主更新目录和本地签发档案逐块验算。部署到远端或镜像时还需核验目标副本。切勿用删除旧块的同步方式直接覆盖在用的更新源。在途下载、归档回退和离线设备都可能需要它们。当前发布工具不会自动删除服务器端历史。已发布的对象按摘要命名，内容必须保持不变。

| 请求 | 建议服务器行为 |
| --- | --- |
| 首次获取 `latest.qsu` | HTTPS 200 原始二进制，使用强 ETag，不压缩、不重定向，每次检查重新验证。 |
| 带 `If-None-Match` 的清单 | 内容相同返回 304，否则 200 完整清单。没有 ETag 时探测会消耗额外清单流量。 |
| 完整块 | HTTPS 200，准确的 `Content-Length`，ETag 为加双引号的小写 SHA-256，建议 `Accept-Ranges: bytes`。 |
| 含 `Range: bytes=N-` 和 `If-Range` 的块 | 摘要匹配时返回 206。`Content-Range` 必须从 N 到最后一字节，含完整块长。无 Range 支持可返回完整 200。客户端对 416 额外尝试一次完整块。 |

举例，实测一个块长 317,267 字节，前 32,769 字节已写入磁盘。后缀请求为 `Range: bytes=32769-`。有效响应中 `Content-Range: bytes 32769-317266/317267`，响应体长 284,498 字节。服务端若忽略 Range 返回 200，客户端只重取这一个块。

## 客户端如何恢复

| 阶段 | 行为 |
| --- | --- |
| 清单 | `latest.qsu` 仍使用 QuietShift 的 Ed25519 签名信封，校验应用标识、序号和签名后才读取分块资源。`quietshift/electron/2` 保留入口、页面、路径以及每个文件的总大小、SHA-256 和有序的 `[长度, SHA-256]` 列表。包含版本标签的页面以内联形式写入。 |
| 预留 | `download.qsu` 在准备资源前保存已验签的意图，与 `queued.qsu` 和 `current.qsu` 分开。相同序号只能恢复相同签名内容，较低序号不能抢占。`release.etag` 绑定清单 URL 与已签名文件的 SHA-256。重启命中 304 仍会继续未完成的工作。 |
| 准备 | `.qs-blocks-v1/` 存整块和 `.qsb.part` 前缀。先校验本机缓存，再找内置资源，最后取缺少的块。未完成的前缀不可信，补齐后重新计算整块摘要。坏块不能执行。文件还会按顺序重算完整摘要。 |
| 追赶 | 逐块处理时每隔约 1 秒检查更新源，在准备完成时再检查一次。发现有效更高序号就撤回当前下载并复用共用块。每次检查最多处理 8 个候选，遇到连续发版超限转入重试。检查以块为边界，已开始的请求可能完成。 |
| 排队 | 资源就绪后才写入队列。启动新宿主时再次读取块并校验和组装，保留原宿主工作。已开始交接或观察时，后续更新要等待当前尝试。`activated` 表示通过观察。 |
| 恢复 | 已确认版可离线启动。重开时对已入队的未试用版本离线验签和校验块。只有下载意图时需再次联系更新源。默认后台失败从 250 毫秒退避，最多 30 秒且受轮询周期约束。关闭自动检查时由应用调用 `check()` 重试。 |

块边界由内容决定。每个文件独立切分，最小 128 KiB，最大 1 MiB，最后一块可以更小。重复内容按 SHA-256 复用。在文件内部插入一段数据后，后续块有机会重新对齐。实际下载量由变化触及的块、缓存和清单决定。重新压缩、加密或将所有内容打进同一份变化很大的构建产物，都可能降低复用率。

## 观察和排障

```js
const updater = new QuietShift({
  ...options,
  onProgress(p) {
    console.log(p.version, p.phase, p.verifiedBytes, p.totalBytes,
      p.reusedBytes, p.resumedBytes, p.downloadedBytes, p.localBytes);
  },
});
```

`onProgress` 和 `status().transfer` 显示本轮或最近一轮分块准备快照。最后的 `verified` 事件满足 `verifiedBytes = totalBytes = reusedBytes + resumedBytes + downloadedBytes + localBytes`。它们依次代表整块复用、断点前缀、本轮 HTTPS 资源体与本地更新源读取。`manifestBytes` 仅计清单载荷，不含签名和协议头。多轮尝试会重置计数。要核算总流量，需结合失败重试、所有清单响应和资源请求日志。

- **超时。** `timeoutMs` 默认 15,000 毫秒，作用于单次网络获取和宿主握手。慢盘和大文件解包可适当提高。Windows 500 MiB 验收使用 60,000 毫秒。现版本串行下载，远程高延迟网络会受请求次数影响。
- **磁盘不足。** 需要容纳首发资源、缓存、当前版和候选版的完整展开文件。上一进程仍在执行任务时也会占用磁盘。增量节约的是传输量。客户端在下次在线准备分块时清理无引用的已知格式缓存，保留活动、排队、尝试中和确认版的引用。不要在应用运行时手动删除缓存。
- **网络、关机与掉电。** 中断后按磁盘实际保留的前缀继续。系统丢失未持久化的尾部数据时可能多取部分字节。不完整、截短或摘要不符的资源无法进入新宿主。若本机已确认资源损坏，启动可能回到内置版。需要从可信安装副本修复或发布更高序号恢复。请单独备份用户文档与密钥。
- **更新无效。** 核对应用标识、公钥、最高已尝试序号和 `history --verify`。坏块或未完成下载允许原版继续尝试。已进入试运行却失败的序号会隔离。要重发旧功能请用 `rollback N` 生成更高序号，签发后再发布。
