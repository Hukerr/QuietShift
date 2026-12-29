import type { ChildProcess } from 'node:child_process';
import type { UpdaterStatus, openUpdater } from 'quietshift';

export type DesktopPhase = 'starting' | 'idle' | 'preparing' | 'waiting' | 'switching'
  | 'observing' | 'recovering' | 'failed' | 'closed';

export interface Checkpoint<State, Bounds> {
  state: State;
  bounds: Bounds | null;
}

export interface DesktopStatus {
  readonly version: number | null;
  readonly pid: number | null;
  readonly phase: DesktopPhase;
  readonly closed: boolean;
  readonly failed: boolean;
  readonly updater: UpdaterStatus | null;
}

export interface DesktopOptions<State = unknown, Bounds = unknown> {
  openUpdater?: typeof openUpdater;
  id: string;
  publicKey: string | readonly string[];
  source: string;
  cacheDir: string;
  baseFile: string;
  baseVersion?: number;
  extension?: string;
  /** Select signed image references instead of inline host images. */
  assetDir?: string;
  maxBytes?: number;
  initial?: Checkpoint<State, Bounds> | null;
  intervalMs?: number;
  timeoutMs?: number;
  jobTimeoutMs?: number;
  observeMs?: number;
  idlePollMs?: number;
  launch: (host: {file: string; folder: string; version: number}) => ChildProcess;
  onEvent?: (name: string, data: unknown, version: number) => void;
  onPhase?: (status: DesktopStatus) => void;
  onError?: (reason: unknown) => void;
}

export interface Desktop<State = unknown, Bounds = unknown> {
  /** Only the initiating caller can withdraw a hidden, unconfirmed candidate. */
  check(options?: { signal?: AbortSignal }): Promise<'unchanged' | 'activated'>;
  job<Result = unknown>(data: unknown): Promise<{ version: number; pid: number; result: Result }>;
  status(): DesktopStatus;
  checkpoint(): Checkpoint<State, Bounds> | null;
  close(): Promise<void>;
}

export function openDesktop<State = unknown, Bounds = unknown>(
  options: DesktopOptions<State, Bounds>
): Promise<Desktop<State, Bounds>>;
export function inspect(file: string): Promise<{format: 'quietshift/image/1'; size: number; sha256: string}>;
export const protocol: 'quietshift/desktop/1';
