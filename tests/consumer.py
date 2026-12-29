"""The isolated Python application. Only the installed wheel should be on PYTHONPATH."""
import asyncio
import json
import os
from http.client import HTTPException
from pathlib import Path

import quietshift

assert Path(quietshift.__file__).is_relative_to(Path.cwd() / "deps")
base = os.environ["FEED"]
opts = dict(id="example.component.v1", public_key=Path("pub.pem").read_bytes(), interval=0,
            fallback=0, cache_dir="py-cache")


def load(data, version):
    if not hasattr(load, "tried"):
        load.tried = True
        raise ValueError("load failed")
    return int(data)


with quietshift.Updater(source=base+"/node.qsu", prepare=load, **opts) as u:
    try:
        u.check()
    except ValueError as err:
        assert str(err) == "load failed"
    else:
        raise AssertionError("bad candidate accepted")
    assert u.check() == "activated"
    assert u.check() == "unchanged"
    with u.use() as current:
        assert current == (100, 10)

for route in json.loads(os.environ["CASES"]):
    with quietshift.Updater(source=base+route, timeout=0.3 if route == "/slow" else 10, **opts) as u:
        assert u.version == 10
        try:
            u.check()
        except (OSError, ValueError, HTTPException):
            assert u.status().last_result == "failed" and u.version == 10
        else:
            raise AssertionError(f"invalid response accepted: {route}")


async def stream_test():
    client = quietshift.Updater(source=base+"/chunked", require_confirmation=True, **opts)

    async def tokens(price, version):
        for i in range(4):
            await asyncio.sleep(0)
            yield price + i, version

    try:
        async with client.astream(tokens) as old:
            assert await anext(old) == (100, 10)
            assert await client.check_async() == "activated"
            async with client.astream(tokens) as new:
                assert await anext(new) == (200, 11)
                assert client.rollback(11)
                with client.use() as now:
                    assert now == (100, 10)
                assert [x async for x in new] == [(201, 11), (202, 11), (203, 11)]
            assert [x async for x in old] == [(101, 10), (102, 10), (103, 10)]
        assert client.status().active_tasks == 0
    finally:
        await client.aclose()


asyncio.run(stream_test())
print("PASS installed wheel <- HTTPS <- Node.js signer, overlapping async streams and rollback")
