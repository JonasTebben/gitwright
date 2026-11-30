// Hosts the log webview (bottom panel view, editor tabs, file/line history) and feeds it data.
import * as vscode from 'vscode';
import * as crypto from 'crypto';
import { Commit, Filter, LOG_FORMAT, commitChanges, commitDetails, head, logArgs, parseLog, refs, repoState, unionChanges } from './git';
import { GraphState, layout, newGraph } from './graph';
import { api, defaultRoot, ext, gitFor, report, roots } from './env';

const PAGE = 1000;
let seq = 0;

export interface Fixed { paths: string[]; follow?: boolean; lines?: [number, number] }

export function page(webview: vscode.Webview, script: string): string {
  const nonce = crypto.randomBytes(16).toString('base64');
  const u = (...p: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(ext.extensionUri, ...p));
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0"><link rel="stylesheet" href="${u('media', 'style.css')}"></head>
<body><script type="module" nonce="${nonce}" src="${u('out', 'webview', script)}"></script></body></html>`;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => (resolve = r));
  return { promise, resolve };
}

export class LogController {
  static readonly all = new Map<string, LogController>();
  readonly id = `v${++seq}`;
  root: string;
  private filter: Filter = {};
  private loaded = 0;
  private more = false;
  private gs: GraphState = newGraph();
  private hashes = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();
  private sig = '';
  private timer?: NodeJS.Timeout;
  private ready = deferred();
  private firstLoad = deferred();
  private prompts = new Map<number, (v: string | undefined) => void>();
  private promptSeq = 0;
  private subs: vscode.Disposable[] = [];

  constructor(readonly webview: vscode.Webview, readonly fixed?: Fixed, root?: string, private readonly reveal?: () => void) {
    webview.options = { enableScripts: true, localResourceRoots: [ext.extensionUri] };
    webview.html = page(webview, 'log.js');
    this.subs.push(webview.onDidReceiveMessage(m => this.onMessage(m).catch(report)));
    this.root = root ?? defaultRoot() ?? '';
    LogController.all.set(this.id, this);
  }

  dispose() {
    LogController.all.delete(this.id);
    clearTimeout(this.timer);
    this.subs.forEach(d => d.dispose());
    this.prompts.forEach(r => r(undefined));
  }

  post(m: object) { void this.webview.postMessage(m); }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn);
    this.queue = p.catch(() => undefined);
    return p;
  }

  private async onMessage(m: any) {
    switch (m.type) {
      case 'ready': await this.init(); this.ready.resolve(); break;
      case 'query': this.filter = m.filter ?? {}; await this.enqueue(() => this.load(true)); break;
      case 'more': await this.enqueue(() => this.load(false)); break;
      case 'select': await this.sendDetails(m.hashes, m.key); break;
      case 'repo': if (roots().includes(m.root)) { this.root = m.root; await this.init(); } break;
      case 'reveal': await this.revealHash(m.hash); break;
      case 'contains': await this.sendContains(m.hash); break;
      case 'prompt': this.prompts.get(m.id)?.(m.value ?? undefined); this.prompts.delete(m.id); break;
      case 'layout': await ext.globalState.update('gitwright.layout', m.layout); break;
      case 'cmd':
        if (/^gitwright\.\w+$/.test(m.id)) await vscode.commands.executeCommand(m.id, { ...m.ctx, root: this.root, vid: this.id });
        break;
    }
  }

  private async init() {
    const all = roots();
    if (!all.includes(this.root)) this.root = defaultRoot() ?? '';
    const me = this.root ? await gitFor(this.root).run(['config', 'user.email']).then(s => s.trim(), () => '') : '';
    this.firstLoad = deferred();
    this.sig = '';
    this.post({
      type: 'init', root: this.root, vid: this.id, me, fixed: this.fixed,
      repos: all.map(r => ({ root: r, name: vscode.workspace.asRelativePath(r, false) || r })),
      layout: ext.globalState.get('gitwright.layout'),
    });
    if (this.root) await this.sendRefs();
  }

  /** Re-reads refs and repository state; reloads the log only when refs or HEAD moved. */
  scheduleRefresh(force = false) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh(force).catch(report), force ? 0 : 300);
  }

  private async refresh(force: boolean) {
    if (!this.root) return;
    const changed = await this.sendRefs();
    if (changed || force) await this.enqueue(() => this.load(true, true));
  }

  private async sendRefs(): Promise<boolean> {
    const git = gitFor(this.root);
    const [r, state] = await Promise.all([refs(git), repoState(git)]);
    this.post({ type: 'state', state });
    const favorites = ext.globalState.get<Record<string, string[]>>('gitwright.favorites', {})[this.root];
    const sig = JSON.stringify([r, favorites]);
    if (sig === this.sig) return false;
    this.sig = sig;
    this.post({ type: 'refs', ...r, favorites: favorites ?? ['refs/heads/main', 'refs/heads/master'] });
    return true;
  }

  private async load(reset: boolean, keep = false) {
    if (!this.root) return;
    const git = gitFor(this.root);
    if (reset) { this.loaded = 0; this.gs = newGraph(); this.hashes.clear(); }
    const f: Filter = { ...this.filter, ...this.fixed };
    const { args, graph } = logArgs(f, this.loaded, PAGE);
    let rows: Commit[] = [], error: string | undefined;
    try {
      rows = parseLog(await git.run(args));
    } catch (e) {
      // An empty repository (no HEAD yet) just shows the empty state.
      if (f.branch || (await head(git))) error = (e instanceof Error ? e.message : String(e)).split('\n')[0];
    }
    const pageSize = rows.length;
    const text = f.text?.trim();
    if (reset && text && /^[0-9a-f]{4,64}$/i.test(text)) {
      const one = await git.run(['log', '-1', `--format=${LOG_FORMAT}`, '--end-of-options', text]).then(parseLog, () => []);
      if (one[0] && !rows.some(r => r.h === one[0].h)) rows.unshift(one[0]);
    }
    rows = rows.filter(r => !this.hashes.has(r.h));
    rows.forEach(r => this.hashes.add(r.h));
    this.loaded += pageSize;
    this.more = pageSize === PAGE;
    const g = graph ? layout(rows, this.gs) : undefined;
    this.post({ type: 'commits', reset, keep, more: this.more, graph, error, rows: g ? rows.map((r, i) => ({ ...r, g: g[i] })) : rows });
    if (reset) this.firstLoad.resolve();
  }

  private async sendDetails(hashes: string[], key: number) {
    if (!this.root || !hashes?.length) return;
    const git = gitFor(this.root);
    if (hashes.length === 1) {
      const commit = await commitDetails(git, hashes[0]);
      this.post({ type: 'details', key, commit, files: await commitChanges(git, commit.h, commit.p) });
      await this.sendContains(commit.h, 6);
    } else {
      this.post({ type: 'details', key, files: await unionChanges(git, hashes) });
    }
  }

  private async sendContains(hash: string, limit = 0) {
    const out = await gitFor(this.root).run(['for-each-ref', '--contains', hash, '--format=%(refname:short)', 'refs/heads', 'refs/remotes']);
    const list = out.split('\n').filter(b => b && !b.endsWith('/HEAD'));
    this.post({ type: 'contains', hash, list: limit ? list.slice(0, limit) : list, total: list.length });
  }

  prompt(title: string, value: string, ok = 'OK'): Promise<string | undefined> {
    const id = ++this.promptSeq;
    this.reveal?.();
    this.post({ type: 'prompt', id, title, value, ok });
    return new Promise(r => this.prompts.set(id, r));
  }

  async setFilter(filter: Filter) {
    await this.ready.promise;
    this.filter = filter;
    this.post({ type: 'filter', filter });
    await this.enqueue(() => this.load(true));
  }

  /** Shows `hash` in this log, switching repository and clearing filters when needed. */
  async show(root: string, hash: string) {
    await this.ready.promise;
    if (root !== this.root) { this.root = root; await this.init(); }
    if (Object.values(this.filter).some(v => v && (!Array.isArray(v) || v.length))) await this.setFilter({});
    await this.firstLoad.promise;
    await this.revealHash(hash);
  }

  private async revealHash(hash: string) {
    for (let i = 0; i < 200 && !this.hashes.has(hash) && this.more; i++) await this.enqueue(() => this.load(false));
    if (this.hashes.has(hash)) this.post({ type: 'select', hash });
    else vscode.window.showInformationMessage('That commit isn\'t part of the log as currently filtered.');
  }
}

/** The log in the bottom panel. */
export class LogViewProvider implements vscode.WebviewViewProvider {
  static current?: LogController;
  private static waiting: ((c: LogController) => void)[] = [];

  resolveWebviewView(view: vscode.WebviewView) {
    const c = new LogController(view.webview, undefined, undefined, () => view.show(false));
    LogViewProvider.current = c;
    LogViewProvider.waiting.splice(0).forEach(w => w(c));
    view.onDidDispose(() => { c.dispose(); if (LogViewProvider.current === c) LogViewProvider.current = undefined; });
  }

  static async focus(): Promise<LogController> {
    await vscode.commands.executeCommand('gitwright.log.focus');
    return LogViewProvider.current ?? new Promise(r => LogViewProvider.waiting.push(r));
  }
}

export function openLogPanel(title: string, fixed?: Fixed, root?: string): LogController {
  const panel = vscode.window.createWebviewPanel('gitwright.history', title, vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true });
  panel.iconPath = vscode.Uri.joinPath(ext.extensionUri, 'media', 'history.svg');
  const c = new LogController(panel.webview, fixed, root, () => panel.reveal());
  panel.onDidDispose(() => c.dispose());
  return c;
}

export function refreshAll(root?: string, force = false) {
  for (const c of LogController.all.values()) if (!root || c.root === root) c.scheduleRefresh(force);
}

export function watchRepositories(context: vscode.ExtensionContext) {
  const watch = (r: { rootUri: vscode.Uri; state: { onDidChange: vscode.Event<void> } }) =>
    context.subscriptions.push(r.state.onDidChange(() => refreshAll(r.rootUri.fsPath)));
  api.repositories.forEach(watch);
  context.subscriptions.push(
    api.onDidOpenRepository(r => { watch(r); for (const c of LogController.all.values()) if (!c.root) c.post({ type: 'reinit' }); }),
  );
}
