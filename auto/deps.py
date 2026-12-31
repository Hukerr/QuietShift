"""Prepare the offline SDK. Adapt local imports and create runtime-only package metadata from the pinned RC1."""
from pathlib import Path
import hashlib
import json
import os
import posixpath
import re
import tarfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
KIT = HERE/'quietshift-auto'
SDK = KIT/'sdk'
DIST = ROOT/'dist'
RC = 'quietshift-rc-1.0.0-rc.1.tgz'
PIN = '9142db25c33350735390ce3904ebfdce707f32e726c7a29d88f62ce04dfc9e58'
BRIDGES = ('project.cjs', 'reader.js', 'support.cjs', 'engine/studio/common.cjs')


def need(value, why):
    if not value:
        raise ValueError(why)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def read(file):
    need(file.is_file() and file.stat().st_nlink == 1 and file.resolve() == file.absolute(), str(file))
    return file.read_bytes()


def files():
    archive = DIST/RC
    need(sha(read(archive)) == PIN, RC)
    result = {}
    with tarfile.open(archive) as tgz:
        for row in tgz:
            key = row.name.removeprefix('package/')
            if key not in BRIDGES and not key.startswith('node_modules/'):
                continue
            name = key.removeprefix('node_modules/')
            if (name.endswith(('.d.ts', '.md', '/bin.cjs', '/cli.cjs', '/release.cjs', 'py.typed'))
                    or '/templates/' in name and not name.endswith('hooks.js')):
                continue
            raw = tgz.extractfile(row).read()
            if name.endswith('/package.json'):
                info = json.loads(raw)
                info = {k: info[k] for k in ('name', 'version', 'main', 'engines')}
                raw = (json.dumps(dict(info, private=True, license='MIT'), indent=2)+'\n').encode()
            if key.endswith('.cjs'):
                def local(match):
                    target = posixpath.relpath(match[2], posixpath.dirname(name) or '.')
                    return match[1] + (target if target.startswith('.') else './'+target) + "')"
                raw = re.sub(r"(require(?:\.resolve)?\(')(quietshift[^']*)'\)", local, raw.decode()).encode()
            # Auto RC4 can transfer polling ownership without replacing the
            # desktop, and pins its original host for in-flight GUI operations.
            for adapter, options in [('native', b'options'), ('electron', b'this.#options')]:
                if name == 'quietshift-'+adapter+'/index.cjs':
                    needle = b'await openReleaseChannel({'
                    need(raw.count(needle) == 1, name)
                    raw = raw.replace(needle, b'await ('+options+b'.openAppChannel ?? openReleaseChannel)({')
                if name == 'quietshift-'+adapter+'/task-bridge.cjs':
                    # Opt-in settings use the same active-window transport on all hosts.
                    needle = b'function taskBridge(options) {'
                    need(raw.count(needle) == 1, name)
                    raw = raw.replace(needle, needle+b'\n  if (options?.checks) return options.checks(taskBridge(options.tasks));')
            # Restore any versioned external resources before resuming old UI.
            if name == 'quietshift-native/desktop/index.cjs':
                needle = b"""      await command(old, 'restore', checkpoint);
      active = old;
    }"""
                need(raw.count(needle) == 1, name)
                raw = raw.replace(needle, b"""    }
    // An installation transaction can also own services or a data backup.
    // Restore them after capturing edits but before the old window resumes.
    if (updater.beforeRestore) await updater.beforeRestore(next.version);
    if (active === next) {
      await command(old, 'restore', checkpoint);
      active = old;
    }""")
            # The component supervisor streams blocks through node:https. The
            # legacy engine retains fetch when the caller supplies no transport.
            if name == 'quietshift-native/transfer.cjs':
                for old, new in [
                    (b'offset, signal, stats) {', b'offset, signal, stats, get = fetch) {'),
                    (b'await fetch(url,', b'await get(url,'),
                    (b'0, signal, stats);', b'0, signal, stats, get);'),
                    (b'offset, controller.signal, stats);', b'offset, controller.signal, stats, ctx.fetchBlock);'),
                    (b'stream: Readable.fromWeb(body)', b'stream: response.stream ?? Readable.fromWeb(body)'),
                ]:
                    need(raw.count(old) == 1, name)
                    raw = raw.replace(old, new)
            # An optional trusted verifier can consume independently proposed
            # block boundaries. The installed encoder still owns the envelope.
            if name in ('quietshift-native/image.cjs', 'quietshift-electron/image.cjs'):
                tail = b'blockDir, seedDir' + (b', version' if '-native/' in name else b'') + b' }'
                call = b'blocks.describe(file, size, save)'
                need(raw.count(tail) == raw.count(call) == 1, name)
                raw = raw.replace(tail, tail[:-2] + b', describe = blocks.describe }')
                raw = raw.replace(call, b'describe(file, size, save)')
            result[name] = raw
    return result


def prepare():
    deps = files()
    for name, raw in deps.items():
        out = SDK/name
        if os.path.lexists(out):
            need(read(out) == raw, 'Changed SDK file '+name)
        else:
            out.parent.mkdir(parents=True, exist_ok=True)
            need(out.parent.resolve() == out.parent, 'Linked directory')
            with out.open('xb') as f:
                f.write(raw)
    print('PASS pinned offline dependencies', len(deps))


if __name__ == '__main__':
    prepare()
