// Hosts the interactive rebase editor (an editor tab with the commits to rebase, newest at the top).
import * as vscode from 'vscode';
import { ACTIONS, Chain, Entry, short } from './git';
import { ext } from './env';
import { page } from './log';

export function openRebaseEditor(ch: Chain, branch: string | null, run: (plan: Entry[]) => Promise<void>) {
  const n = ch.commits.length;
  const panel = vscode.window.createWebviewPanel('gitwright.rebase', `Rebase ${n} Commit${n === 1 ? '' : 's'}`, vscode.ViewColumn.Active, {
    enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [ext.extensionUri],
  });
  panel.iconPath = vscode.Uri.joinPath(ext.extensionUri, 'media', 'history.svg');
  panel.webview.html = page(panel.webview, 'rebase.js');
  const post = (m: object) => void panel.webview.postMessage(m);
  let busy = false;

  panel.webview.onDidReceiveMessage(async m => {
    if (m.type === 'ready') {
      post({ type: 'init', commits: ch.commits, base: ch.base ? short(ch.base) : null, branch, pushed: ch.pushed });
    } else if (m.type === 'cancel') {
      if (!m.dirty || (await vscode.window.showWarningMessage('Discard your changes to this rebase?', { modal: true }, 'Discard')) === 'Discard') panel.dispose();
    } else if (m.type === 'start' && !busy) {
      const plan = m.entries as Entry[];
      const want = new Set(ch.commits.map(c => c.h));
      const valid = Array.isArray(plan) && plan.length === want.size && new Set(plan.map(e => e?.hash)).size === want.size
        && plan.every(e => want.has(e.hash) && ACTIONS.includes(e.action) && (e.message === undefined || typeof e.message === 'string'));
      if (!valid) return post({ type: 'error', message: 'The rebase plan is invalid. Click Reset and try again.' });
      if (plan.every((e, i) => e.action === 'pick' && e.message === undefined && e.hash === ch.commits[i].h)) {
        panel.dispose();
        return vscode.window.setStatusBarMessage('Nothing to rebase: no changes were made.', 3000);
      }
      busy = true;
      try {
        await run(plan);
        panel.dispose();
      } catch (e) {
        post({ type: 'error', message: e instanceof Error ? e.message : String(e) });
      } finally {
        busy = false;
      }
    }
  });
}
