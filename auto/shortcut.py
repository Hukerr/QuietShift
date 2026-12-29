"""Create or inspect a local-only shortcut. Its machine-specific path never enters a ZIP."""
import argparse
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
NAME = '自动更新演示'
LINK = ROOT/(NAME+'.lnk')
EXE = ROOT/'dist/QuietShift-Auto-win-x64'/(NAME+'.exe')
SCRIPT = """
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$lnk = Join-Path (Get-Location) '自动更新演示.lnk'
$bin = (Resolve-Path -LiteralPath 'dist/QuietShift-Auto-win-x64/自动更新演示.exe').ProviderPath
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($lnk)
if ($Make) {
    if (Test-Path -LiteralPath $lnk) { throw 'Shortcut exists' }
    $shortcut.TargetPath = $bin
    $shortcut.WorkingDirectory = Split-Path -Parent $bin
    $shortcut.Description = '写几个字，稍等片刻，自动升级到晴笺 2.0'
    $shortcut.Save()
}
$s = $shell.CreateShortcut($lnk)
@($s.TargetPath, $s.WorkingDirectory, $s.Arguments) | ConvertTo-Json -Compress
"""


def resolve(create=False):
    if not EXE.is_file() or create == LINK.exists():
        raise ValueError('Check existing shortcut and demo')
    make = '$Make = $true\n' if create else '$Make = $false\n'
    target, cwd, args = json.loads(subprocess.check_output(
        ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', make+SCRIPT], cwd=ROOT))
    if Path(target) != EXE or Path(cwd) != EXE.parent or args or not LINK.is_file():
        raise ValueError('Unexpected shortcut')
    return EXE


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--create', action='store_true')
    print('PASS', resolve(parser.parse_args().create).relative_to(ROOT))
