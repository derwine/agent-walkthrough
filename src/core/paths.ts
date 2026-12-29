import * as path from 'node:path';

/** Folders the agent may never write to: they can change what VS Code or git executes. */
const PROTECTED = new Set(['.git', '.vscode', '.devcontainer', '.husky', '.claude', 'node_modules']);

/** Returns the workspace-relative, forward-slash form of `file`, or throws. */
export function safeRelative(root: string, file: string): string {
  if (!file || file.includes('\0')) throw new Error('Empty or invalid path.');
  const rel = path.relative(root, path.resolve(root, file));
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new Error(`Path is outside the workspace: ${file}`);
  }
  return rel.split(path.sep).join('/');
}

export function assertWritable(rel: string): void {
  // Trailing dots and spaces are ignored by Windows, so strip them before comparing.
  const bad = rel.split('/').find((p) => PROTECTED.has(p.toLowerCase().replace(/[. ]+$/, '')));
  if (bad) throw new Error(`Editing inside "${bad}" is not allowed.`);
}
