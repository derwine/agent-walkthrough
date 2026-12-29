import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { Snapshot } from '../core/types';

export class Panel implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private last?: Snapshot;

  constructor(private extensionUri: vscode.Uri, private onMessage: (m: any) => void) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    const src = (f: string) => view.webview.asWebviewUri(vscode.Uri.joinPath(media, f)).toString();
    const nonce = randomBytes(16).toString('hex');
    view.webview.html = `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.webview.cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${src('panel.css')}"></head><body>
<div id="phases"></div>
<div id="helper"><svg viewBox="0 0 48 48" aria-hidden="true"><line x1="24" y1="4" x2="24" y2="11"/><circle cx="24" cy="4" r="3"/><rect x="6" y="11" width="36" height="31" rx="12"/><rect class="face" x="11" y="18" width="26" height="15" rx="7"/><circle class="eye" cx="19" cy="25" r="3"/><circle class="eye" cx="29" cy="25" r="3"/></svg>
<p id="message" aria-live="polite"></p></div>
<section id="start"><textarea id="ticket" rows="6" placeholder="Paste a ticket or PRD"></textarea>
<button data-do="start">Start walkthrough</button><button data-do="demo" class="second">Run demo (no model)</button></section>
<section id="controls"><button data-do="interrupt">Interrupt</button><button data-do="toggle" id="toggle">Pause</button>
<button data-do="back" class="second">Step back</button><button data-do="next" class="second">Step forward</button>
<button data-do="speed" id="speed" class="second">1x</button><button data-do="stop" class="second">Stop</button></section>
<section id="talk"><textarea id="say" rows="3" placeholder="Ask about this step, or change direction"></textarea>
<button data-do="ask">Ask</button><button data-do="redirect" class="second">Change direction</button></section>
<section id="planbox"><h3>Plan</h3><p id="summary"></p><ol id="plan"></ol>
<div id="approval"><button data-do="approve">Approve plan</button><button data-do="reject" class="second">Revise (type feedback above)</button></div></section>
<section id="stepbox"><h3>Steps</h3><ul id="steps"></ul></section>
<script nonce="${nonce}" src="${src('panel.js')}"></script></body></html>`;
    view.webview.onDidReceiveMessage((m) => (m.do === 'ready' ? this.post() : this.onMessage(m)));
  }

  update(snapshot: Snapshot | undefined): void {
    this.last = snapshot;
    this.post();
  }

  private post(): void { void this.view?.webview.postMessage(this.last ?? null); }
}
