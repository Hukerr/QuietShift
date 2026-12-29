import { openDesktop, inspect, protocol, Desktop, DesktopPhase } from 'quietshift-desktop';
import { spawn } from 'node:child_process';

type Note = { text: string };
type Bounds = { x: number };

async function useDesktop() {
  const release = await inspect('new.exe');
  const digest: string = release.sha256;
  const wire: 'quietshift/desktop/1' = protocol;
  const app: Desktop<Note, Bounds> = await openDesktop<Note, Bounds>({
    id: 'notes', publicKey: ['key'], source: 'local.qsu', cacheDir: 'cache', baseFile: 'notes.exe',
    initial: { state: { text: '' }, bounds: null },
    onPhase: s => console.log(s.updater?.confirmedVersion, s.phase),
    launch: ({ file, folder }) => spawn(file, [], { cwd: folder, stdio: ['pipe', 'pipe', 'inherit'] }),
  });
  const phase: DesktopPhase = app.status().phase;
  const text: string | undefined = app.checkpoint()?.state.text;
  const version: number = (await app.job<{ text: string }>({ op: 'read' })).version;
  const change: 'activated' | 'unchanged' = await app.check({ signal: new AbortController().signal });
  // @ts-expect-error a version string cannot cancel a check
  await app.check({ signal: 'latest' });
  // @ts-expect-error the status is immutable
  app.status().version = 4;
  await app.close();
  return { phase, digest, wire, text, version, change };
}
