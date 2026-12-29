# QuietShift 0.6.0 发布指南

适用于已按[接入指南](README.md)安装好同版本 `quietshift` 和 `quietshift-electron` 的项目。先用 `node quietshift/preview.cjs` 验证窗口工厂和业务钩子。以下 PowerShell 命令在项目根目录执行。前缀 `npx --offline` 使用本地安装，CI 也可直接调用 `node node_modules/quietshift/bin.cjs`。所有命令失败时返回非零退出码。 分块部署检查见[大文件传输](TRANSFER.md)。

## 第一次发布

1. 运行一次 `npx --offline quietshift init`。已初始化的项目保留原配置，见文末的迁移步骤。
2. 确认 `quietshift/config.json` 中的 `runtime.appId` 唯一且长期稳定。应用、平台、架构、渠道分开命名及保存缓存。`runtime.version` 是随应用分发的内置序号，默认为 1，在本批安装的更新周期内保持不变。
3. 确认 `image.files` 中的每个文件都允许公开分发。工具按清单打包当前文件，不执行项目脚本。需要 TypeScript 编译、前端构建或依赖打包时，请先运行自己的构建流程。 检查 `image.transfer`。新工程默认 `auto`，有旧客户端的渠道请先设为 `inline`。
4. 在可信基线执行 `npx --offline quietshift build --base`。之后修改应用或生成新的构建产物，再执行下面三条命令。

```powershell
npx --offline quietshift build
npx --offline quietshift sign
npx --offline quietshift publish
```

`build`、`sign` 和 `publish` 的标准输出分别为一行 JSON，包含 `appId`、`version`、`sha256`、`file`。`build` 的摘要对应未签名的镜像，`sign` 和 `publish` 的摘要对应签名后的完整文件。后两者应相同。`changed: false` 表示相同内容已经签发或已在线。`publish` 只操作本机文件系统。没有自动上传、注册表发布或外部凭据读取。

```powershell
npx --offline quietshift history
$id = (Get-Content -Raw -Encoding UTF8 .\quietshift\config.json | ConvertFrom-Json).runtime.appId
npx --offline quietshift verify quietshift/release.pem $id quietshift/feed/latest.qsu
node quietshift/start.cjs
```

`history` 返回已验签的本地记录与主更新源记录。`base` 是内置序号，`live` 是当前在线序号或 null，`highest` 是已占用的最高序号，`next` 是下一次自动编号，`build` 是最后一份草稿信息。`releases` 中的 `local`、`archived`、`live` 分别对应本地已签包、部署归档与当前在线包。客户端的实际安装结果另外看 `activated` 与 `status().updater.confirmedVersion`。发布成功与每台设备确认更新是两个事件。 `verify` 检查指定的签名包。`history --verify` 还按清单重读本机签发记录以及主更新目录内各版的资源并逐块验算。

## 文件与密钥

| 文件或位置 | 用途 |
| --- | --- |
| `quietshift/base.qsapp` | 可信首发镜像。可以单独执行 `build --base`，也可由首次普通构建自动生成。已存在且内容不同时不能用 `--base` 覆盖。 |
| `quietshift/base.qsapp.blocks/` | 内置分块资源。与内置清单一起交付和备份。 |
| `quietshift/.release/blocks/` | 本地构建块库，与首发资源共同还原已签名的版本。 |
| `quietshift/release.pem` | 首次签发时固定的 Ed25519 公钥。随安装渠道交付给客户端。之后签名必须匹配。 |
| `quietshift/.release/build.qsapp`、`build.json` | 当前待签镜像和说明。每次构建替换这两份草稿。 |
| `quietshift/.release/signed/N.qsu` | 本地签发档案，首次签发也保存内置版。按序号保留，不要手工改写。 |
| `quietshift/feed/versions/N.qsu` | 默认更新目录中已归档的签名包。归档存在并不保证已经切换为在线版。 |
| `quietshift/feed/latest.qsu` | 默认在线包。内联时自含资源，分块时包含签名清单。 |
| `quietshift/feed/blocks/` | 以 SHA-256 命名的公开资源块。发布时只写缺少的块。 |
| 用户主目录的 `.quietshift/signing/` | 开发私钥目录，以规范项目路径和应用标识定位。妥善备份并限制文件访问。 |
| 用户主目录的 `.quietshift/<appId>/` | 默认启动器的客户端缓存。与发布状态分离。 |

首次签发时，若未显式指定密钥且没有公钥和签发记录，工具创建开发密钥，并在标准错误中提示位置。项目搬家后用 `QUIETSHIFT_SIGNING_KEY` 指向原私钥的实际路径。已有公钥却缺失匹配私钥时会停止。不要通过删除公钥或历史来重置已发行应用的信任关系。

**正式发布前先配置长期密钥。** 可使用已有的 Ed25519 PKCS#8 PEM 文件。若需要创建，先在项目和更新源之外准备好受限的私有目录，再执行下面示例中的第一条命令。仅在尚无公钥的全新项目执行 `keygen`。已有密钥时直接设置变量。变量内是文件路径。`publish`、`history`、`serve` 只需要公钥和相应文件。

```powershell
npx --offline quietshift keygen C:\keys\leaf-publisher.pem quietshift/release.pem
$env:QUIETSHIFT_SIGNING_KEY = 'C:\keys\leaf-publisher.pem'
npx --offline quietshift sign
Remove-Item Env:QUIETSHIFT_SIGNING_KEY
npx --offline quietshift publish
```

将私钥、发布端历史和内置镜像分别备份。不要对外提供工程目录。构建器拒绝典型密钥后缀、PEM 私钥标记、链接资源和越界路径。任意字符串形式的令牌、压缩资源里的凭据仍需由发布者审查。使用可信的本机私有工作区。工具没有提供硬件密钥托管、密钥轮换或对抗同机恶意写入的隔离环境。

## 版本与恢复

- 自动序号为内置版、本地已签版、主更新源在线版和归档版最高值加一。`build 42` 可以显式前进到更高整数。允许范围是 1 到 9007199254740991，耗尽后 `next` 返回 null。产品展示的语义版本号可由应用自行管理。
- 未签的草稿不占号。普通签发会重建清单中的源码并与草稿比对。若源码已变，重新 `build`。重复签发同一版要求内容相同。即使尚未发布，已签发序号也不应复用。
- 试运行期间崩溃由客户端恢复原版。已经确认的旧功能要重新上线时，在发布端显式重发。下例假设第 3 版已发布，恢复第 2 版的资源并把序号提高到 4。先检查应用数据兼容性。

```powershell
npx --offline quietshift rollback 2
npx --offline quietshift sign
npx --offline quietshift publish
npx --offline quietshift history
```

`rollback` 只生成草稿，不改写工作目录源码。优先核对本地与主更新源的所有同号副本，复用历史资源并更新镜像和注入标签中的序号。副本缺失、签名无效、内容冲突或缺少可识别的版本标签都会停止。重发时 `build.restoredFrom` 为 2。下次常规开发前请在业务源码里落实要保留的修改。

## 部署到自己的更新源

默认把文件放在项目的 `quietshift/feed`。也可将配置中的 `release.directory` 设为项目之外的本机专用目录。若 `runtime.updateUrl` 是本地路径，它必须指向这个目录下的 `latest.qsu`。相对路径从项目根目录解析。下面是使用现有 HTTPS 服务的配置片段，合并到原有配置中，保留其他字段。使用自己的域名。

```json
{
  "release": { "directory": "C:/releases/leaf/stable" },
  "runtime": { "updateUrl": "https://updates.example.org/leaf/stable/latest.qsu" }
}
```

`publish` 写入该目录。服务账户只读，允许访问 `latest.qsu` 和分块所需的 `blocks/<64 位小写十六进制摘要>.qsb`。使用有效 TLS 证书。清单应返回完整 HTTP 200 和稳定的 ETag，内容未变允许 304。清单不接受重定向、压缩转换、部分响应和超过 16 MiB 的包。分块可使用 206 续传。禁用目录列表，不公开私钥、版本目录、临时文件和锁文件。

部署目录位于另一台主机时，通过现有发布系统先传资源块、确认可读，再原子替换 `latest.qsu`。保留归档引用和在途客户端仍需的旧块。CLI 不会直接连接远端。

```powershell
npx --offline quietshift publish --dir C:\releases\leaf\mirror
```

`--dir` 只为本次命令指定一个本机目录，不更改客户端配置。命令会验证该目标自己的最高序号和在线内容。`history` 和自动编号只跟踪配置的主目录。多个工作区共用渠道时应共用一个受控的发布流程，避免同一序号独立签发不同内容。

### 本机 HTTPS 联调

使用仅供测试、证书 SAN 包含 IP `127.0.0.1` 的证书和相配的 TLS 私钥。签名私钥与 TLS 私钥应分开保存。修改测试配置的 `runtime.updateUrl` 为 `https://127.0.0.1:8443/latest.qsu`，先完成一次本地签发和发布。在项目根目录开两个终端。

```powershell
npx --offline quietshift serve --cert C:\keys\loopback.pem --key C:\keys\tls-key.pem
```

在客户端终端信任测试 CA。若使用自签的测试 CA 证书，可指向同一份 PEM。不要关闭 TLS 校验。默认启动即检查，后续每 30 分钟一次。为联调可在启动前将 `runtime.checkInterval` 暂时设为 2000 毫秒。

```powershell
$env:NODE_EXTRA_CA_CERTS = 'C:\keys\loopback.pem'
node quietshift/start.cjs
Remove-Item Env:NODE_EXTRA_CA_CERTS
```

服务只绑定 `127.0.0.1`。默认端口 8443，`--port 0` 自动分配端口并打印完整 URL。仅接受 `GET` 和 `HEAD`，路径限于 `/latest.qsu` 和 `/blocks/<摘要>.qsb`。清单验签、资源块验摘要。非法路径或缺块返回 404，非法方法 405，内容损坏或签名失败 503。按 Ctrl+C 停止联调服务。

## 失败处理与迁移

| 现象 | 处置 |
| --- | --- |
| 目录被占用 | 等正在执行的发布结束，重试同一命令。本机项目与部署目录分别加锁。不要删除活跃锁。多机共享盘不在锁的保证范围内。 |
| 发布时进程退出或文件被占用 | 先看 `history`。工具先落盘归档，再写同目录临时文件并替换在线包。原子替换前退出会保留旧包，重复 `publish` 可继续。Windows 对临时重命名失败会有限重试。磁盘损坏或掉电后的恢复需要独立备份。 |
| 构建中断、签发时草稿不一致 | 确认项目输入，重新 `build`。已签名的发布记录不会被草稿覆盖。 |
| 签名或序号冲突 | 停止并调查项目标识、公钥和历史文件。先从可信备份还原。不能以低序号覆盖在线包。 |

**从 0.5.0 升级。** 保留原工程、配置、首发镜像、签名档案、密钥、资源块和客户端缓存。通过可信安装渠道同时升级两个 npm 包到 0.6.0，原有签名与分块格式继续适用。无需重新初始化或重新签发。只有启用[独立后台任务](TASKS.md)才需要额外准备支持 `node:sqlite` 的 Node.js 运行时、固定工作模块和私有任务目录。随安装交付这些文件，勿把工作进程本身作为窗口更新的一部分。给旧客户端投递引用新任务接口的脚本前，先检测 `window.quietshift.tasks` 是否存在并提供兼容路径，或分开更新地址。

**先升级接收端。** 从 0.4.0 迁移时备份整个 `quietshift/`、私钥和主更新目录。保留 `appId`、序号、公钥、签发档案、内置镜像和缓存。两个 npm 包一起更新到 0.6.0。不要重复 `init`。用可信安装流程更新稳定启动器使用的 SDK。旧配置缺少 `image.transfer` 时常规 `build` 默认采用 `auto`。混用旧客户端时请显式设为 `inline`。原钩子和启动器可继续用，需要进度可在启动器里添加 `onProgress`。把 `base.qsapp.blocks/` 加入 `quietshift/.gitignore`。旧的内联首发镜像不自带块，首次接收分块清单时需要填充本地缓存。

从 0.3.0 迁移时还需将当前已验签的更新文件复制到 `quietshift/feed/latest.qsu`。把旧配置的本地 `runtime.updateUrl` 改为 `./quietshift/feed/latest.qsu`。已有 HTTPS 地址可以保持不变，缺省的 `release.directory` 仍为 `./quietshift/feed`。在 `quietshift/.gitignore` 补入 `.release/`、`feed/`、`base.qsapp` 和 `base.qsapp.blocks/`。

先用 `history` 确认在线序号，再用原私钥签发。首次替换旧源前，发布端会归档原有的已验证在线包。例如旧版为 17，首次自动构建为 18，之后可用 `rollback 17` 生成 19。保留原来的带参数 `pack`、`keygen`、`sign` 和 `verify` 命令，可通过 `npx --offline quietshift --help` 查看。
