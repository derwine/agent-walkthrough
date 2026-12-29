import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';

export interface Card { head: string; text: string; why?: string }

/**
 * The narration card. It lives in a small editor group directly under the code, so it sits in
 * the empty space below the file instead of floating over it.
 */
export class Narrator {
  private panel?: vscode.WebviewPanel;
  private card?: Card;
  private ready = false;
  private madeLayout = false;

  show(card: Card): void {
    this.card = card;
    if (!this.panel) this.open();
    else this.post();
  }

  private open(): void {
    // Keep the code on top (about 75%) and the narration underneath (about 25%).
    if (vscode.window.tabGroups.all.length < 2) {
      this.madeLayout = true;
      void vscode.commands.executeCommand('vscode.setEditorLayout', { orientation: 1, groups: [{ size: 0.75 }, { size: 0.25 }] });
    }
    const panel = vscode.window.createWebviewPanel('walkthrough.narration', 'Walkthrough', { viewColumn: vscode.ViewColumn.Two, preserveFocus: true }, { enableScripts: true });
    this.panel = panel;
    this.ready = false;
    const nonce = randomBytes(16).toString('hex');
    panel.webview.html = `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
body{margin:0;padding:10px 16px;display:flex;gap:14px;align-items:flex-start;font-family:var(--vscode-font-family);font-size:var(--vscode-font-size);color:var(--vscode-foreground)}
svg{flex:none;width:44px;height:44px;fill:none;stroke:var(--vscode-textLink-foreground);stroke-width:3}
svg .eye{fill:var(--vscode-textLink-foreground);stroke:none}
.card{flex:1;border:1px solid var(--vscode-focusBorder);border-radius:8px;padding:10px 14px;background:var(--vscode-editorWidget-background)}
.head{font-size:.8em;letter-spacing:.08em;text-transform:uppercase;color:var(--vscode-textLink-foreground);margin-bottom:4px}
.text{font-size:1.1em}
.why{margin-top:8px;padding-top:8px;border-top:1px solid var(--vscode-widget-border,#8884);color:var(--vscode-descriptionForeground)}
.why b{color:var(--vscode-foreground)}
</style></head><body>
<svg viewBox="0 0 48 48" aria-hidden="true"><line x1="24" y1="4" x2="24" y2="11"/><circle cx="24" cy="4" r="3"/><rect x="6" y="11" width="36" height="31" rx="12"/><circle class="eye" cx="19" cy="25" r="3"/><circle class="eye" cx="29" cy="25" r="3"/></svg>
<div class="card" aria-live="polite"><div class="head" id="head"></div><div class="text" id="text"></div><div class="why" id="why" hidden><b>Why:</b> <span id="whytext"></span></div></div>
<script nonce="${nonce}">
const $=(i)=>document.getElementById(i);
window.addEventListener('message',({data:c})=>{
  if(!c)return;
  $('head').textContent=c.head;$('text').textContent=c.text; // model text: never innerHTML
  $('why').hidden=!c.why;$('whytext').textContent=c.why||'';
});
acquireVsCodeApi().postMessage({ready:true});
</script></body></html>`;
    panel.webview.onDidReceiveMessage((m) => { if (m?.ready) { this.ready = true; this.post(); } });
    panel.onDidDispose(() => { if (this.panel === panel) this.panel = undefined; });
  }

  private post(): void {
    if (this.ready && this.card) void this.panel?.webview.postMessage(this.card);
  }

  dispose(): void {
    const had = this.panel;
    this.panel = undefined;
    had?.dispose();
    if (this.madeLayout) void vscode.commands.executeCommand('vscode.setEditorLayout', { orientation: 0, groups: [{}] });
    this.madeLayout = false;
  }
}
