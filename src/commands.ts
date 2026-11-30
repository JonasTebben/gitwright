// Every Gitwright command. Context-menu commands receive the `data-vscode-context` object of the clicked webview element.
import * as vscode from 'vscode';
import * as path from 'path';
import { ForcePushMode } from './api';
import { Change, Chain, ChainCommit, Entry, Git, Ref, chain, diffChanges, foldInto, head, move, picks, refs, repoState, rewrite, short, unionChanges, webUrl } from './git';
import { api, defaultRoot, ext, gitFor, rel, repoFor, report, revUri, roots } from './env';
import { LogController, LogViewProvider, openLogPanel, refreshAll } from './log';
import { openRebaseEditor } from './rebase';
import { toggleBlame } from './blame';

interface Ctx {
  root: string; vid?: string; hashes?: string[];
  ref?: string; name?: string; remote?: string; glKind?: 'local' | 'remote' | 'tag' | 'head'; glCur?: boolean;
  st?: string; path?: string; old?: string; from?: string; to?: string; preview?: boolean;
  target?: string; zone?: 'above' | 'below' | 'onto'; alt?: boolean; op?: string;
}
type Mode = 'soft' | 'mixed' | 'keep';

const HASH = /^[0-9a-f]{7,64}$/;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const toast = (m: string) => vscode.window.setStatusBarMessage(`$(check) ${m}`, 4000);
const fileUri = (root: string, p: string) => vscode.Uri.file(path.join(root, p));
const joinMessages = (cs: ChainCommit[]) => cs.map(c => c.b.trim()).join('\n\n');

function repo(ctx: Ctx): Git {
  if (!ctx?.root || !roots().includes(ctx.root)) throw new Error('Unknown repository. Refresh the log and try again.');
  const revs = [...(ctx.hashes ?? []), ctx.target, ctx.from, ctx.to, ctx.name].filter(Boolean) as string[];
  if (revs.some(r => r.startsWith('-')) || ctx.hashes?.some(h => !HASH.test(h)) || (ctx.target && !HASH.test(ctx.target))) throw new Error('Invalid revision.');
  return gitFor(ctx.root);
}
const hashes = (ctx: Ctx) => { if (!ctx.hashes?.length) throw new Error('No commit selected.'); return ctx.hashes; };
const one = (ctx: Ctx) => hashes(ctx)[0];

function activeRoot(): string {
  const r = LogViewProvider.current?.root || defaultRoot();
  if (!r) throw new Error('No Git repository is open.');
  return r;
}

async function confirm(message: string, detail: string, action: string) {
  return (await vscode.window.showWarningMessage(message, { modal: true, detail }, action)) === action;
}
const progress = <T>(title: string, fn: () => Promise<T>) => vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, fn);

async function input(title: string, value = '', prompt = 'Name') {
  const v = await vscode.window.showInputBox({
    title, value, prompt,
    validateInput: s => !s.trim() ? 'Please enter a name.' : /\s/.test(s.trim()) ? 'Spaces aren\'t allowed.' : s.startsWith('-') ? 'Can\'t start with "-".' : undefined,
  });
  return v?.trim();
}

/** Multi-line message editor: a dialog inside the log when available, an input box otherwise. */
async function askMessage(ctx: Ctx, title: string, value: string, ok = 'OK'): Promise<string | undefined> {
  const c = ctx.vid ? LogController.all.get(ctx.vid) : undefined;
  const msg = c ? await c.prompt(title, value, ok) : await vscode.window.showInputBox({ title, value });
  return msg?.trim() ? msg : undefined;
}

const currentBranch = (git: Git) => git.run(['symbolic-ref', '--short', '-q', 'HEAD']).then(s => s.trim(), () => '');
const remotesContaining = (git: Git, h: string) =>
  git.run(['for-each-ref', '--contains', h, '--format=%(refname:short)', 'refs/remotes']).then(s => s.split('\n').filter(Boolean));

async function upstreamOf(git: Git, branch: string) {
  const [remote, ref, track] = (await git.run(['for-each-ref', '--format=%(upstream:remotename)%1f%(upstream:remoteref)%1f%(upstream)', `refs/heads/${branch}`])).trim().split('\x1f');
  return remote && ref ? { remote, ref, track } : undefined;
}

async function pickRemote(git: Git): Promise<string | undefined> {
  const rs = (await git.run(['remote'])).split('\n').filter(Boolean);
  if (!rs.length) throw new Error('This repository has no remote yet. Add one first (Git: Add Remote…).');
  return rs.length === 1 ? rs[0] : vscode.window.showQuickPick(rs, { title: 'Which remote?' });
}

function pausedNotice(what: string) {
  vscode.window.showWarningMessage(`${what} paused because of conflicts. Resolve them, then click Continue in the Git log.`, 'Resolve Conflicts')
    .then(c => c && vscode.commands.executeCommand('workbench.view.scm'));
}

/** Runs a git command that may stop for conflicts. Returns false when it paused. */
async function mayPause(git: Git, args: string[], what: string): Promise<boolean> {
  try {
    await git.run(args);
    return true;
  } catch (e) {
    if (!(await repoState(git))) throw e;
    pausedNotice(what);
    return false;
  }
}

/** Checkout that offers to stash conflicting local changes and re-apply them afterwards. */
async function smartCheckout(git: Git, args: string[]): Promise<boolean> {
  try {
    await git.run(args);
    return true;
  } catch (e) {
    if (!/would be overwritten|commit your changes or stash them/i.test(String(e))) throw e;
    if (!(await confirm('Your local changes are in the way', 'Gitwright can stash them, check out, and then re-apply them.', 'Stash and Check Out'))) return false;
    await git.run(['stash', 'push', '--include-untracked', '-m', 'Gitwright: smart checkout']);
    try {
      await git.run(args);
    } catch (err) {
      await git.run(['stash', 'pop']);
      throw err;
    }
    await git.run(['stash', 'pop']).catch(() =>
      vscode.window.showWarningMessage('Checked out, but re-applying your changes caused conflicts. Resolve them; your changes are also kept in the stash.'));
    return true;
  }
}

async function forcePush(root: string) {
  const r = repoFor(root);
  if (!r) return;
  await progress('Force pushing (with lease)…', () => r.push(undefined, undefined, false, ForcePushMode.ForceWithLease));
  toast('Force pushed');
  refreshAll(root);
}
const forcePushButton = (root: string, pushed: string[]) => (pushed.length ? [{ label: 'Force Push', run: () => forcePush(root) }] : []);

/** Shows `message` with an Undo button that resets the branch to where it was. */
function offerUndo(git: Git, root: string, oldHead: string, message: string, mode: Mode, extra: { label: string; run: () => Promise<unknown> }[] = []) {
  refreshAll(root);
  void (async () => {
    const newHead = await head(git);
    const pick = await vscode.window.showInformationMessage(message, 'Undo', ...extra.map(e => e.label));
    if (pick === 'Undo') {
      if ((await head(git)) !== newHead) throw new Error('The branch has changed since then, so Undo was skipped to protect your newer work.');
      await git.run(['reset', `--${mode}`, oldHead]);
      toast('Undone');
      refreshAll(root);
    } else await extra.find(e => e.label === pick)?.run();
  })().catch(report);
}

async function confirmPushed(pushed: string[]) {
  return !pushed.length || confirm(
    'These commits are already pushed',
    `They are on ${pushed.slice(0, 3).join(', ')}${pushed.length > 3 ? ' and more' : ''}. Rewriting them means you'll have to force-push afterwards, which can disrupt anyone else working on that branch.`,
    'Rewrite Anyway',
  );
}

async function applyPlan(git: Git, root: string, ch: Chain, plan: Entry[], done: string, mode: Mode = 'keep', oldHead = ch.head) {
  const res = await progress('Rewriting history…', () => rewrite(git, ch.base, plan, ch.head));
  refreshAll(root);
  if (res === 'paused') {
    vscode.window.showWarningMessage('Rebase paused. Resolve conflicts or finish your edit, then click Continue in the Git log.', 'Open Source Control')
      .then(c => c && vscode.commands.executeCommand('workbench.view.scm'));
    return;
  }
  offerUndo(git, root, oldHead, done, mode, forcePushButton(root, ch.pushed));
}

/** Common flow for history edits: validate the chain, warn about pushed commits, build a plan, run it. */
async function rewriteHistory(ctx: Ctx, hs: string[], done: string, build: (es: Entry[], cs: ChainCommit[]) => Promise<Entry[] | undefined> | Entry[] | undefined) {
  const git = repo(ctx);
  const ch = await chain(git, hs);
  if (!(await confirmPushed(ch.pushed))) return;
  const plan = await build(picks(ch.commits), ch.commits);
  if (plan) await applyPlan(git, ctx.root, ch, plan, done);
}

function openDiff(root: string, f: { path: string; old?: string; from: string; to: string }, preview = false) {
  const right = f.to ? revUri(root, f.to, f.path) : fileUri(root, f.path);
  const title = `${path.posix.basename(f.path)} (${short(f.from)} ↔ ${f.to ? short(f.to) : 'Working Tree'})`;
  return vscode.commands.executeCommand('vscode.diff', revUri(root, f.from, f.old ?? f.path), right, title, { preview, preserveFocus: preview });
}

async function openChanges(root: string, title: string, files: Change[]) {
  if (!files.length) return void vscode.window.showInformationMessage('No file changes.');
  await vscode.commands.executeCommand('vscode.changes', title, files.map(f => [
    fileUri(root, f.path),
    f.st === 'A' ? undefined : revUri(root, f.from, f.old ?? f.path),
    f.st === 'D' ? undefined : f.to ? revUri(root, f.to, f.path) : fileUri(root, f.path),
  ]));
}

async function applyPatch(git: Git, ctx: Ctx, reverse: boolean) {
  const files = [...new Set([ctx.old, ctx.path].filter(Boolean) as string[])];
  const patch = await git.run(['diff', '--full-index', '--binary', '-M', ctx.from!, ...(ctx.to ? [ctx.to] : []), '--', ...files]);
  if (!patch.trim()) return toast('Nothing to apply');
  const args = ['apply', ...(reverse ? ['-R'] : []), '--whitespace=nowarn'];
  try {
    await git.run([...args, '-'], { input: patch });
  } catch {
    await git.run([...args, '--3way', '-'], { input: patch });
  }
  toast(reverse ? 'Change reverted in your working tree' : 'Change applied to your working tree');
}

function openHistory(uri: vscode.Uri | undefined, lines?: [number, number]) {
  uri ??= vscode.window.activeTextEditor?.document.uri;
  if (uri?.scheme === 'gitwright') uri = uri.with({ scheme: 'file', query: '' });
  if (!uri || uri.scheme !== 'file') throw new Error('Open a file to see its history.');
  const r = api.getRepository(uri);
  if (!r) throw new Error('This file isn\'t in a Git repository.');
  const root = r.rootUri.fsPath, file = rel(root, uri.fsPath), name = path.basename(uri.fsPath);
  return { root, file, name, open: (follow: boolean) => openLogPanel(
    `History: ${name}${lines ? `:${lines[0]}${lines[1] > lines[0] ? `–${lines[1]}` : ''}` : ''}`,
    { paths: file ? [file] : [], follow, lines }, root) };
}

// ---------- branch actions (shared by the branches pane and the Branches… quick pick) ----------

const REF_ACTIONS: { id: string; label: (c: Ctx) => string; when: (c: Ctx) => boolean }[] = [
  { id: 'checkout', label: () => '$(check) Checkout', when: c => !c.glCur },
  { id: 'newBranchFrom', label: c => `$(add) New Branch from ${c.name}…`, when: () => true },
  { id: 'checkoutAndRebase', label: () => '$(git-pull-request) Checkout and Rebase onto Current', when: c => c.glKind === 'local' && !c.glCur },
  { id: 'compareWithCurrent', label: () => '$(diff) Compare with Current', when: c => !c.glCur },
  { id: 'diffWithWorkingTree', label: () => '$(diff-multiple) Show Diff with Working Tree', when: () => true },
  { id: 'rebaseOnto', label: c => `$(git-merge) Rebase Current onto ${c.name}`, when: c => !c.glCur },
  { id: 'mergeInto', label: c => `$(git-merge) Merge ${c.name} into Current`, when: c => !c.glCur },
  { id: 'pullRebase', label: () => '$(repo-pull) Pull into Current Using Rebase', when: c => c.glKind === 'remote' },
  { id: 'pullMerge', label: () => '$(repo-pull) Pull into Current Using Merge', when: c => c.glKind === 'remote' },
  { id: 'pushRef', label: () => '$(repo-push) Push…', when: c => c.glKind === 'local' || c.glKind === 'tag' },
  { id: 'renameBranch', label: () => '$(edit) Rename…', when: c => c.glKind === 'local' },
  { id: 'deleteRef', label: () => '$(trash) Delete', when: c => !c.glCur && c.glKind !== 'head' },
];

export function registerCommands(context: vscode.ExtensionContext) {
  const reg = (id: string, fn: (ctx: Ctx, ...rest: any[]) => unknown) =>
    context.subscriptions.push(vscode.commands.registerCommand(`gitwright.${id}`, async (...a: any[]) => {
      try { await fn(...(a as [Ctx])); } catch (e) { report(e); }
    }));

  // ----- views -----
  reg('showLog', () => LogViewProvider.focus());
  reg('openLogInEditor', () => openLogPanel('Git Log', undefined, activeRoot()));
  reg('refresh', () => refreshAll(undefined, true));
  reg('initRepo', () => vscode.commands.executeCommand('git.init'));
  reg('showFileHistory', async (uri?: any) => { // explorer and editor menus pass a Uri
    const h = openHistory(uri);
    const isFile = !!h.file && ((await vscode.workspace.fs.stat(fileUri(h.root, h.file))).type & vscode.FileType.File) !== 0;
    h.open(isFile);
  });
  reg('showSelectionHistory', () => {
    const ed = vscode.window.activeTextEditor;
    if (!ed) throw new Error('Open a file and select some lines first.');
    const s = ed.selection, start = s.start.line + 1;
    const end = Math.max(start, s.end.line + (s.end.character === 0 && s.end.line > s.start.line ? 0 : 1));
    openHistory(ed.document.uri, [start, end]).open(false);
  });
  reg('toggleBlame', () => toggleBlame(vscode.window.activeTextEditor));
  reg('revealCommit', async (root: any, hash: string) => {
    if (!roots().includes(root) || !HASH.test(hash)) return;
    await (await LogViewProvider.focus()).show(root, hash);
  });
  reg('blameDiff', (root: any, hash: string, file: string) => {
    if (roots().includes(root) && HASH.test(hash)) return openDiff(root, { path: file, from: `${hash}^`, to: hash });
  });

  // ----- remote -----
  reg('fetch', async () => {
    const root = activeRoot();
    await progress('Fetching all remotes…', () => repoFor(root)!.fetch({ all: true }));
    toast('Fetched');
    refreshAll(root);
  });
  reg('pull', async () => {
    const root = activeRoot();
    await progress('Pulling…', () => repoFor(root)!.pull());
    toast('Pulled');
    refreshAll(root);
  });
  reg('push', async () => {
    const root = activeRoot(), git = gitFor(root), r = repoFor(root)!;
    const branch = await currentBranch(git);
    if (!branch) throw new Error('HEAD is detached. Check out a branch to push it.');
    if (await upstreamOf(git, branch)) await progress(`Pushing ${branch}…`, () => r.push());
    else {
      const remote = await pickRemote(git);
      if (!remote) return;
      await progress(`Publishing ${branch} to ${remote}…`, () => r.push(remote, branch, true));
    }
    toast('Pushed');
    refreshAll(root);
  });

  // ----- commits -----
  reg('copyHash', async ctx => {
    await vscode.env.clipboard.writeText(hashes(ctx).join(' '));
    toast(hashes(ctx).length === 1 ? 'Copied hash' : `Copied ${hashes(ctx).length} hashes`);
  });
  reg('createPatch', async ctx => {
    const git = repo(ctx), hs = [...hashes(ctx)].reverse();
    const parts: string[] = [];
    for (const h of hs) parts.push(await git.run(['format-patch', '--stdout', '-1', h]));
    const uri = await vscode.window.showSaveDialog({ defaultUri: fileUri(ctx.root, `${short(hs[hs.length - 1])}.patch`), filters: { Patch: ['patch', 'diff'] } });
    if (uri) { await vscode.workspace.fs.writeFile(uri, Buffer.from(parts.join(''))); toast(`Saved ${path.basename(uri.fsPath)}`); }
  });
  reg('showChanges', async ctx => {
    const git = repo(ctx), hs = hashes(ctx);
    const title = hs.length === 1 ? `${short(hs[0])} ${(await git.run(['log', '-1', '--format=%s', hs[0]])).trim()}` : `${hs.length} Commits`;
    await openChanges(ctx.root, title, await unionChanges(git, hs));
  });
  reg('compareVersions', async ctx => {
    const git = repo(ctx), [newer, older] = hashes(ctx);
    await openChanges(ctx.root, `${short(older)} ↔ ${short(newer)}`, await diffChanges(git, older, newer));
  });
  reg('compareWithLocal', async ctx => {
    const git = repo(ctx), h = one(ctx);
    await openChanges(ctx.root, `${short(h)} ↔ Working Tree`, await diffChanges(git, h));
  });
  reg('showRepoAtRevision', async ctx => {
    const git = repo(ctx), h = one(ctx);
    const files = (await git.run(['ls-tree', '-r', '--name-only', '-z', h])).split('\0').filter(Boolean);
    const pick = await vscode.window.showQuickPick(
      files.map(f => ({ label: path.posix.basename(f), description: path.posix.dirname(f) === '.' ? '' : path.posix.dirname(f), f })),
      { title: `Files at ${short(h)}`, placeHolder: 'Type to search files', matchOnDescription: true });
    if (pick) await vscode.window.showTextDocument(revUri(ctx.root, h, pick.f), { preview: true });
  });
  reg('openInBrowser', async ctx => {
    const git = repo(ctx), h = one(ctx);
    const rs = (await git.run(['remote'])).split('\n').filter(Boolean);
    const remote = rs.includes('origin') ? 'origin' : rs[0];
    if (!remote) throw new Error('This repository has no remote.');
    const url = webUrl(await git.run(['remote', 'get-url', remote]), h);
    if (!url) throw new Error(`Can't build a web link for the remote "${remote}".`);
    await vscode.env.openExternal(vscode.Uri.parse(url));
  });
  reg('checkoutRevision', async ctx => {
    const git = repo(ctx), h = one(ctx);
    if (await smartCheckout(git, ['checkout', '--detach', h])) toast(`Checked out ${short(h)} (detached HEAD)`);
    refreshAll(ctx.root);
  });
  reg('cherryPick', async ctx => {
    const git = repo(ctx), hs = [...hashes(ctx)].reverse();
    const merges = (await git.run(['rev-list', '--no-walk', '--min-parents=2', ...hs])).trim();
    const old = await head(git);
    if (await mayPause(git, ['cherry-pick', ...(merges ? ['-m', '1'] : []), ...hs], 'Cherry-pick')) offerUndo(git, ctx.root, old, `Cherry-picked ${plural(hs.length, 'commit')}.`, 'keep');
    refreshAll(ctx.root);
  });
  const revert = async (ctx: Ctx) => {
    const git = repo(ctx), hs = hashes(ctx), old = await head(git);
    for (const h of hs) {
      const merge = (await git.run(['rev-list', '--parents', '-n1', h])).trim().split(' ').length > 2;
      if (!(await mayPause(git, ['revert', '--no-edit', ...(merge ? ['-m', '1'] : []), h], 'Revert'))) return refreshAll(ctx.root);
    }
    offerUndo(git, ctx.root, old, `Reverted ${plural(hs.length, 'commit')}.`, 'keep');
  };
  reg('revertCommit', revert);
  reg('revertCommits', revert);
  for (const mode of ['soft', 'mixed', 'hard', 'keep'] as const) {
    reg(`reset${mode[0].toUpperCase()}${mode.slice(1)}`, async ctx => {
      const git = repo(ctx), h = one(ctx), old = await head(git);
      if (mode === 'hard' && !(await confirm(`Reset hard to ${short(h)}?`, 'All uncommitted changes will be discarded, and later commits will leave this branch. The commits can be restored with Undo; uncommitted changes cannot.', 'Reset Hard'))) return;
      await git.run(['reset', `--${mode}`, h]);
      offerUndo(git, ctx.root, old, `Branch reset to ${short(h)} (${mode}).`, mode === 'soft' ? 'soft' : mode === 'mixed' ? 'mixed' : 'keep');
    });
  }
  reg('undoCommit', async ctx => {
    const git = repo(ctx), h = one(ctx);
    if (h !== (await head(git))) throw new Error('Only the latest commit can be undone.');
    if ((await git.run(['rev-list', '--parents', '-n1', h])).trim().split(' ').length < 2) throw new Error('The first commit of a repository can\'t be undone.');
    if (!(await confirmPushed(await remotesContaining(git, h)))) return;
    await git.run(['reset', '--soft', 'HEAD~1']);
    offerUndo(git, ctx.root, h, 'Commit undone. Its changes are staged, ready to edit and commit again.', 'soft');
  });
  reg('reword', async ctx => {
    const git = repo(ctx), h = one(ctx);
    if (h === (await head(git))) {
      const pushed = await remotesContaining(git, h);
      if (!(await confirmPushed(pushed))) return;
      const body = (await git.run(['log', '-1', '--format=%B', h])).trimEnd();
      const msg = await askMessage(ctx, 'Edit Commit Message', body, 'Save');
      if (!msg || msg.trimEnd() === body) return;
      await git.run(['commit', '--amend', '--only', '--allow-empty', '-F', '-'], { input: msg });
      return offerUndo(git, ctx.root, h, 'Commit message updated.', 'soft', forcePushButton(ctx.root, pushed));
    }
    await rewriteHistory(ctx, [h], 'Commit message updated.', async (es, cs) => {
      const body = cs.find(c => c.h === h)!.b;
      const msg = await askMessage(ctx, 'Edit Commit Message', body, 'Save');
      return msg && msg.trimEnd() !== body ? es.map(e => (e.hash === h ? { ...e, message: msg } : e)) : undefined;
    });
  });
  const intoParent = (squash: boolean) => async (ctx: Ctx) => {
    const git = repo(ctx), h = one(ctx);
    const [p, ...more] = (await git.run(['rev-list', '--parents', '-n1', h])).trim().split(' ').slice(1);
    if (!p) throw new Error('This is the first commit; there is no previous commit to combine it with.');
    if (more.length) throw new Error('Merge commits can\'t be combined with their parent.');
    await rewriteHistory(ctx, [h, p], `${squash ? 'Squashed' : 'Fixed up'} ${short(h)} into ${short(p)}.`, async (es, cs) => {
      if (!squash) return foldInto(es, [h], p);
      const msg = await askMessage(ctx, 'Squash into Previous Commit', joinMessages(cs.filter(c => c.h === p || c.h === h)), 'Squash');
      return msg ? foldInto(es, [h], p, msg) : undefined;
    });
  };
  reg('fixupIntoParent', intoParent(false));
  reg('squashIntoParent', intoParent(true));
  const stagedInto = (squash: boolean) => async (ctx: Ctx) => {
    const git = repo(ctx), target = one(ctx);
    const ch = await chain(git, [target]);
    if (!(await confirmPushed(ch.pushed))) return;
    let all = false;
    if (!(await git.run(['diff', '--cached', '--name-only'])).trim()) {
      if (!(await git.run(['diff', '--name-only'])).trim()) throw new Error('There are no local changes to add to this commit.');
      if (!(await confirm('Nothing is staged', 'Add all modified tracked files to this commit instead?', 'Use All Changes'))) return;
      all = true;
    }
    let message: string | undefined;
    if (squash) {
      message = await askMessage(ctx, `Squash Changes into ${short(target)}`, ch.commits[0].b, 'Squash');
      if (!message) return;
    }
    await git.run(['commit', ...(all ? ['-a'] : []), `--fixup=${target}`]);
    const fix = await head(git), ch2 = await chain(git, [target]);
    await applyPlan(git, ctx.root, ch2, foldInto(picks(ch2.commits), [fix], target, message), `Your changes were added to ${short(target)}.`, 'soft', ch.head);
  };
  reg('fixupStaged', stagedInto(false));
  reg('squashStaged', stagedInto(true));
  const meldSelected = (squash: boolean) => async (ctx: Ctx) => {
    const hs = hashes(ctx);
    if (hs.length < 2) throw new Error('Select at least two commits.');
    await rewriteHistory(ctx, hs, `${squash ? 'Squashed' : 'Fixed up'} ${hs.length} commits.`, async (es, cs) => {
      const sel = cs.filter(c => hs.includes(c.h));
      let message: string | undefined;
      if (squash) {
        message = await askMessage(ctx, `Squash ${hs.length} Commits`, joinMessages(sel), 'Squash');
        if (!message) return;
      }
      return foldInto(es, sel.slice(1).map(c => c.h), sel[0].h, message);
    });
  };
  reg('squashCommits', meldSelected(true));
  reg('fixupCommits', meldSelected(false));
  const drop = async (ctx: Ctx) => {
    const hs = hashes(ctx);
    await rewriteHistory(ctx, hs, `Dropped ${plural(hs.length, 'commit')}.`, async es =>
      (await confirm(`Drop ${hs.length === 1 ? 'this commit' : `${hs.length} commits`}?`, 'Their changes will be removed from the branch. You can undo this right afterwards.', 'Drop'))
        ? es.map(e => (hs.includes(e.hash) ? { ...e, action: 'drop' as const } : e)) : undefined);
  };
  reg('dropCommit', drop);
  reg('dropCommits', drop);
  reg('interactiveRebase', async ctx => {
    const git = repo(ctx), ch = await chain(git, [one(ctx)]);
    if (!(await confirmPushed(ch.pushed))) return;
    openRebaseEditor(ch, await currentBranch(git) || null, plan => applyPlan(git, ctx.root, ch, plan, 'Rebase finished.'));
  });
  reg('dnd', async ctx => {
    const src = hashes(ctx), target = ctx.target;
    if (!target || src.includes(target)) return;
    repo(ctx);
    const onto = ctx.zone === 'onto';
    const done = onto ? `${ctx.alt ? 'Squashed' : 'Fixed up'} ${plural(src.length, 'commit')} into ${short(target)}.` : `Moved ${plural(src.length, 'commit')}.`;
    await rewriteHistory(ctx, [...src, target], done, async (es, cs) => {
      if (!onto) return move(es, src, target, ctx.zone === 'above');
      if (!ctx.alt) return foldInto(es, src, target);
      const group = [cs.find(c => c.h === target)!, ...cs.filter(c => src.includes(c.h))];
      const msg = await askMessage(ctx, `Squash into ${short(target)}`, joinMessages(group), 'Squash');
      return msg ? foldInto(es, src, target, msg) : undefined;
    });
  });
  reg('pushUpToHere', async ctx => {
    const git = repo(ctx), h = one(ctx), branch = await currentBranch(git);
    if (!branch) throw new Error('HEAD is detached. Check out a branch first.');
    const up = await upstreamOf(git, branch);
    if (!up) throw new Error(`${branch} has no upstream yet. Push the branch once to set one up.`);
    await git.run(['merge-base', '--is-ancestor', h, 'HEAD']).catch(() => { throw new Error(`${short(h)} isn't part of ${branch}.`); });
    const count = +(await git.run(['rev-list', '--count', `${up.track}..${h}`]).catch(() => '0'));
    if (!count) return void vscode.window.showInformationMessage(`Everything up to ${short(h)} is already on ${up.remote}.`);
    const dest = up.ref.replace(/^refs\/heads\//, '');
    if (!(await confirm(`Push ${plural(count, 'commit')} to ${up.remote}/${dest}?`, `Everything up to and including ${short(h)} is pushed. Newer commits stay local.`, 'Push'))) return;
    await progress('Pushing…', () => repoFor(ctx.root)!.push(up.remote, `${h}:${up.ref}`));
    toast(`Pushed up to ${short(h)}`);
    refreshAll(ctx.root);
  });
  reg('rebaseOntoCommit', async ctx => {
    const git = repo(ctx), h = one(ctx), old = await head(git);
    if (await mayPause(git, ['rebase', '--autostash', h], 'Rebase')) offerUndo(git, ctx.root, old, `Rebased onto ${short(h)}.`, 'keep');
  });
  reg('newBranch', async ctx => {
    const git = repo(ctx), h = one(ctx);
    const name = await input(`New Branch at ${short(h)}`, '', 'Branch name (it will be checked out)');
    if (name && (await smartCheckout(git, ['checkout', '-b', name, h]))) toast(`Created and checked out ${name}`);
    refreshAll(ctx.root);
  });
  reg('newTag', async ctx => {
    const git = repo(ctx), h = one(ctx);
    const name = await input(`New Tag at ${short(h)}`, '', 'Tag name');
    if (!name) return;
    await git.run(['tag', name, h]);
    refreshAll(ctx.root);
    const c = await vscode.window.showInformationMessage(`Created tag ${name}.`, 'Push Tag');
    if (c) await vscode.commands.executeCommand('gitwright.pushRef', { root: ctx.root, name, glKind: 'tag' });
  });

  // ----- branches & tags -----
  reg('branches', async () => {
    const root = activeRoot(), git = gitFor(root), { refs: rs } = await refs(git);
    type Item = vscode.QuickPickItem & { ref?: Ref; act?: 'new' | 'rev' };
    const sep = (label: string): Item => ({ label, kind: vscode.QuickPickItemKind.Separator });
    const item = (r: Ref): Item => ({
      label: `$(${r.k === 'tag' ? 'tag' : r.cur ? 'check' : r.k === 'remote' ? 'cloud' : 'git-branch'}) ${r.s}`,
      description: [r.cur && 'current', r.ah && `↑${r.ah}`, r.bh && `↓${r.bh}`].filter(Boolean).join('  '),
      ref: r,
    });
    const of = (k: Ref['k']) => rs.filter(r => r.k === k).map(item);
    const pick = await vscode.window.showQuickPick<Item>([
      { label: '$(add) New Branch…', act: 'new' }, { label: '$(git-commit) Checkout Tag or Revision…', act: 'rev' },
      sep('Local'), ...of('local'), sep('Remote'), ...of('remote'), sep('Tags'), ...of('tag'),
    ], { title: 'Branches', placeHolder: 'Pick a branch or type to search', matchOnDescription: true });
    if (!pick) return;
    if (pick.act === 'new') return vscode.commands.executeCommand('gitwright.newBranchFrom', { root, glKind: 'head', name: 'HEAD' });
    if (pick.act === 'rev') {
      const rev = await input('Checkout Tag or Revision', '', 'A tag, branch or commit hash');
      if (rev && (await smartCheckout(git, ['checkout', rev]))) toast(`Checked out ${rev}`);
      return refreshAll(root);
    }
    const r = pick.ref!, ctx: Ctx = { root, ref: r.n, name: r.s, remote: r.r, glKind: r.k, glCur: !!r.cur };
    const act = await vscode.window.showQuickPick(REF_ACTIONS.filter(a => a.when(ctx)).map(a => ({ label: a.label(ctx), id: a.id })), { title: r.s });
    if (act) await vscode.commands.executeCommand(`gitwright.${act.id}`, ctx);
  });
  reg('checkout', async ctx => {
    const git = repo(ctx), name = ctx.name!;
    if (ctx.glKind === 'remote') {
      const local = name.slice((ctx.remote ? ctx.remote.length : name.indexOf('/')) + 1);
      const exists = await git.run(['rev-parse', '--verify', '-q', `refs/heads/${local}`]).then(() => true, () => false);
      if (await smartCheckout(git, exists ? ['checkout', local] : ['checkout', '--track', name])) toast(exists ? `Checked out your existing local ${local}` : `Checked out ${local}, tracking ${name}`);
    } else if (await smartCheckout(git, ['checkout', ctx.glKind === 'tag' ? `refs/tags/${name}` : name])) toast(`Checked out ${name}`);
    refreshAll(ctx.root);
  });
  reg('newBranchFrom', async ctx => {
    const git = repo(ctx), base = ctx.glKind === 'head' ? 'HEAD' : ctx.name!;
    const suggestion = ctx.glKind === 'remote' && ctx.remote ? base.slice(ctx.remote.length + 1) : '';
    const name = await input(`New Branch from ${base}`, suggestion, 'Branch name (it will be checked out)');
    if (name && (await smartCheckout(git, ['checkout', '-b', name, base]))) toast(`Created and checked out ${name}`);
    refreshAll(ctx.root);
  });
  reg('checkoutAndRebase', async ctx => {
    const git = repo(ctx), cur = await currentBranch(git);
    if (!cur) throw new Error('HEAD is detached, so there is no current branch to rebase onto.');
    const old = (await git.run(['rev-parse', `refs/heads/${ctx.name}`])).trim();
    if (await mayPause(git, ['rebase', '--autostash', cur, ctx.name!], 'Rebase')) offerUndo(git, ctx.root, old, `Checked out ${ctx.name} and rebased it onto ${cur}.`, 'keep');
  });
  const integrate = (how: 'rebase' | 'merge', fetchFirst: boolean) => async (ctx: Ctx) => {
    const git = repo(ctx), name = ctx.name!;
    if (fetchFirst && ctx.remote) await progress(`Fetching ${name}…`, () => repoFor(ctx.root)!.fetch({ remote: ctx.remote, ref: name.slice(ctx.remote!.length + 1) }));
    const old = await head(git);
    const ok = await mayPause(git, how === 'rebase' ? ['rebase', '--autostash', name] : ['merge', '--no-edit', name], how === 'rebase' ? 'Rebase' : 'Merge');
    if (!ok) return refreshAll(ctx.root);
    if ((await head(git)) === old) { toast('Already up to date'); return refreshAll(ctx.root); }
    offerUndo(git, ctx.root, old, how === 'rebase' ? `Rebased onto ${name}.` : `Merged ${name}.`, 'keep');
  };
  reg('rebaseOnto', integrate('rebase', false));
  reg('mergeInto', integrate('merge', false));
  reg('pullRebase', integrate('rebase', true));
  reg('pullMerge', integrate('merge', true));
  reg('compareWithCurrent', async ctx => {
    repo(ctx);
    const c = (ctx.vid && LogController.all.get(ctx.vid)) || (await LogViewProvider.focus());
    await c.setFilter({ branch: `HEAD..${ctx.name}` });
    toast(`Showing commits on ${ctx.name} that aren't on the current branch`);
  });
  reg('diffWithWorkingTree', async ctx => {
    const git = repo(ctx), base = ctx.glKind === 'head' ? 'HEAD' : ctx.name!;
    await openChanges(ctx.root, `${base} ↔ Working Tree`, await diffChanges(git, base));
  });
  reg('renameBranch', async ctx => {
    const git = repo(ctx), name = await input(`Rename ${ctx.name}`, ctx.name, 'New branch name');
    if (!name || name === ctx.name) return;
    await git.run(['branch', '-m', ctx.name!, name]);
    toast(`Renamed to ${name}`);
    refreshAll(ctx.root);
  });
  reg('pushRef', async ctx => {
    const git = repo(ctx), r = repoFor(ctx.root)!, name = ctx.name!;
    if (ctx.glKind === 'tag') {
      const remote = await pickRemote(git);
      if (remote) await progress(`Pushing tag ${name}…`, () => r.push(remote, `refs/tags/${name}`));
    } else {
      const up = await upstreamOf(git, name);
      if (up) await progress(`Pushing ${name}…`, () => r.push(up.remote, `${name}:${up.ref}`));
      else {
        const remote = await pickRemote(git);
        if (!remote) return;
        await progress(`Publishing ${name}…`, () => r.push(remote, name, true));
      }
    }
    toast(`Pushed ${name}`);
    refreshAll(ctx.root);
  });
  reg('deleteRef', async ctx => {
    const git = repo(ctx), name = ctx.name!;
    if (ctx.glKind === 'remote') {
      const remote = ctx.remote ?? name.split('/')[0], branch = name.slice(remote.length + 1);
      if (!(await confirm(`Delete ${branch} on ${remote}?`, 'This removes the branch from the remote for everyone.', 'Delete Remote Branch'))) return;
      await progress(`Deleting ${name}…`, () => repoFor(ctx.root)!.push(remote, `:refs/heads/${branch}`));
      toast(`Deleted ${name}`);
      return refreshAll(ctx.root);
    }
    const ref = ctx.glKind === 'tag' ? `refs/tags/${name}` : `refs/heads/${name}`;
    const was = (await git.run(['rev-parse', ref])).trim();
    if (ctx.glKind === 'tag') await git.run(['tag', '-d', name]);
    else {
      try {
        await git.run(['branch', '-d', name]);
      } catch (e) {
        if (!/not fully merged/i.test(String(e))) throw e;
        if (!(await confirm(`${name} is not fully merged`, 'Some of its commits are on no other branch. You can still restore the branch right after deleting it.', 'Delete Anyway'))) return;
        await git.run(['branch', '-D', name]);
      }
    }
    refreshAll(ctx.root);
    const c = await vscode.window.showInformationMessage(`Deleted ${ctx.glKind === 'tag' ? 'tag' : 'branch'} ${name}.`, 'Restore');
    if (c) { await git.run(['update-ref', ref, was]); toast(`Restored ${name}`); refreshAll(ctx.root); }
  });
  const toggleFavorite = async (ctx: Ctx) => {
    repo(ctx);
    const all = ext.globalState.get<Record<string, string[]>>('gitwright.favorites', {});
    const cur = all[ctx.root] ?? ['refs/heads/main', 'refs/heads/master'];
    const next = cur.includes(ctx.ref!) ? cur.filter(x => x !== ctx.ref) : [...cur, ctx.ref!];
    await ext.globalState.update('gitwright.favorites', { ...all, [ctx.root]: next });
    refreshAll(ctx.root);
  };
  reg('favorite', toggleFavorite);
  reg('unfavorite', toggleFavorite);

  // ----- files in the details pane -----
  reg('fileDiff', ctx => { repo(ctx); return openDiff(ctx.root, ctx as Required<Ctx>, !!ctx.preview); });
  reg('fileCompareLocal', ctx => {
    repo(ctx);
    return vscode.commands.executeCommand('vscode.diff', revUri(ctx.root, ctx.to!, ctx.path!), fileUri(ctx.root, ctx.path!), `${path.posix.basename(ctx.path!)} (${short(ctx.to!)} ↔ Working Tree)`);
  });
  reg('fileCompareBeforeLocal', ctx => {
    repo(ctx);
    return vscode.commands.executeCommand('vscode.diff', revUri(ctx.root, ctx.from!, ctx.old ?? ctx.path!), fileUri(ctx.root, ctx.path!), `${path.posix.basename(ctx.path!)} (${short(ctx.from!)} ↔ Working Tree)`);
  });
  reg('fileOpenRevision', ctx => {
    repo(ctx);
    const deleted = ctx.st === 'D';
    return vscode.window.showTextDocument(revUri(ctx.root, deleted ? ctx.from! : ctx.to!, deleted ? ctx.old ?? ctx.path! : ctx.path!), { preview: true });
  });
  reg('fileOpen', ctx => { repo(ctx); return vscode.commands.executeCommand('vscode.open', fileUri(ctx.root, ctx.path!)); });
  reg('fileHistory', async ctx => { repo(ctx); await vscode.commands.executeCommand('gitwright.showFileHistory', fileUri(ctx.root, ctx.path!)); });
  reg('fileRevert', ctx => applyPatch(repo(ctx), ctx, true));
  reg('fileCherryPick', ctx => applyPatch(repo(ctx), ctx, false));
  reg('fileGetFromRevision', async ctx => {
    const git = repo(ctx), file = ctx.path!;
    if ((await git.run(['status', '--porcelain', '--', file])).trim()
      && !(await confirm(`Replace your local ${path.posix.basename(file)}?`, 'Your uncommitted changes to this file will be lost.', 'Replace'))) return;
    await git.run(['restore', `--source=${ctx.to}`, '--worktree', '--', file]);
    toast(`${path.posix.basename(file)} now matches ${short(ctx.to!)}`);
  });

  // ----- operation in progress (banner buttons) -----
  reg('repoOp', async ctx => {
    const git = repo(ctx), st = await repoState(git);
    if (!st) return refreshAll(ctx.root);
    const label = { rebase: 'Rebase', merge: 'Merge', 'cherry-pick': 'Cherry-pick', revert: 'Revert' }[st.kind];
    if (ctx.op === 'resolve') return vscode.commands.executeCommand('workbench.view.scm');
    if (ctx.op === 'abort') {
      await git.run([st.kind, '--abort']);
      toast(`${label} aborted`);
    } else if (ctx.op === 'skip') {
      await mayPause(git, [st.kind, '--skip'], label);
    } else if (ctx.op === 'continue') {
      if (st.conflicts) throw new Error(`${plural(st.conflicts, 'file')} still ${st.conflicts === 1 ? 'has' : 'have'} conflicts. Resolve and stage ${st.conflicts === 1 ? 'it' : 'them'} first.`);
      if (st.edit && (await git.run(['diff', '--cached', '--name-only'])).trim()) await git.run(['commit', '--amend', '--no-edit']);
      if ((await mayPause(git, [st.kind, '--continue'], label)) && !(await repoState(git))) toast(`${label} finished`);
    }
    refreshAll(ctx.root);
  });
}
