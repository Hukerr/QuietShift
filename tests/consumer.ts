// Compile against the installed package with --strict. This file is never run.
import { openUpdater, type ShiftResult, type Updater, type UpdaterStatus } from 'quietshift';

interface Rules { price: number }

export async function consume(key: string, source: string): Promise<number[]> {
  const rules: Updater<Rules> = await openUpdater({
    id: 'typecheck.v1', cacheDir: './cache', publicKey: [key] as const, source,
    fallback: { price: 80 }, baseVersion: 1, mode: 'live', timeoutMs: 1500, intervalMs: 0,
    requireConfirmation: true, maxInstances: 2,
    async prepare(bytes, version) { return { price: bytes.byteLength + version }; },
    async dispose(old, version) { void (old.price + version); },
    onError(error) { if (error instanceof Error) void error.message; },
  });
  try {
    const outcome: ShiftResult = await rules.check();
    const snapshot: UpdaterStatus = rules.status();
    const reason: 'trial' | 'capacity' | null = snapshot.pauseReason;
    if (reason === 'trial' && snapshot.trialVersion !== null && outcome === 'activated') {
      if (await rules.run(({ price }) => price >= 0)) await rules.confirm(snapshot.trialVersion);
      else await rules.rollback(snapshot.trialVersion);
    }
    const costs: number[] = [];
    for await (const item of rules.stream(async function* ({ price }, version) {
      yield { cost: price * 2, version };
    })) costs.push(item.cost);
    for await (const price of rules.stream(rule => [rule.price])) costs.push(price);
    for await (const price of rules.stream(rule => [Promise.resolve(rule.price)])) costs.push(price);
    // @ts-expect-error Status snapshots cannot be edited.
    snapshot.version = 99;
    // @ts-expect-error A decision must name a particular release.
    await rules.confirm();
    return costs;
  } finally { await rules.close(); }
}
