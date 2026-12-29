"""Build a self-contained, offline viewer after checking all captured runs."""
import json
from pathlib import Path

from replay import MODES, replay

BASE = Path(__file__).resolve().parents[1]


def collect(mode):
    folder = BASE / "evidence"
    replay(folder, mode)
    report = json.loads((folder / f"{mode}-report.json").read_bytes())
    lines = (folder / f"{mode}-response.sse").read_text(encoding="utf-8").splitlines()
    parts = [json.loads(line[5:].strip()) for line in lines if line.startswith("data:") and "[DONE]" not in line]
    pieces = [choice["delta"]["content"] for item in parts for choice in item["choices"]
              if choice["delta"].get("content")]
    start = report["first"]
    events = [[0, "开始生成", 1]]
    hidden = []
    recovered = False
    for item in report["timeline"]:
        at = item["at"] - start
        what = item["type"]
        ver = item.get("version")
        phase = item.get("phase")
        if what == "published":
            events.append([at, "发布 v" + str(ver), 1])
        elif what == "hidden":
            events.append([at, f"v{ver} 等待输入结束", 1])
        elif what == "superseded":
            events.append([at, f"撤回 v{ver}", 1])
        elif what == "launch" and ver > 1:
            end = next(e for e in report["timeline"] if
                       (ver < 4 and e["type"] == "exit" and e.get("version") == ver) or
                       (ver == 4 and e.get("phase") == "switching"))
            hidden.append([at, end["at"] - start, ver, item["pid"]])
        elif phase == "switching":
            events.append([at, "开始交接", 1])
        elif phase == "observing":
            events.append([at, "v4 接手", 4])
        elif what == "committed":
            events.append([at, "确认 v4", 4])
        elif what == "exit" and ver in (1, 4):
            events.append([at, "v1 退出" if ver == 1 else "v4 异常退出", 4 if ver == 1 else 0])
        elif phase == "recovering":
            recovered = True
        elif phase == "idle" and recovered:
            events.append([at, "v1 恢复", 1])
            recovered = False
    elapsed = report["last"] - start
    events.append([elapsed, "自然结束", report["offline"]["version"]])
    return dict(events=sorted(events, key=lambda x: x[0]), hidden=hidden, elapsed=elapsed,
                pid=[0, report["initialPid"], 0, 0, report["candidatePid"]],
                switchMs=report["switchMs"], engine=report["providerPid"],
                times=[f[0]-start for f in report["frames"][:-1]], pieces=pieces)


if __name__ == "__main__":
    data = {mode: collect(mode) for mode in MODES}
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    template = (BASE / "tests" / "plot.html").read_text(encoding="utf8")
    output = template.replace("/*CAPTURE*/{}", raw)
    (BASE / "evidence.html").write_bytes(output.encode())
