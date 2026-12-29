export type ShiftResult = 'unchanged' | 'activated' | 'staged';
type Awaitable<T> = T | PromiseLike<T>;

export interface UpdaterOptions<T> {
  id: string;
  source: string;
  /** One to four PEM SPKI keys, e.g. during a signing-key rotation. */
  publicKey: string | readonly string[];
  cacheDir: string;
  fallback: T;
  baseVersion?: number;
  mode?: 'live' | 'next-start';
  /** Defaults to one hour. Zero disables polling, including the initial check. */
  intervalMs?: number;
  /** HTTPS timeout in milliseconds. Defaults to 15000. */
  timeoutMs?: number;
  /** Hold the last stable component until confirm(version) or rollback(version). */
  requireConfirmation?: boolean;
  /** Limit simultaneous component instances, including cleanup. Zero (default) or >= 2. */
  maxInstances?: number;
  /** Defaults to UTF-8 JSON parsing. Throw to reject an incompatible release. */
  prepare?: (bytes: Uint8Array, version: number) => Awaitable<T>;
  dispose?: (value: T, version: number) => Awaitable<void>;
  onError?: (error: unknown) => Awaitable<void>;
}

export interface UpdaterStatus {
  readonly version: number;
  readonly stagedVersion: number | null;
  readonly highestVersion: number;
  readonly trialVersion: number | null;
  readonly confirmedVersion: number;
  readonly activeTasks: number;
  readonly retiring: number;
  /** Why a check would currently skip the source. */
  readonly pauseReason: 'trial' | 'capacity' | null;
  readonly lastResult: ShiftResult | 'failed' | null;
  readonly lastCheckedAt: string | null;
  readonly consecutiveFailures: number;
  readonly checking: boolean;
  readonly closed: boolean;
}

export interface Updater<T> {
  readonly version: number;
  readonly stagedVersion: number | null;
  check(): Promise<ShiftResult>;
  /** Return false when the trial has already changed or been resolved. */
  confirm(version: number): Promise<boolean>;
  rollback(version: number): Promise<boolean>;
  run<R>(task: (value: T, version: number) => Awaitable<R>): Promise<R>;
  /** Pin from the first iteration until completion, break, return or error. */
  stream<R>(factory: (value: T, version: number) => Awaitable<Iterable<R> | AsyncIterable<R>>): AsyncGenerator<Awaited<R>, void, unknown>;
  status(): UpdaterStatus;
  /** Call outside tasks and SDK callbacks. Waits for all resource cleanup. */
  close(): Promise<void>;
}

export function openUpdater<T>(options: UpdaterOptions<T>): Promise<Updater<T>>;
