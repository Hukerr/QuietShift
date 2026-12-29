import { openTasks, type TaskHandler, openReleaseChannel, openUpdater, type ReleaseEvent } from 'quietshift';
import { QuietShift, packApp, openDesktop, type StateBridge, type DesktopOptions } from 'quietshift-electron';

type Note = { text: string };
const bridge: StateBridge = window.quietshift!;
declare const options: DesktopOptions;
declare const pub: string;
bridge.registerState<Note, number, string>({
  capture() { return { text: '' }; },
  restore(s) { return s.text.length < 30; },
  isBusy: () => false,
  async onActive(active) {
    if (!active || !bridge.tasks) return;
    const [summary] = await bridge.tasks.list();
    if (summary) console.log((await bridge.tasks.read<number>(summary.key)).events[0]?.data.toFixed());
  },
  async healthCheck() { return true; },
  async onJob(value) { return value.toFixed(1); },
});
const handler: TaskHandler<{ amount: number }, number, string> = async ({ amount }, { signal, emit }) => {
  signal.throwIfAborted();
  emit(amount);
  return 'done';
};
const service = openTasks({ directory: 'private', worker: 'worker.cjs', concurrency: 2 });
const app = new QuietShift<Note>({
  tasks: { service, types: ['export'], allowSubmit: true, allowCancel: true },
  appId: 'a', publicKey: pub, version: 1, electron: 'electron', baseFile: '1.qsapp',
  cacheDir: 'private', updateUrl: 'https://example.org/app.qsu', autoRollback: true,
  onProgress(p) { console.log(p.phase, p.verifiedBytes, p.totalBytes, p.resumedBytes, p.downloadedBytes); },
  onRelease(e: ReleaseEvent) { if (e.type === 'superseded') console.log(e.by); },
});
async function check() {
  await app.start();
  const serial: number | null = await app.check();
  console.log(serial, app.status()?.transfer?.reusedBytes, app.checkpoint()?.state.text, (await app.job<number>({})).result);
  await app.close();
  service.submit({ key: 'once', type: 'export', input: { amount: 1 } });
  for await (const page of service.watch<number, string>('once')) {
    console.log(page.next, page.task.result?.toUpperCase(), page.events[0]?.data.toFixed());
  }
  console.log(service.list(1, ['export'])[0]?.state);
  service.redact('once');
  service.close();
  void handler;
  const channel = await openReleaseChannel({ ...options, async stageRelease(bytes, ctx) {
    if (!ctx.offline) { await ctx.begin(); await ctx.probe(true); }
    console.log(bytes.length, ctx.version);
  } }, controlled => openDesktop({ ...options, ...controlled }));
  await channel.target.job({ op: 'one' });
  await channel.close();
}
void [check, packApp, openUpdater];
