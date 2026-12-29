import { exec } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { safeRelative } from '../core/paths';
import { Host, Snapshot, Step } from '../core/types';

export class VsCodeHost implements Host {
  private comments = vscode.comments.createCommentController('walkthrough', 'Walkthrough Mode');
  private threads = new Map<number, vscode.CommentThread>();
  private current?: vscode.CommentThread;
  private highlight = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor('editor.wordHighlightStrongBackground'),
    overviewRulerColor: new vscode.ThemeColor('editorInfo.foreground'),
    overviewRulerLane: vscode.OverviewRulerLane.Full,
  });
  private output = vscode.window.createOutputChannel('Walkthrough Mode');

  constructor(private root: string, private onChange: (s: Snapshot) => void) {}

  private uri(file: string): vscode.Uri {
    const rel = safeRelative(this.root, file);
    // Refuse symlinks that lead out of the workspace.
    let probe = path.join(this.root, rel);
    while (!fs.existsSync(probe)) probe = path.dirname(probe);
    const real = fs.realpathSync(probe);
    const base = fs.realpathSync(this.root);
    if (real !== base) safeRelative(base, real);
    return vscode.Uri.file(path.join(this.root, rel));
  }

  private async doc(file: string): Promise<vscode.TextDocument> {
    return vscode.workspace.openTextDocument(this.uri(file));
  }

  private position(doc: vscode.TextDocument, offset: number): vscode.Position {
    const lines = doc.getText().replace(/\r\n/g, '\n').slice(0, offset).split('\n');
    return new vscode.Position(lines.length - 1, lines[lines.length - 1].length);
  }

  async read(file: string): Promise<string | null> {
    const uri = this.uri(file);
    if (!fs.existsSync(uri.fsPath)) return null;
    return (await this.doc(file)).getText().replace(/\r\n/g, '\n');
  }

  private async edit(change: (e: vscode.WorkspaceEdit) => void): Promise<void> {
    const e = new vscode.WorkspaceEdit();
    change(e);
    if (!(await vscode.workspace.applyEdit(e))) throw new Error('VS Code refused the edit.');
  }

  async create(file: string): Promise<void> {
    await this.edit((e) => e.createFile(this.uri(file), { ignoreIfExists: true }));
  }

  async replace(file: string, start: number, end: number, text: string): Promise<void> {
    const doc = await this.doc(file);
    const range = new vscode.Range(this.position(doc, start), this.position(doc, end));
    await this.edit((e) => e.replace(doc.uri, range, text));
  }

  async delete(file: string): Promise<void> {
    await this.edit((e) => e.deleteFile(this.uri(file), { ignoreIfNotExists: true }));
  }

  async save(file: string): Promise<void> {
    if (!(await (await this.doc(file)).save())) throw new Error(`Could not save ${file}.`);
  }

  async show(step: Step, endOffset: number): Promise<void> {
    const doc = await this.doc(step.file);
    const editor = await vscode.window.showTextDocument(doc, { preview: false, preserveFocus: true });
    const range = new vscode.Range(this.position(doc, step.start), this.position(doc, endOffset));
    editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }

  narrate(step: Step, endOffset: number): void {
    const uri = this.uri(step.file);
    const editor = vscode.window.visibleTextEditors.find((e) => e.document.uri.fsPath === uri.fsPath);
    const doc = editor?.document;
    const range = doc
      ? new vscode.Range(this.position(doc, step.start), this.position(doc, endOffset))
      : new vscode.Range(0, 0, 0, 0);
    editor?.setDecorations(this.highlight, [range]);
    editor?.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);

    let thread = this.threads.get(step.id);
    if (!thread) {
      if (this.current) this.current.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
      thread = this.comments.createCommentThread(uri, range, [this.comment(`**${step.what}**\n\n${step.why}`)]);
      thread.label = `Step ${step.id}`;
      thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
      this.threads.set(step.id, thread);
      this.current = thread;
    }
    thread.range = range;
  }

  private comment(text: string): vscode.Comment {
    const body = new vscode.MarkdownString(text);
    body.isTrusted = false;
    return { body, mode: vscode.CommentMode.Preview, author: { name: 'Pip' } };
  }

  reverted(step: Step): void {
    const thread = this.threads.get(step.id);
    if (thread === this.current) this.current = undefined;
    thread?.dispose();
    this.threads.delete(step.id);
    for (const editor of vscode.window.visibleTextEditors) editor.setDecorations(this.highlight, []);
  }

  answer(text: string): void {
    if (this.current) this.current.comments = [...this.current.comments, this.comment(text)];
  }

  async reveal(step: Step): Promise<void> {
    const doc = await this.doc(step.file);
    const at = doc.getText().replace(/\r\n/g, '\n').indexOf(step.newText);
    const start = at >= 0 ? at : Math.min(step.start, doc.getText().length);
    const range = new vscode.Range(this.position(doc, start), this.position(doc, at >= 0 ? at + step.newText.length : start));
    const editor = await vscode.window.showTextDocument(doc, { preview: false });
    editor.setDecorations(this.highlight, [range]);
    editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
  }

  async runTests(): Promise<{ ran: boolean; passed: boolean; output: string }> {
    const command = vscode.workspace.getConfiguration('walkthrough').get<string>('testCommand', '').trim();
    if (!command) return { ran: false, passed: false, output: 'No test command is configured (setting walkthrough.testCommand). Tell the user the change is untested.' };
    const ok = await vscode.window.showWarningMessage(`Run this test command in ${this.root}?\n\n${command}`, { modal: true }, 'Run');
    if (ok !== 'Run') return { ran: false, passed: false, output: 'The user declined to run the tests.' };
    return new Promise((resolve) => {
      exec(command, { cwd: this.root, timeout: 10 * 60_000, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
        const output = `${stdout}\n${stderr}`.trim();
        this.output.appendLine(`$ ${command}\n${output}`);
        this.output.show(true);
        resolve({ ran: true, passed: !error, output: output.slice(-8000) });
      });
    });
  }

  changed(snapshot: Snapshot): void { this.onChange(snapshot); }

  dispose(): void {
    this.comments.dispose();
    this.highlight.dispose();
    this.output.dispose();
  }
}
