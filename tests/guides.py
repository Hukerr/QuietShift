"""Exercise the copyable guide snippets in an isolated consumer of the built packages."""
import json
import re
import shlex
import shutil
import subprocess
import sys
from pathlib import Path
from textwrap import indent


def blocks(markdown, language):
    return re.findall(r"^```" + language + r"\n(.*?)^```$", markdown, re.MULTILINE | re.DOTALL)


def exercise(root, env):
    for sdk, language, runtime, filename in (("node", "js", "node", "app.mjs"),
                                             ("python", "python", sys.executable, "app.py")):
        path = root / (sdk + "-guide")
        path.mkdir()
        guide = (Path(__file__).resolve().parents[1]/sdk/"README.md").read_text(encoding="utf-8")
        _, publishing = blocks(guide, "sh")
        app, stream, decision = blocks(guide, language)

        def run(*argv):
            return subprocess.run(argv, cwd=path, env={**env, "npm_config_offline": "true"},
                                  stdout=subprocess.PIPE, encoding="utf-8", check=True, timeout=30).stdout.splitlines()

        (path/"rules.json").write_text('{"unitPrice":80}', encoding="utf-8")
        for line in publishing.splitlines():
            cmd, *args = shlex.split(line)
            if cmd == "npx":
                cmd = shutil.which("npx.cmd") or shutil.which("npx")
            elif cmd == "python":
                cmd = sys.executable
            else:
                raise AssertionError(line)
            output = run(cmd, *args)
        if json.loads(output[-1])["version"] != 1:
            raise AssertionError(output)

        def example(src, expected):
            (path/filename).write_text(src, encoding="utf-8")
            actual = run(runtime, filename)
            if actual != expected:
                raise AssertionError((filename, expected, actual))

        example(app, ["activated", "240"])
        example(app, ["unchanged", "240"])
        (path/"app-data").rename(path/"saved")
        if sdk == "node":
            trial = app.replace("intervalMs: 0,", "intervalMs: 0, requireConfirmation: true,")
            trial = trial.replace("} finally {", stream + decision +
                                  "console.log(rules.status().confirmedVersion);\n} finally {")
            example(trial, ["activated", "240", "{ version: 1, total: 80 }", "{ version: 1, total: 160 }", "1"])
        else:
            trial = app.replace("interval=0,", "interval=0, require_confirmation=True,")
            trial += indent(stream + decision + """
assert totals(rules) == [(1, 80), (1, 160), (1, 240)]
import asyncio
async def counts():
    for n in (1, 2):
        yield n
sent = []
async def send(item):
    sent.append(item)
asyncio.run(send_totals(rules, counts(), send))
assert sent == [(1, 80), (1, 160)]
assert decide(rules)
print(rules.status().confirmed_version)
""", "    ")
            example(trial, ["activated", "240", "1"])
        example(app, ["unchanged", "240"])
        print(f"PASS {sdk} guide CLI, first run, cached restart, streaming and confirmation")
