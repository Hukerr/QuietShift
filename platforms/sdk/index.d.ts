import type { TaskClient, ChannelStatus, ReleaseEvent } from 'quietshift';
import type { Checkpoint, Desktop, DesktopStatus } from './desktop/index';
export type { Checkpoint, DesktopStatus } from './desktop/index';
export type Framework = 'python' | 'tauri';
export interface Bounds {
  frame: [number, number, number, number, number];
  x: number; y: number; width: number; height: number;
}
export interface TransferProgress {
  readonly phase: 'starting' | 'receiving' | 'verified' | 'interrupted';
  readonly version: number;
  readonly offline: boolean;
  readonly manifestBytes: number;
  readonly totalBytes: number;
  readonly verifiedBytes: number;
  readonly reusedBytes: number;
  readonly resumedBytes: number;
  readonly downloadedBytes: number;
  readonly localBytes: number;
  readonly requests: number;
}
export interface NativeHost {
  readonly version: number;
  readonly origin: number;
  readonly pid?: number;
  readonly framework: Framework;
}
export interface Options<S> {
  python?: string;
  checkInterval?: number;
  idleTime?: number;
  quietMs?: number;
  observeMs?: number;
  timeoutMs?: number;
  jobTimeoutMs?: number;
  initial?: Checkpoint<S, Bounds> | null;
  tasks?: { service: TaskClient; types: readonly string[]; allowSubmit?: boolean; allowCancel?: boolean };
  onHost?(host: NativeHost): void;
  onPhase?(status: DesktopStatus): void;
  onProgress?(progress: TransferProgress): void;
  onRelease?(event: ReleaseEvent): void;
  onError?(error: unknown): void;
}
export interface Native<S> extends Pick<Desktop<S, Bounds>, 'checkpoint'|'job'|'close'> {
  check(): Promise<number | null>;
  status(): DesktopStatus & { readonly channel: ChannelStatus; readonly transfer: TransferProgress | null };
}
export function openNative<S = unknown>(options: Options<S> & {
  appId: string; version?: number; baseFile: string; cacheDir: string; updateUrl: string;
  publicKey: string | readonly string[]; frameworks: readonly Framework[];
}): Promise<Native<S>>;
export function openProject<S = unknown>(options?: Options<S> & {
  root?: string; cacheDir?: string;
}): Promise<Native<S>>;
export function packApp(options: {
  root?: string; version: number; framework: Framework; entry: string;
  files?: readonly string[]; blockDir: string; seedDir?: string;
}): Buffer;
