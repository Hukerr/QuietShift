import type { TaskSummary, TaskRecord, TaskRequest, TaskPage } from 'quietshift';

export interface StateHooks<S, J = unknown, R = unknown> {
  capture(): S;
  restore(state: S): boolean | void | Promise<boolean | void>;
  isBusy?(): boolean;
  healthCheck?(): boolean | Promise<boolean>;
  onActive?(active: boolean): void;
  onJob?(input: J): R | Promise<R>;
}

export interface Tasks {
  list(limit?: number): Promise<TaskSummary[]>;
  get<R = unknown>(key: string): Promise<TaskRecord<R> | null>;
  read<E = unknown, R = unknown>(key: string, after?: number, limit?: number): Promise<TaskPage<E,R>>;
  submit<R = unknown>(request: TaskRequest): Promise<{created: boolean; task: TaskRecord<R>}>;
  cancel<R = unknown>(key: string): Promise<TaskRecord<R>>;
}

export interface TauriAdapter {
  readonly version?: number;
  readonly origin?: number;
  readonly tasks?: Tasks;
  readonly active: boolean;
  registerState<S,J = unknown,R = unknown>(hooks: StateHooks<S,J,R>): Promise<void>;
  changed(): void;
}

declare global {
  interface Window { readonly quietshift: TauriAdapter }
}
