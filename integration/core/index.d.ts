export * from './engine/index';

export interface ReleaseTarget {
  status(): { readonly closed: boolean; readonly failed: boolean;
    readonly updater: { readonly highestVersion: number; readonly pauseReason: string | null } | null };
  check(options: { signal: AbortSignal }): Promise<'unchanged' | 'activated'>;
  close(): Promise<void>;
}
export type ReleaseEvent =
  | { type: 'queued'; version: number; offline: boolean }
  | { type: 'superseded'; version: number; by: number }
  | { type: 'selected' | 'activated' | 'quarantined'; version: number };
/** Authenticated release staging, run before the candidate enters the activation queue. */
export type StageContext = {
  readonly version: number;
  readonly signal: AbortSignal;
  readonly source: string;
  readonly cacheDir: string;
  readonly timeoutMs: number;
} & ({ readonly offline: true } | {
  readonly offline: false;
  /** Persist a reservation before the first network or disk write. */
  begin(): Promise<void>;
  /** Check for supersession between blocks and at completion (final = true). */
  probe(final?: boolean): Promise<void>;
  retained(): Promise<readonly { readonly version: number; readonly body: Buffer }[]>;
});
export interface ChannelOptions {
  id: string;
  publicKey: string | readonly string[];
  source: string;
  cacheDir: string;
  intervalMs?: number;
  quietMs?: number;
  timeoutMs?: number;
  stageRelease?(body: Buffer, context: StageContext): Promise<void>;
  onRelease?(event: ReleaseEvent): void;
  onError?(error: unknown): void;
}
export interface ChannelStatus {
  readonly highestVersion: number;
  readonly queuedVersion: number | null;
  readonly attemptingVersion: number | null;
  readonly checking: boolean;
  readonly failures: number;
  readonly closed: boolean;
}
export interface ReleaseChannel<T extends ReleaseTarget> {
  readonly target: T;
  status(): ChannelStatus;
  /** Fetch and queue. Activation runs separately, including while a GUI is busy. */
  check(): Promise<number | null>;
  close(): Promise<void>;
}
export function openReleaseChannel<T extends ReleaseTarget>(
  options: ChannelOptions,
  openTarget: (controlled: Pick<ChannelOptions,'id'|'publicKey'|'source'|'cacheDir'> & { intervalMs: 0 }) => Promise<T>
): Promise<ReleaseChannel<T>>;

/** All data crosses a JSON boundary. Keep large files outside the event log. */
export type TaskState = 'queued' | 'running' | 'cancelling' | 'completed' | 'cancelled' | 'failed' | 'interrupted';
export interface TaskRequest<I = unknown> {
  key: string;
  type: string;
  input: I;
}
export interface TaskSummary {
  key: string;
  type: string;
  state: TaskState;
  seq: number;
  workerPid: number | null;
  createdAt: number;
  updatedAt: number;
  error: string | null;
  redacted: boolean;
}
export interface TaskRecord<R = unknown> extends TaskSummary {
  result: R | null;
}
export interface TaskPage<E = unknown, R = unknown> {
  task: TaskRecord<R>;
  events: { seq: number; data: E }[];
  next: number;
  done: boolean;
}
export interface TaskContext<E = unknown> {
  readonly key: string;
  readonly type: string;
  readonly signal: AbortSignal;
  emit(event: E): number;
}
export type TaskHandler<I = unknown, E = unknown, R = unknown> =
  (input: I, context: TaskContext<E>) => R | Promise<R>;
export interface TaskClient {
  submit<R = unknown>(request: TaskRequest): { created: boolean; task: TaskRecord<R> };
  get<R = unknown>(key: string): TaskRecord<R> | null;
  list(limit?: number, types?: readonly string[]): TaskSummary[];
  cancel<R = unknown>(key: string): TaskRecord<R>;
  read<E = unknown, R = unknown>(key: string, after?: number, limit?: number): TaskPage<E, R>;
  watch<E = unknown, R = unknown>(key: string, options?: {
    after?: number; signal?: AbortSignal; pollMs?: number;
  }): AsyncGenerator<TaskPage<E, R>, void, unknown>;
  /** Remove events, error and result. The key remains reserved. */
  redact(key: string): void;
  /** Detach this client. Existing work continues in the independent Node process. */
  close(): void;
}
/** Requires Node 22.13+ (23.4+ on the Node 23 branch). Use a private, per-app directory. */
export function openTasks(options: {
  directory: string;
  worker: string;
  concurrency?: number;
}): TaskClient;
