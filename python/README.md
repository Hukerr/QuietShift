# QuietShift for Python · 0.2.0

适用于 Python 3.10+，依赖 cryptography 42+。在应用的虚拟环境中安装本地 wheel。

```sh
python -m pip install ./quietshift-0.2.0-py3-none-any.whl
```

## 本地跑通一次更新

首次在发布机生成密钥。准备好内容为 `{"unitPrice":80}` 的 `rules.json` 后运行以下命令。仅在演示时把发布端与客户端放在同一临时目录。正式应用只携带 `public.pem`。

```sh
python -m quietshift keygen secret.pem public.pem
python -m quietshift sign secret.pem com.example.checkout.rules.v1 1 rules.json rules.qsu
python -m quietshift verify public.pem com.example.checkout.rules.v1 rules.qsu
```

将以下内容保存为 `app.py`，执行 `python app.py`。首次输出 `activated` 和 `240`。再次启动从缓存恢复，检查返回 `unchanged`。

```python
import json
from pathlib import Path

from quietshift import Updater


def load_rules(data, version):
    rule = json.loads(data.decode("utf-8-sig"))
    price = rule["unitPrice"]
    if type(price) is not int or not 0 <= price <= 9007199254740991:
        raise ValueError("Invalid price")
    return {"unitPrice": price}


with Updater(
    id="com.example.checkout.rules.v1",
    source="rules.qsu",
    public_key=Path("public.pem").read_bytes(),
    cache_dir="./app-data/checkout-rules",
    fallback={"unitPrice": 100},
    interval=0,
    prepare=load_rules,
    on_error=print,
) as rules:
    print(rules.check())
    with rules.use() as (rule, version):
        print(rule["unitPrice"] * 3)
```

## 接入持续运行的应用

将 `source` 换成直接返回文件的 HTTPS 地址，去掉示例的 `interval=0` 和主动检查，把整个服务生命周期放在外层 `with` 中。每次发布递增序号，上传完整文件后再替换固定地址。

| 选项 | 含义 |
| --- | --- |
| `id`、`source` | 组件 ID，以及 HTTPS 字符串或本地文件路径 |
| `public_key` | PEM SPKI 公钥，使用 str 或 bytes。换钥期间可传入 1 至 4 把公钥的 list 或 tuple |
| `cache_dir` | 本机私有目录，每个组件和实例独占，避免网络盘 |
| `fallback`、`base_version` | 必填的内置实例及其序号，序号默认 0 |
| `mode` | 默认 `"live"`，设为 `"next-start"` 只暂存，下次初始化再准备 |
| `interval`、`timeout` | 成功后轮询间隔默认 3600 秒，0 关闭自动检查。HTTPS 超时默认 15 秒 |
| `max_instances` | 默认 0 表示不限。也可设置 2 到 9007199254740991 之间的整数，限制活跃、保留和清理中的组件总数 |
| `require_confirmation` | 默认 False，开启后保留原版，等待宿主确认或回滚 |
| `prepare(data, version)` | 接收 bytes，默认解析 UTF-8 JSON。同步校验、预热并返回独立实例，失败时自行清理并抛错 |
| `dispose(value, version)` | 在旧实例最后一个任务结束后同步调用，也适用于内置组件 |
| `on_error(exc)` | 接收自动检查、启动恢复、辅助缓存和清理异常。主动检查异常交给调用方 |

`rules.check()` 返回 `activated`、`staged` 或 `unchanged`。并发调用共用一次检查。`rules.version`、`rules.staged_version` 可读取序号。`rules.status()` 返回冻结的 `Status`，包含 `version`、`staged_version`、`highest_version`、`trial_version`、`confirmed_version`、`active_tasks`、`retiring`、`pause_reason`、`checking`、`last_checked_at`、`last_result`、`consecutive_failures` 和 `closed`。

`pause_reason` 为 `"capacity"` 时实时更新已满额，为 `"trial"` 时等待试运行决策。两种情况主动检查均返回 `unchanged`，跳过源访问。暂停解除后，已经到期的后台检查自动补查最新包。`None` 表示没有这两种暂停原因。上限按组件个数计算，不限制单个组件的内存开销。

### 同步流和异步流

迭代时始终留在上下文内。退出会调用迭代器提供的 `close` 或 `aclose`，随后释放当前任务持有的版本。下面的函数接收运行中的更新实例。

```python
def totals(rules):
    def rows(rule, version):
        for count in (1, 2, 3):
            yield version, count * rule["unitPrice"]

    with rules.stream(rows) as stream:
        return list(stream)


async def send_totals(rules, counts, send):
    async def rows(rule, version):
        async for count in counts:
            yield version, count * rule["unitPrice"]

    async with rules.astream(rows) as stream:
        async for row in stream:
            await send(row)
```

`astream` 的工厂直接返回异步可迭代对象。异步服务可用 `await rules.check_async()`，退出时从任务外部 `await rules.aclose()`。这两个方法通过工作线程调用同步实现。取消等待不会强制终止已经开始的线程工作。`prepare`、`dispose` 和 `on_error` 必须是同步回调，可能运行在轮询线程、检查线程或最后释放任务的线程。确保它们线程安全，在界面线程或事件循环中避免昂贵的清理。

### 试运行

设定 `require_confirmation=True` 后，在初始化和每次检查后运行宿主决策。示例的价格上限属于宿主业务规则。使用后台轮询时也要定期观察试运行状态。

```python
def decide(rules):
    candidate = rules.status().trial_version
    if candidate is None:
        return
    with rules.use() as (rule, version):
        healthy = version == candidate and rule["unitPrice"] <= 1000
    if healthy:
        return rules.confirm(candidate)
    return rules.rollback(candidate)
```

过期的决策返回 False。确认写盘失败会抛异常，宿主可重试或回滚。未确认就退出则下次恢复原版，曾尝试的序号不会自动重试。试运行中的新请求已经使用候选组件，兼容性检查应在 `prepare` 中完成。

`close()` 等待正在执行的检查、所有任务和资源清理。不要在 `use`、流上下文或 SDK 回调中关闭本实例，也不要从 `prepare`、`dispose` 或错误回调中嵌套更新操作。异步应用中可通过 `asyncio.to_thread` 调用涉及磁盘或耗时清理的同步操作。
