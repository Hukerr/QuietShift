import type { Native, Options, Framework } from 'quietshift-native';
import type { WindowBounds } from 'quietshift-electron';
import type { Checkpoint } from 'quietshift-native';
import type { Bounds } from 'quietshift-native';

export type Kind = Framework | 'electron';
export type Mode = 'standard' | 'assist';
export interface Project {
  id: string;
  kind: Kind;
  mode: Mode;
  files: number;
}
export interface Scan {
  format: 'quietshift/assist/1';
  ready: boolean;
  files: Record<string, string>;
  roots: {module: string; name: string; args: number; initial_focus: string | null; refresh: boolean}[];
  repositories: {module: string; name: string; attribute: string}[];
  findings: {file: string; line: number; level: 'block' | 'review'; code: string; suggestion: string}[];
}
export function scan(folder: string, python?: string): Scan;
export function init(folder: string, options?: {
  id?: string; kind?: Kind | 'assist'; out?: string; python?: string;
  entry?: string; files?: readonly string[];
}): Project & {project: string; review: string};
export function build(folder: string, output: string): Promise<Project & {
  output: string; bytes: number; indexSha256: string;
}>;
export interface Installation {
  id: string;
  kind: Kind;
  mode: Mode;
  base: number;
  report: boolean;
  registered: boolean;
}
export interface Reports {
  pending: number;
  rejected: number;
  lost: number;
  durable: boolean;
  volatile: number;
}
export interface InstallOptions {
  runtime?: string;
  report?: boolean;
  /** Trust a bundled loopback Studio certificate in this dedicated Node process. */
  local?: boolean;
  packages?: string;
  tray?: false | { title?: string; key?: string; secondary?: string; notifications?: boolean };
}
export function provision(profile: string, directory: string, options?: InstallOptions): Promise<Installation>;
export function inspect(directory: string): Promise<Installation & {
  confirmed: number; pending: number; rejected: number;
}>;
export function refresh(directory: string, profile: string): Promise<{
  id: string; publicKeys: number; registered: boolean;
}>;
export interface ClientOptions<S> extends Pick<Options<S>, 'tasks'|'checkInterval'|'observeMs'|'idleTime'|
  'quietMs'|'onHost'|'onPhase'|'onRelease'|'onProgress'|'onError'> {
  local?: boolean;
  initial?: Checkpoint<S, Bounds | WindowBounds> | null;
  onReportError?(error: unknown): void;
}
export interface Client<S> extends Pick<Native<S>, 'status' | 'check' | 'job'> {
  checkpoint(): Checkpoint<S, Bounds | WindowBounds> | null;
  flush(): Promise<Reports | undefined>;
  close(): Promise<Reports | null>;
  reportStatus(): Reports | null;
}
export function openClient<S = unknown>(directory: string, options?: ClientOptions<S>): Promise<Client<S>>;
