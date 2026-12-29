import type { ChannelStatus, ReleaseEvent, TaskClient, TaskPage, TaskRequest, TaskRecord, TaskSummary } from 'quietshift';
import type { DesktopStatus, Checkpoint } from './desktop/index';
export { openDesktop } from './desktop/index';
export type { Desktop, DesktopOptions, DesktopStatus, Checkpoint } from './desktop/index';

export interface WindowBounds {
  x: number; y: number; width: number; height: number; maximized: boolean;
}
export interface ImageOptions {
  root?: string;
  main: string;
  page?: string;
  files: readonly string[];
  hooks: string;
  version: number;
  /** Direct packApp defaults to inline. Generated projects choose auto. */
  transfer?: 'inline' | 'auto' | 'blocks';
  /** Destination for content-addressed objects. Required for block images. */
  blockDir?: string;
  /** Optional read-only objects already present with the shipped base. */
  seedDir?: string;
}
export function packApp(options: ImageOptions): Buffer;
export interface StateHooks<S, Job = unknown, Result = unknown> {
  capture(): S;
  restore(state: S): void | boolean | Promise<void | boolean>;
  isBusy?(): boolean;
  healthCheck?(): boolean | Promise<boolean>;
  /** Called on engagement and detachment. Exceptions are reported in the renderer. */
  onActive?(active: boolean): void | Promise<void>;
  onJob?(input: Job): Result | Promise<Result>;
}
export interface TaskBridge {
  list(limit?: number): Promise<TaskSummary[]>;
  get<R = unknown>(key: string): Promise<TaskRecord<R> | null>;
  submit<R = unknown>(request: TaskRequest): Promise<{ created: boolean; task: TaskRecord<R> }>;
  read<E = unknown, R = unknown>(key: string, after?: number, limit?: number): Promise<TaskPage<E, R>>;
  cancel<R = unknown>(key: string): Promise<TaskRecord<R>>;
}
export interface StateBridge {
  readonly tasks?: TaskBridge;
  registerState<S, J = unknown, R = unknown>(hooks: StateHooks<S, J, R>): void;
  changed(): void;
}
declare global {
  interface Window {
    readonly quietshift?: StateBridge;
  }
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
export interface QuietShiftOptions<S = unknown> {
  appId: string;
  version?: number;
  baseFile: string;
  updateUrl: string;
  publicKey: string | readonly string[];
  cacheDir: string;
  electron: string;
  autoCheck?: boolean;
  autoRollback?: true;
  checkInterval?: number;
  idleTime?: number;
  quietMs?: number;
  observeMs?: number;
  timeoutMs?: number;
  jobTimeoutMs?: number;
  /** Opt-in, per-type access for the active renderer. Both writes default to disabled. */
  tasks?: { service: TaskClient; types: readonly string[]; allowSubmit?: boolean; allowCancel?: boolean };
  initial?: Checkpoint<S, WindowBounds> | null;
  onRelease?(event: ReleaseEvent): void;
  onProgress?(event: TransferProgress): void;
  onError?(error: unknown): void;
  onPhase?(status: DesktopStatus): void;
}
export class QuietShift<S = unknown> {
  constructor(options: QuietShiftOptions<S>);
  start(): Promise<this>;
  check(): Promise<number | null>;
  job<Result = unknown>(input: unknown): Promise<{version: number; pid: number; result: Result}>;
  checkpoint(): Checkpoint<S, WindowBounds> | null;
  status(): (DesktopStatus & { readonly channel: ChannelStatus; readonly transfer: TransferProgress | null }) | null;
  close(): Promise<void>;
}
