import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Snapshot } from './types';

export const STATUS_FILE = 'walkthrough-status.json';
const MAX_PLAN_BYTES = 200 * 1024;

/** Reads a plan or ticket handed over by another tool. Throws a readable error if it looks wrong. */
export function readHandoffPlan(file: string): { path: string; text: string } {
  if (!path.isAbsolute(file)) throw new Error('The plan path must be absolute.');
  const real = fs.realpathSync(file);
  if (!/\.(md|txt)$/i.test(real)) throw new Error('The plan must be a .md or .txt file.');
  const stat = fs.statSync(real);
  if (!stat.isFile()) throw new Error('The plan is not a file.');
  if (stat.size > MAX_PLAN_BYTES) throw new Error('The plan is larger than 200 KB.');
  const text = fs.readFileSync(real, 'utf8');
  if (!text.trim()) throw new Error('The plan is empty.');
  return { path: real, text };
}

export type Outcome = 'running' | 'done' | 'stopped' | 'error';

/** Written next to the plan so a caller (a skill or script) can tell how the walkthrough ended. */
export interface StatusReport {
  outcome: Outcome;
  phase: string;
  message: string;
  error?: string;
  steps: Array<{ id: number; file: string; what: string; status: string }>;
  updatedAt: string;
}

export function buildReport(s: Snapshot, outcome: Outcome, error?: string): StatusReport {
  return {
    outcome, phase: s.phase, message: s.message, ...(error ? { error } : {}),
    steps: s.steps.map(({ id, file, what, status }) => ({ id, file, what, status })),
    updatedAt: new Date().toISOString(),
  };
}

/** Atomic write, so a reader never sees half a file. */
export function writeStatus(planPath: string, report: StatusReport): void {
  const target = path.join(path.dirname(planPath), STATUS_FILE);
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(report, null, 2) + '\n');
  fs.renameSync(tmp, target);
}

export interface StartRequest {
  plan: { path: string; text: string };
  /** Folder to work in. May not exist yet. */
  folder?: string;
  /** The plan was already approved by the user in chat. */
  approved: boolean;
}

/** Parses the query of a vscode://.../start link. Throws a readable error. */
export function parseStartQuery(query: string): StartRequest {
  const params = new URLSearchParams(query);
  const plan = readHandoffPlan(params.get('plan') ?? '');
  const folder = params.get('folder') ?? undefined;
  if (folder !== undefined) {
    if (!path.isAbsolute(folder)) throw new Error('The folder must be an absolute path.');
    const clean = path.resolve(folder);
    if (clean === path.parse(clean).root || clean === os.homedir()) throw new Error('Pick a project folder, not the root or home folder.');
    if (fs.existsSync(clean) && !fs.statSync(clean).isDirectory()) throw new Error('The folder path is a file.');
    return { plan, folder: clean, approved: params.get('approved') === '1' };
  }
  return { plan, approved: params.get('approved') === '1' };
}

export interface Pending { plan: string; folder: string; approved: boolean; at: number }
export const PENDING_TTL_MS = 5 * 60_000;

/** A start request that is waiting for its folder to open in a new window. */
export function pendingFor(pending: Pending | undefined, workspace: string | undefined, now = Date.now()): Pending | undefined {
  if (!pending || !workspace || now - pending.at > PENDING_TTL_MS) return undefined;
  const same = (a: string, b: string) => {
    try { return fs.realpathSync(a) === fs.realpathSync(b); } catch { return path.resolve(a) === path.resolve(b); }
  };
  return same(pending.folder, workspace) ? pending : undefined;
}
