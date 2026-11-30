// Shared host services: the Git extension API, the output channel and per-repository Git runners.
import * as vscode from 'vscode';
import * as path from 'path';
import { API, GitExtension, Repository } from './api';
import { Git } from './git';

export let api: API;
export let out: vscode.LogOutputChannel;
export let ext: vscode.ExtensionContext;

export async function init(context: vscode.ExtensionContext) {
  ext = context;
  out = vscode.window.createOutputChannel('Gitwright', { log: true });
  context.subscriptions.push(out);
  const git = vscode.extensions.getExtension<GitExtension>('vscode.git');
  if (!git) throw new Error('Gitwright needs VS Code\'s built-in Git extension, which is disabled.');
  api = (git.isActive ? git.exports : await git.activate()).getAPI(1);
}

const gits = new Map<string, Git>();
export function gitFor(root: string): Git {
  let g = gits.get(root);
  if (!g) gits.set(root, (g = new Git(api.git.path, root, (level, m) => out[level](m))));
  return g;
}

export const repoFor = (root: string): Repository | undefined => api.repositories.find(r => r.rootUri.fsPath === root);
export const roots = () => api.repositories.map(r => r.rootUri.fsPath);

export function defaultRoot(): string | undefined {
  const uri = vscode.window.activeTextEditor?.document.uri;
  return (uri && api.getRepository(uri)?.rootUri.fsPath) ?? roots()[0];
}

export const rel = (root: string, file: string) => path.relative(root, file).split(path.sep).join('/');

export function report(e: unknown) {
  const msg = (e instanceof Error ? e.message : String(e)).split('\n').slice(0, 6).join('\n');
  vscode.window.showErrorMessage(msg, 'Show Git Output').then(c => c && out.show());
}

/** Content provider for `gitwright:` URIs: a file at a revision, empty when it doesn't exist there. */
export function revUri(root: string, ref: string, file: string): vscode.Uri {
  return vscode.Uri.file(path.join(root, file)).with({ scheme: 'gitwright', query: JSON.stringify({ root, ref }) });
}

export const contentProvider: vscode.TextDocumentContentProvider = {
  async provideTextDocumentContent(uri) {
    const { root, ref } = JSON.parse(uri.query) as { root: string; ref: string };
    if (!roots().includes(root) || !ref || ref.startsWith('-')) return '';
    try { return await gitFor(root).run(['show', `${ref}:${rel(root, uri.fsPath)}`]); } catch { return ''; }
  },
};
