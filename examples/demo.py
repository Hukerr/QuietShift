"""用同一个已签名的 WebAssembly 包更新 Python 和 Node.js 中的计价功能。"""
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

import wasmtime

HERE = Path(__file__).resolve().parent
# 安装 wheel 后可以省略这两行。
if (HERE.parent / "python" / "quietshift").is_dir():
    sys.path.insert(0, str(HERE.parent / "python"))
from quietshift import Updater  # noqa: E402
from quietshift.__main__ import keygen, publish  # noqa: E402


def load_plugin(data, version):
    engine = wasmtime.Engine()
    store = wasmtime.Store(engine)
    module = wasmtime.Module(engine, data)
    price = wasmtime.Instance(store, module, []).exports(store)["price"]
    if price(store, 0) != 0:
        raise ValueError(f"Incompatible price plugin v{version}")
    return lambda count: price(store, count)


def demo(folder):
    secret, public, feed = [folder / f for f in ("secret.pem", "public.pem", "latest.qsu")]
    # 仅演示。实际发布在 CI 中完成，应用只携带公钥。
    component = "example.checkout.price.v1"
    keygen(secret, public)
    publish(secret, component, 2, HERE / "price.wasm", feed)
    with Updater(
        id=component, source=feed, public_key=public.read_bytes(), cache_dir=folder / "cache",
        fallback=lambda count: count * 100, base_version=1, prepare=load_plugin,
        interval=0,  # 演示手动触发检查。在生产中省略此项即可自动检查。
    ) as prices:
        with prices.use() as (old_price, old_version):
            assert old_price(3) == 300
            status = prices.check()
            assert status == "activated"
            with prices.use() as (new_price, new_version):
                assert (new_version, new_price(3)) == (2, 240)
                print("Python  | new order | v2 =", new_price(3), flush=True)
            assert (old_version, old_price(3)) == (1, 300)
            print("Python  | old order | v1 =", old_price(3), flush=True)
    if "--both" in sys.argv:
        subprocess.run(["node", HERE / "demo.mjs", feed, public], check=True)


if __name__ == "__main__":
    with TemporaryDirectory(prefix="quietshift-python-") as tmp:
        demo(Path(tmp))
