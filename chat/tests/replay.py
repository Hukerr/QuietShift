"""Audit the captured handovers offline using only the Python standard library."""
import argparse
import base64
import hashlib
import json
from itertools import groupby
from pathlib import Path


MODES = ("upgrade", "crash", "spaced", "spaced-crash")


def require(ok, what):
    if not ok:
        raise ValueError(what)


def digest(value):
    if isinstance(value, str):
        value = value.encode()
    return hashlib.sha256(value).hexdigest()


def replay(directory, mode):
    def load(name):
        return (directory / f"{mode}-{name}").read_bytes()

    raw = load("response.sse")
    data = json.loads(load("report.json"))
    db = json.loads(load("records.json"))
    fail = mode.endswith("crash")
    spaced = mode.startswith("spaced")
    candidates = [2, 3, 4] if spaced else [4]
    require(data["mode"] == mode, "wrong scenario")
    require(digest(raw) == data["rawSha256"], "raw stream digest")
    payloads = [line[5:].strip() for line in raw.decode().splitlines() if line.startswith("data:")]
    require(payloads.pop() == "[DONE]", "no stream terminator")
    events = [json.loads(line) for line in payloads]
    require({item["id"] for item in events} == {data["response"]}, "mixed response ids")
    choices = [choice for item in events for choice in item["choices"]]
    require(choices[-1]["finish_reason"] == data["finishReason"] == "stop", "not a natural stop")
    require(data["requests"] == 1, "duplicate requests")
    pieces = [item["delta"]["content"] for item in choices if item["delta"].get("content")]
    text = "".join(pieces)
    require(len(pieces) == data["chunks"] and len(text) == data["characters"], "chunk counts")
    require([t["id"] for t in db["threads"]] == [1, 2], "lost thread")
    require([r["id"] for r in db["messages"]] == [1, 2, 3, 4], "missing or duplicate messages")
    require([r["thread"] for r in db["messages"]] == [1, 1, 2, 2], "thread mismatch")
    require([r["role"] for r in db["messages"]] == ["user", "assistant"] * 2, "role mismatch")
    require(all(r["status"] == "complete" for r in db["messages"]), "unfinished row")
    require(db["messages"][-1]["body"] == text, "model and SQLite differ")
    require(digest(text) == data["modelSha256"] == data["sqliteSha256"], "stored digest mismatch")
    require(len(db["files"]) == 2 and [f["message"] for f in db["files"]] == [1, None], "attachments")
    for f in db["files"]:
        buf = base64.b64decode(f["data"], validate=True)
        require(len(buf) == f["bytes"] and digest(buf) == f["sha256"], "attachment bytes")
    require(all(t["draft"] for t in db["threads"]), "draft missing")
    if not fail:
        draft = db["threads"][1]
        require([draft["start"], draft["end"], draft["direction"]] == [2, 7, "backward"], "selection")
    else:
        require(db["threads"][1]["draft"] == "回退也要保留这句", "lost trial edit")
    history = digest(json.dumps(db, ensure_ascii=False, separators=(",", ":")))
    require(history == data["history"] == data["offline"]["history"], "restart mismatch")
    require(data["offline"]["version"] == (1 if fail else 4), "wrong offline version")
    require(data["windowBounds"][0] == data["windowBounds"][1], "window moved")
    require(len({data[k] for k in ("supervisor", "publisherPid", "providerPid", "initialPid", "candidatePid")}) == 5,
            "expected five processes")

    def by(kind):
        return [e for e in data["timeline"] if e["type"] == kind]

    for event in data["timeline"]:
        require(event["supervisor"] == data["supervisor"], "supervisor changed")
    for name, order in [
        ("published", [2, 3, 4]), ("verified", [2, 3, 4]), ("selected", candidates),
        ("hidden", candidates), ("superseded", [2, 3] if spaced else []),
        ("launch", [1, *candidates]), ("committed", [] if fail else [4]),
    ]:
        require([e["version"] for e in by(name)] == order, name + " order")
    require([e["pid"] for e in by("engine")] == [data["providerPid"]], "model changed")
    launched = {e["version"]: e["pid"] for e in by("launch")}
    require(launched[1] == data["initialPid"] and launched[4] == data["candidatePid"], "window identity")
    require(all(e["pid"] == data["publisherPid"] for e in by("published")), "publisher changed")
    require(data["spacingMs"] == (2600 if spaced else 440), "wrong publisher schedule")
    for old, new in zip(by("published"), by("published")[1:]):
        require((new["at"] - old["at"] > 850) == spaced, "release spacing")
    for name, expected in (("waiting", candidates), ("switching", [4]), ("observing", [4])):
        group = [e for e in by("phase") if e["phase"] == name]
        require([e["trial"] for e in group] == expected, name + " trial order")
        require(all(e["pid"] == launched[4 if name == "observing" else 1] for e in group), "wrong foreground")
    hidden = {e["version"]: e for e in by("hidden")}
    for version, window in hidden.items():
        require(window["pid"] == launched[version] and window["foreground"] == launched[1], "hidden PID")
        require(0 < window["seq"] < len(pieces), "expected live generation at hidden check")
    for drop in by("superseded"):
        ver = drop["version"]
        require(drop["by"] == ver + 1, "wrong superseding version")
        successor = next(e for e in by("verified") if e["version"] == ver + 1)
        next_host = next(e for e in by("launch") if e["version"] == ver + 1)
        gone = [e for e in by("exit") if e["version"] == ver]
        require(len(gone) == 1 and gone[0]["pid"] == launched[ver], "withdrawn process missing")
        require(hidden[ver]["at"] <= successor["at"] <= drop["at"] <= next_host["at"], "stale cancellation")
        require(successor["at"] <= gone[0]["at"] <= next_host["at"], "overlapping candidates")
    phases = {p["phase"]: p["at"] for p in by("phase")}
    require(phases["waiting"] < phases["switching"] < phases["observing"], "missing idle gate")
    require(data["switchMs"] == phases["observing"] - phases["switching"], "switch duration")
    require(("recovering" in phases) == fail, "unexpected recovery")
    require(data["first"] < phases["observing"] < data["last"], "switched outside stream")
    for event in by("published") + by("verified") + by("committed"):
        require(data["first"] < event["at"] < data["last"], "release outside stream")
    frames = data["frames"]
    require(len(frames) == len(pieces) + 1 and frames[-1][-1] == 0, "event count")
    require(data["first"] == frames[0][0] and data["last"] == frames[-1][0], "timing")
    for i, (stamp, version, seq, units) in enumerate(frames[:-1]):
        require(seq == i + 1 and units == len(pieces[i].encode("utf-16-le")) // 2, "sequence")
        require(stamp <= frames[i + 1][0] and version in (1, 4), "time or active version")
    retired = next(e for e in by("exit") if e["version"] == (4 if fail else 1))
    require(retired["pid"] == launched[retired["version"]], "exit of wrong process")
    require(phases["observing"] < retired["at"] < frames[-2][0], "no generation after window exit")
    if fail:
        require(retired["at"] <= phases["recovering"] < phases["idle"] < frames[-2][0], "recovery timing")
    else:
        require(phases["observing"] < by("committed")[0]["at"] <= retired["at"], "commit timing")
    settled = [p for p in by("phase") if p["phase"] == "idle" and p["at"] > phases["observing"]]
    require(len(settled) == 1 and settled[0]["pid"] == launched[1 if fail else 4], "wrong stable process")
    expected_path = [1, 4, 1] if fail else [1, 4]
    require([v for v, _ in groupby(r[1] for r in frames)] == expected_path, "stream routing")
    require([v for v, _ in groupby(s["version"] for s in data["snapshots"])] == expected_path, "UI routing")
    require(frames[-2][1] == (1 if fail else 4), "wrong final window")
    previous = 0
    for sample in data["snapshots"]:
        seq = sample["seq"]
        require(previous <= seq <= len(pieces), "UI moved backwards")
        require(sample["id"] == 4 and digest("".join(pieces[:seq])) == sample["sha256"], "UI prefix mismatch")
        previous = seq
    require(previous == len(pieces), "UI coverage")
    print(mode, "OK", len(pieces), "chunks", len(text), "characters", data["switchMs"], "ms",
          len(data["snapshots"]), "UI samples", digest(text))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", nargs="?", type=Path, default=Path(__file__).resolve().parents[1] / "evidence")
    parser.add_argument("--mode", choices=MODES)
    args = parser.parse_args()
    for name in (args.mode,) if args.mode else MODES:
        replay(args.directory, name)
