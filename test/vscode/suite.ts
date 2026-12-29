import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { Session } from '../../src/core/session';
import { VsCodeHost } from '../../src/vscode/host';

/** Runs the real editor adapter: CRLF file, typed edit, save, revert. */
export async function run() {
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const uri = vscode.Uri.file(`${root}/a.txt`);
  const original = 'one\r\ntwo\r\nthree\r\n';
  await vscode.workspace.fs.writeFile(uri, Buffer.from(original));
  const session = new Session(new VsCodeHost(root, () => {}), { root, advance: () => 'auto', tickMs: 1, readMs: 0 });
  const plan = session.proposePlan('s', ['a']);
  setTimeout(() => session.approvePlan(), 50);
  await plan;
  await session.applyStep({ file: 'a.txt', oldText: 'two', newText: 'TWO\nand a half', what: 'w', why: 'y' });
  const read = async () => Buffer.from(await vscode.workspace.fs.readFile(uri)).toString();
  assert.equal(await read(), 'one\r\nTWO\r\nand a half\r\nthree\r\n');
  assert.ok(await session.back());
  assert.equal(await read(), original);
  await vscode.extensions.getExtension('derwine.agent-walkthrough')!.activate();
  assert.ok((await vscode.commands.getCommands()).includes('walkthrough.demo'));
}
