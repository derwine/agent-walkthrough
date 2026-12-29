import * as vscode from 'vscode';
import { Agent } from '../agent/agent';
import { ClaudeAgent, findClaude } from '../agent/claude';
import { DemoAgent } from '../agent/demo';
import { Cancelled, Session } from '../core/session';
import { Snapshot } from '../core/types';
import { VsCodeHost } from './host';
import { Panel } from './panel';

export function activate(context: vscode.ExtensionContext) {
  let session: Session | undefined;
  let host: VsCodeHost | undefined;
  let abort: AbortController | undefined;

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  status.command = 'walkthrough.interrupt';

  const panel = new Panel(context.extensionUri, (m) => {
    if (m.do === 'start') void start(new ClaudeAgentFactory(), m.text);
    else if (m.do === 'demo') void vscode.commands.executeCommand('walkthrough.demo');
    else if (m.do === 'ask') session?.submit('question', m.text);
    else if (m.do === 'redirect') session?.submit('redirect', m.text);
    else if (m.do === 'approve') session?.approvePlan();
    else if (m.do === 'reject') session?.rejectPlan(m.text);
    else if (m.do === 'resume') session?.resume();
    else if (m.do === 'reveal') {
      const step = session?.steps.find((s) => s.id === m.step);
      if (step) void host?.reveal(step);
    } else void vscode.commands.executeCommand({
      interrupt: 'walkthrough.interrupt', toggle: 'walkthrough.togglePause', back: 'walkthrough.stepBack',
      next: 'walkthrough.stepForward', speed: 'walkthrough.speed', stop: 'walkthrough.stop',
    }[m.do as string] ?? '');
  });

  function changed(s: Snapshot) {
    panel.update(s);
    status.text = `$(comment-discussion) Walkthrough: ${s.phase} · ${s.state}`;
    status.show();
    void vscode.commands.executeCommand('setContext', 'walkthrough.active', s.state !== 'idle' && s.state !== 'done');
    void vscode.commands.executeCommand('setContext', 'walkthrough.interrupted', s.state === 'interrupted' || s.state === 'answered');
  }

  class ClaudeAgentFactory {
    create(root: string): Agent {
      const claude = findClaude(vscode.workspace.getConfiguration('walkthrough').get<string>('claudePath', ''));
      if (!claude) throw new Error('Claude Code was not found. Install it, or set walkthrough.claudePath.');
      const cfg = vscode.workspace.getConfiguration('walkthrough');
      return new ClaudeAgent(root, claude, { auth: cfg.get<'auto' | 'subscription'>('auth', 'auto'), model: cfg.get<string>('model', '').trim() });
    }
  }

  async function start(factory: { create(root: string): Agent }, ticket: string) {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) return void vscode.window.showErrorMessage('Open a folder first.');
    if (!vscode.workspace.isTrusted) return void vscode.window.showErrorMessage('Trust this workspace first.');
    if (abort) return void vscode.window.showWarningMessage('A walkthrough is already running. Stop it first.');
    if (!ticket.trim()) return void vscode.window.showWarningMessage('Paste a ticket or PRD first.');
    let agent: Agent;
    try { agent = factory.create(root); } catch (e) { return void vscode.window.showErrorMessage((e as Error).message); }

    host?.dispose();
    host = new VsCodeHost(root, changed);
    const current = new Session(host, {
      root,
      advance: () => vscode.workspace.getConfiguration('walkthrough').get<'auto' | 'manual'>('advance', 'auto'),
    });
    session = current;
    const controller = (abort = new AbortController());
    changed(current.snapshot());
    await vscode.commands.executeCommand('walkthrough.panel.focus');
    try {
      await agent.run(ticket, current, controller.signal);
    } catch (e) {
      if (!(e instanceof Cancelled) && !controller.signal.aborted) void vscode.window.showErrorMessage(`Walkthrough: ${(e as Error).message}`);
    } finally {
      if (current.state !== 'done') current.cancel();
      if (abort === controller) abort = undefined;
    }
  }

  const stop = () => {
    abort?.abort();
    session?.cancel();
    abort = undefined;
  };

  const commands: Record<string, (...args: any[]) => unknown> = {
    start: async () => {
      const editor = vscode.window.activeTextEditor;
      const selection = editor && !editor.selection.isEmpty ? editor.document.getText(editor.selection) : '';
      if (selection) return start(new ClaudeAgentFactory(), selection);
      const picked = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { 'Ticket or PRD': ['md', 'txt'] }, openLabel: 'Use as ticket' });
      if (picked) return start(new ClaudeAgentFactory(), Buffer.from(await vscode.workspace.fs.readFile(picked[0])).toString('utf8'));
    },
    demo: () => start({ create: () => new DemoAgent() }, 'demo'),
    interrupt: async () => {
      if (!session) return;
      session.interrupt();
      await vscode.commands.executeCommand('walkthrough.panel.focus');
    },
    resume: () => session?.resume(),
    togglePause: () => (session?.state === 'running' ? session.pause() : session?.resume()),
    stepBack: () => session?.back(),
    stepForward: () => session?.next(),
    speed: () => {
      if (!session) return;
      session.speed = session.speed === 1 ? 2 : session.speed === 2 ? 0.5 : 1;
      changed(session.snapshot());
    },
    stop,
  };

  for (const [name, run] of Object.entries(commands)) {
    context.subscriptions.push(vscode.commands.registerCommand(`walkthrough.${name}`, run));
  }
  context.subscriptions.push(
    status,
    vscode.window.registerWebviewViewProvider('walkthrough.panel', panel, { webviewOptions: { retainContextWhenHidden: true } }),
    { dispose: () => { stop(); host?.dispose(); } },
  );
}

export function deactivate() {}
