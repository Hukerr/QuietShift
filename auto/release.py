"""Create three exact allow-listed deliverables. Verify the shipped demo independently of the Node SDK."""
import argparse
from io import BytesIO
import json
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

from cryptography.hazmat.primitives.serialization import load_pem_public_key
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from demo import ADAPTER, APP, RUNTIME
from deps import ROOT, HERE, KIT, DIST, RC, need, read, sha, files


VERSION = '1.2.0'
STEM = 'quietshift-auto-'+VERSION
SUMS = 'SHA256SUMS-auto-'+VERSION+'.txt'
PROGRAM = '自动更新演示.exe'
HOSTS = ('a6dd6793774a0c9699d10ddf7919e9cf0c4fb71fa19de061cedbf108794a1501',
         '83babfff5a3a824ec20a2b00561fc9bf40ad1707018bd3a56f83cfebb762e758')
PIN = {
    **RUNTIME, PROGRAM: '44785b0682fc2d439e5bb13ae687cc9f2866be817c930671cec56fd45d6769f0',
    'licenses/crates.txt': 'e8ae805e7f116025f301fd8150acacd4f5932fb3bd72e870aae6306c0467b4f6',
}
DIAGNOSTICS = 'index.cjs issue.cjs prompt.cjs prompt.ps1 journal.cjs reason.cjs'.split()
KIT_FILES = ('.gitattributes AGENTS.md README.md LICENSE package.json doctor.cjs index.cjs common.cjs publish.cjs github.cjs '
             'start.cjs workflow.yml 报错弹窗演示.cmd runtime.cjs native.cjs host-check.cjs adapter-check.cjs')
BOOTSTRAP = 'format.cjs install.cjs loader.cjs probe.cjs store.cjs switch.cjs clock.cjs sdk-clock.cjs controls.cjs policy.cjs trust.json'.split()
TOOLS = 'execute.cjs files.json format.cjs index.cjs probe.cjs resolve.cjs worker.cjs'.split()
RUNTIME_AUTO = 'catalog.cjs components.cjs transport.cjs'.split()
COMPONENTS = ('DESIGN.md review.cjs bridge.cjs build.cjs desktop.cjs https.cjs index.cjs installer.ps1 machine.cjs manifest.cjs '
              'slots.cjs windows.cjs gate/main.go gate/elevate_linux.go gate/elevate_windows.go').split()
SOURCES = {
    '': 'AGENTS.md LICENSE README.md SECURITY.md CONTRIBUTING.md PROTOCOL.md .gitattributes',
    '.github/workflows/': 'checks.yml sdk-channel.yml',
    'docs/': 'getting-started.md frameworks.md releasing.md diagnostics.md sdk-updates.md checks.md doctor.md build-updates.md',
    'auto/maintainer/': 'README.md CHANNELS.md key.cjs runtime-files.json pack.cjs deliver.cjs',
    'auto/native/': ('README.md components.md portable.md components.rs admin.rs migration.rs quietshift.rs verification.rs '
                     'quietshift.go quietshift_windows.go components.go crosscheck.go transfer.go transaction.go '
                     'files_unix.go files_windows.go machine.go slots.go acl/acl_windows.go acl/process_windows.go '
                     'examples/portable.json examples/adapter.json examples/verify.go'),
    'node/': 'README.md bin.cjs index.cjs index.d.ts owner.cjs package.json wire.cjs',
    'tests/': 'node.test.cjs',
    'examples/': 'stream.mjs stream-host.mjs stream-scenario.mjs',
    'examples/quickstart/': 'README.md run.cjs main.py edition.py v2/edition.py',
    'auto/': 'README.md VALIDATION.md demo.py deps.py release.py shortcut.py',
    'auto/demo/': 'Cargo.toml Cargo.lock build.rs src/main.rs icon.ico tauri.conf.json launcher.rs run.cjs v2.js',
    'auto/demo/ui/': 'index.html note.css sea.svg note.js edition.js',
    'auto/evidence/': 'diagnostics.png note1.png note2.png success.json rollback.json pipeline.json sdk.json clock.json sdk-clock.json components.json',
    'auto/tests/': ('auto.test.cjs tools.test.cjs diagnostics.test.cjs prompt.cjs prompt.py notes.cjs other.cjs pipeline.cjs '
                    'pipeline.py window.py exe.py dual.cjs sdk.test.cjs sdk-fixture.cjs sdk_audit.py native.py clock.test.cjs '
                    'sdk-clock.test.cjs doctor.test.cjs components.test.cjs component-windows.cjs components-native.py '
                    'components_audit.py gate_test.go windeck.py airpane.py vectors.cjs conformance.py compatibility.cjs '
                    'portable.cjs portable-native.py portable_test.go acl_windows_test.go lock_windows_test.go'),
    'integration/tests/': 'isolate.py customer.py native.py bytes.js lines.js driver.js',
    'integration/leaf/': 'package.json main.cjs index.html editor.js paper.css vendor/markdown-it.umd.min.js vendor/LICENSE',
    'platforms/': 'example/paper.py tests/probe.py',
    'dist/': RC+' '+ADAPTER+'.crate',
}


def exact(folder, expected):
    items = set()
    for file in folder.rglob('*'):
        need(not file.is_symlink() and file.resolve() == file.absolute(), 'Unexpected link '+str(file))
        if not file.is_dir():
            items.add(file.relative_to(folder).as_posix())
    need(items == set(expected), f'Unexpected files at {folder} {items ^ set(expected)}')


def toolkit():
    result = {name: read(KIT/name) for name in KIT_FILES.split()}
    need(json.loads(result['package.json'])['version'] == VERSION, 'SDK version')
    need(read(ROOT/'LICENSE') == result['LICENSE'], 'License')
    for name in TOOLS:
        result['tools/'+name] = read(KIT/'tools'/name)
    for name in RUNTIME_AUTO:
        result['sdk/auto/'+name] = read(KIT/'sdk/auto'/name)
    for name in BOOTSTRAP:
        result['bootstrap/'+name] = read(KIT/'bootstrap'/name)
    for name in COMPONENTS:
        result['components/'+name] = read(KIT/'components'/name)
    for name in DIAGNOSTICS:
        result['diagnostics/'+name] = read(KIT/'diagnostics'/name)
    for name, value in files().items():
        result['sdk/'+name] = read(KIT/'sdk'/name)
        need(value == result['sdk/'+name], name)
    exact(KIT, result)
    return result


def standalone(kit):
    # Only the standalone ZIP needs its own offline copies. The source tree
    # already has auto/native and must keep a single source of truth.
    rules = json.loads(kit['tools/files.json'])
    files = {name for name in SOURCES['auto/native/'].split()
             if name.endswith(('.go', '.rs')) and not name.startswith('examples/')}
    need(sorted(files) == rules['native'], 'Adapter inventory')
    adapters = {name: read(HERE/'native'/name) for name in files}
    need({n: sha(raw) for n, raw in adapters.items()} == rules['nativeSha256'], 'Adapter hashes')
    return {**kit, **{'native/'+n: raw for n, raw in adapters.items()}}


def sources(kit):
    result = {'auto/quietshift-auto/'+k: v for k, v in kit.items()}
    for prefix, names in SOURCES.items():
        for name in names.split():
            result[prefix+name] = read(ROOT/prefix/name)
    need(sha(result['dist/'+ADAPTER+'.crate']) ==
         'b283381d55c930933fc087254d00b6b0f34aaf9d79a1408138a66750c781636a', 'Adapter')
    return result


def original_rc2(runner):
    # Identify the exact pre-GitHub demo, never other changes to run.cjs.
    return sha(runner) == (
        'a1646c125e991d602ea4f921e02080c4fb2b47b1e912fc7cb4adf7b1535e8c54')


def portable(app, kit):
    result = {k: read(app/k) for k in PIN}
    for name, digest in PIN.items():
        need(sha(result[name]) == digest, 'Pinned runtime '+name)
    result['licenses/QuietShift.txt'] = kit['LICENSE']
    runner = read(app/'run.cjs')
    result['run.cjs'] = runner if original_rc2(runner) else read(HERE/'demo/run.cjs')
    runtime = {'start.cjs', 'common.cjs', 'LICENSE'}
    if 'runtime.cjs' in kit:
        runtime.update({'runtime.cjs', 'native.cjs', 'package.json'})
    for k, v in kit.items():
        if k.startswith(('sdk/', 'diagnostics/', 'bootstrap/')) or k in runtime:
            result['editor/'+k] = v
    for k, v in result.items():
        need(read(app/k) == v, k)
    config = 'editor/quietshift.auto.json'
    result[config] = read(app/config)
    info = json.loads(result[config])
    key = load_pem_public_key(info.pop('publicKey').encode())
    need(isinstance(key, Ed25519PublicKey), 'Wrong signing key')
    need(info == dict(format='quietshift/auto/1', id='app.quietshift.notes', kind='tauri',
                      mode='standard', target='win32-x64', repository=None, url='https://demo.invalid/latest.qsu'),
         'Wrong client')
    groups = []
    for number, (manifest, folder) in enumerate((('editor/base.qsu', 'editor/base.qsapp.blocks'),
                                                 ('release/latest.qsu', 'release/blocks')), 1):
        result[manifest] = raw = read(app/manifest)
        key.verify(raw[:64], raw[64:])
        magic, app_id, version, body = raw[64:].split(b'\n', 3)
        serial = number*10**12 + 1
        need((magic, app_id, version) == (b'quietshift/1', b'app.quietshift.notes', str(serial).encode()), 'Serial')
        if number == 1:
            result['editor/base.qsapp'] = read(app/'editor/base.qsapp')
            need(body == result['editor/base.qsapp'], 'Base application')
        doc = json.loads(body)
        ((entry, file),) = doc.pop('entries')
        need(doc == dict(format='quietshift/native/1', version=serial, origin=serial, framework='tauri',
                         entry='notes.exe', os='win32', arch='x64') and entry == 'notes.exe', 'Launch policy')
        chunks = []
        group = {}
        for size, digest in file['blocks']:
            need(re.fullmatch('[0-9a-f]{64}', digest) and 0 < size <= 1048576, 'Block reference')
            name = folder+'/'+digest+'.qsb'
            result[name] = chunk = read(app/name)
            need(sha(chunk) == digest and len(chunk) == size, name)
            chunks.append(chunk)
            group[digest] = size
        exe = b''.join(chunks)
        need(sha(exe) == file['sha256'] == HOSTS[number-1] and len(exe) == file['size'], 'Host image')
        header = int.from_bytes(exe[60:64], 'little')
        need(exe[:2] == b'MZ' and exe[header:header+6] == b'PE\0\0\x64\x86', 'Expected Windows x64')
        groups.append(group)
    exact(app, result)
    common = sum(n for h, n in groups[1].items() if h in groups[0])
    need(common == 273918 and sum(groups[1].values()) - common == 7326210, 'Incremental payload')
    return result


def receipt():
    def load(name):
        return json.loads(read(HERE/'evidence'/(name+'.json')))

    def windows(r):
        a, b = r['before'], r['after']
        need(a['rect'] == b['rect'] and a['hwnd'] != b['hwnd'] and a['pid'] != b['pid'] and
             all(x['active'] and x['focus'] and x['visible'] for x in (a, b)), 'Desktop state')
        events = r['events']
        need([e['at'] for e in events] == sorted(e['at'] for e in events), 'Event order')
        return events

    for name in ('success', 'rollback'):
        r = load(name)
        events = windows(r)
        a, b, c = r['old'], r['handover'], r['final']
        ok = name == 'success'
        need(a['state'] == b['state'] and a['state']['end'] == len(a['state']['text']) == 25 and
             c['state']['text'] == a['state']['text']+'好。' and c['state']['end'] == c['state']['start'] == 27,
             'Editor contents')
        need(a['version']=='1.0' and not a['extra'] and b['version']=='2.0' and b['extra'].startswith('25 字')
             and c['version']==('2.0' if ok else '1.0') and all(x['focus'] and x['active'] for x in (a,b,c)),
             'Actual feature')
        need([e['release'] for e in events if 'release' in e] ==
             ['queued','selected','activated' if ok else 'quarantined'], 'Trial decision')
        phases = [e for e in events if 'phase' in e]
        expect = ['idle','preparing','waiting','switching','observing']
        if not ok:
            expect.append('recovering')
        need([e['phase'] for e in phases] == expect+['idle','closed'], 'Activity gate')
        need(phases[0]['pid'] == r['before']['pid'] and phases[4]['pid'] == r['after']['pid'] and
             phases[-2]['pid']==r['after' if ok else 'before']['pid'], 'Active process')
    r = load('pipeline')
    events = windows(r)
    need([e['tag'] for e in events if e.get('status')=='published'] == ['v1.0.0','v2.0.0'], 'Releases')
    need([e['pid'] for e in events if 'pid' in e] == [r[k]['pid'] for k in ('before','after','cold')], 'Processes')
    need(r['typed']==r['restored'] and r['typed']['text'].endswith('风很轻。今晚出发。') and
         r['cold']['version']=='2.0', 'Restart')
    calls = r['calls']
    index = next(i for i, q in enumerate(calls) if q['kind']=='corrupted')
    need(any(e.get('error')=='Invalid bundle signature' for e in events)
         and not any(q['kind']=='resource' for q in calls[:index+2])
         and calls[index+1]['kind']=='manifest' and calls[index+1]['status']==200
         and any(q['status']==304 for q in calls), 'Transport')
    resources = [q['size'] for q in calls if q['kind']=='resource']
    transfer, = [e['stats'] for e in events if 'stats' in e]
    need(transfer['downloadedBytes'] == sum(resources) == 7326210 and transfer['requests']==len(resources)==16
         and transfer['reusedBytes']==273918 and transfer['verifiedBytes']==7600128, 'HTTPS totals')
    need([e['event'] for e in events if 'event' in e]==['queued','selected','activated','offline'], 'Cold boot')
    print('PASS input, rollback and Git/HTTPS receipts')


def archive(out, label, prefix, items, create):
    dest = out/(STEM+'-'+label+'.zip')
    if create:
        with ZipFile(dest, 'x') as z:
            for name, value in sorted(items.items()):
                header = ZipInfo(prefix+'/'+name, (2026, 1, 1, 0, 0, 0))
                header.create_system = 3
                header.external_attr = 0o100644 << 16
                z.writestr(header, value, compress_type=ZIP_DEFLATED, compresslevel=7)
    with ZipFile(dest) as z:
        need(z.namelist() == [prefix+'/'+name for name in sorted(items)], 'ZIP entries '+label)
        for name, value in items.items():
            need(z.read(prefix+'/'+name) == value, name)
    print('PASS', label, len(items), 'files')
    return dest.name


def prior(app):
    if original_rc2(read(app/'run.cjs')):
        return 2
    if not (app/'editor/bootstrap').exists():
        return 3
    if not (app/'editor/bootstrap/clock.cjs').exists():
        return 4
    if not (app/'editor/bootstrap/sdk-clock.cjs').exists():
        return 5
    version = json.loads(read(app/'editor/package.json')).get('version')
    if version == '1.1.0':
        return 'portable'
    if version == '1.0.0':
        return {
            'ccc1f7fbc04447d617c73aacaecabbfa879d788799ab1c51f48035d6b01e53d9': 'stable',
            'a04db9e5238ec2751480465e305c7cb941f08ac6d6d10552a0446159515bba96': 'native',
        }.get(sha(read(app/'editor/quietshift.auto.json')))
    for n in (6, 7):
        if version == f'1.0.0-rc.{n}':
            return n
    return None


def verify_prior(out, app, number):
    # Identify installers only by exact archived bytes, never just a version flag.
    label = {'portable': '1.1.0', 'stable': '1.0.0', 'native': '1.0.0+native.1'}.get(number, f'1.0.0-rc.{number}')
    stem = 'quietshift-auto-'+label
    # Pin prior kits independently of the current installation code.
    hashes = {
        'kit': '2a8bb5012bf3281a57a90e180b4206ddc3d63db428bf302346eeb7a5f3bf4fa2',
        'source': '2e62802e0faf60dae9e9cd6012d55cc5b8fadd2cd2796ce9113003b33437c650',
        'win-x64': '2231bc8df830b00b1f217453748a90b8dc6fc4308ea15b671ea8a0fa6896a1e4',
    } if number == 'portable' else {
        'kit': '87b4b1ba2f63aebbadee38207c95a17e6a1d4e5186c2570e541f467f2cf24ee4',
        'source': 'f83cb738c6ce69b92349d7b6029c825ee0bb5a4dff306e60a3c1a40e85172ee4',
        'win-x64': '3eea687a6a017f0bffac43c2a213cf45b7eb87c3d92d617f1981646cc6194835',
    } if number == 'native' else {
        'kit': '0ab380951f3696455b65e89821299a6757906adbcd6d96a030eb21a43db7beb2',
        'source': '3c7f46ebef721352eefa5918084c4d26f59b37eea811d3614bd26f95117ef02e',
        'win-x64': '82545bb84a771ab98f6e41c90e26250ba0ef859aa20f5d4c643219cf37c6b601',
    } if number == 'stable' else {
        'kit': '0e00bb5ab4640cd905180ec07ea966bdd0aff78b957f1043fb0eaa8af9bb1e2d',
        'source': 'fe0629e9d58f3efbfb4647393f0ce0742a8279937a5be34f35e21c162b9a896c',
        'win-x64': 'fed26b63012accd99a5796b8429cd843543f46a476f032f6adb5f0e88f77bac0',
    } if number == 7 else {
        'kit': '36bbe7bb60bb27b86e1740bdebd411c069eadec10a4a33b007e99e66fcabf1c8',
        'source': 'b6d744c326a9e0c657ac7104ec6d27401b79aa03334478cdb0d0483cb3a12be8',
        'win-x64': '9aabfd99d1e5c19480db0107eac1eb26d0fbe4911568ebc03894b20a050e04f5',
    } if number == 6 else {
        'kit': 'c39b741f04afc19f5dfdb04b9fdc3c1e944b1df7f036e4d95835d6f2731a81db',
        'source': '6a86c058e7da999094b4b34abce770a798422e6d19f0f0042c79060b4aa0db4d',
        'win-x64': '141fbb00c9a94a76985b8c58fc18d1c9e5cefef8a5c75dda232ac2b04b64e004',
    } if number == 5 else {
        'kit': 'd016f8fc2b9dc561ff4ba035705c1230dc13f5d683ee1a569ab727942c8a6ab8',
        'source': 'f0491777d6e397c25654f0b6ade6d1ca9d2a048929b66084d44d710bd78c8fc2',
        'win-x64': '5885a9f4497cf34e152801cfaaf88b0829c611b14e51fda25b681659b764388b',
    } if number == 4 else {
        'kit': '9497786ab0dffaeb49497263fe65cc45893c1476c9dd1f10550028db7bbf39b3',
        'source': '8cb0979944b041e1754620e96d2bf30f57de09ab8c27bbdf2a5dc25996f7ce47',
        'win-x64': '043d8a70c64a1f067cbbbdd09494d66d4047bd0f851d6106a0e9006c4c803138',
    } if number == 2 else {
        'kit': '2bd53e8cdc06c720f0d0c21b12799475a61dc94d36db4783ca49e825c053837a',
        'source': '8dc91fb412c01c13e25e639001c5c839dc87df3ccbf0977d520fd68d261bc67b',
        'win-x64': 'b1cc4ea477ac9106adc898a35181bacc6fb0a45c0b08f18311e84d4f849c2af8',
    }
    sums = ''
    for label, digest in hashes.items():
        name = f'{stem}-{label}.zip'
        need(sha(read(out/name)) == digest, 'Original '+name)
        sums += digest+'  '+name+'\n'
    need(read(out/('SHA256SUMS-'+stem.removeprefix('quietshift-')+'.txt')) == sums.encode(), 'Old checksum list')
    with ZipFile(BytesIO(read(out/(stem+'-kit.zip')))) as z:
        kit = {k.removeprefix('quietshift-auto/'): z.read(k) for k in z.namelist()}
    items = portable(app, kit)
    with ZipFile(out/(stem+'-win-x64.zip')) as z:
        need(set(z.namelist()) == {APP+'/'+k for k in items}, 'Old installed file list')
        for k, value in items.items():
            need(z.read(APP+'/'+k) == value, 'Old installed file '+k)
    print(f'PASS original {stem} kit, source, Windows ZIP and installation')


def release(out, app, create):
    out.mkdir(exist_ok=True, parents=True)
    receipt()
    if number := prior(app):
        need(not create, 'Use a fresh demo build to archive a new version')
        return verify_prior(out, app, number)
    for script in ('sdk_audit.py', 'components_audit.py'):
        subprocess.run([sys.executable, '-B', '-X', 'utf8', HERE/'tests'/script], check=True)
    kit = toolkit()
    source = sources(kit)
    demo = portable(app, kit)
    release_files = [('kit', KIT.name, standalone(kit)), ('source', 'QuietShift', source),
                     ('win-x64', APP, demo)]
    with TemporaryDirectory(prefix='qs-release-', dir=out) as tmp:
        check = Path(tmp) if create else out
        names = [archive(check, label, prefix, items, create) for label, prefix, items in release_files]
        sums = ''.join(sha(read(check/name))+'  '+name+'\n' for name in names).encode()
        if create:
            (check/SUMS).write_bytes(sums)
            for name in names+[SUMS]:
                dest = out/name
                if dest.exists():
                    need(read(dest) == read(check/name), 'Release exists with different bytes '+name)
            for name in names+[SUMS]:
                if not (out/name).exists():
                    (check/name).rename(out/name)
        need(read(out/SUMS)==sums, 'Checksum list')
        print('PASS', SUMS)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('operation', choices=('archive','verify','inspect'))
    parser.add_argument('--out', type=Path, default=DIST)
    parser.add_argument('--app', type=Path, default=DIST/APP)
    args = parser.parse_args()
    if args.operation=='inspect':
        receipt()
        if number := prior(args.app):
            verify_prior(args.out.resolve(), args.app.resolve(), number)
        else:
            print('PASS signed application',len(portable(args.app.resolve(),toolkit())))
    else:
        release(args.out.resolve(),args.app.resolve(),args.operation=='archive')
