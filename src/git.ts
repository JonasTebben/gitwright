// Everything that talks to git. No `vscode` import, so all of it runs under plain `node --test`.
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export type Log = (level: 'trace' | 'info' | 'error', message: string) => void;

const READ_ONLY = new Set(['log', 'for-each-ref', 'rev-parse', 'show', 'diff', 'diff-tree', 'rev-list', 'blame', 'ls-tree', 'config', 'remote', 'merge-base', 'format-patch', 'symbolic-ref', 'status']);

export class Git {
  private dir?: Promise<string>;
  constructor(readonly gitPath: string, readonly root: string, private readonly log: Log = () => {}, private readonly env: NodeJS.ProcessEnv = {}) {}

  run(args: string[], opts: { input?: string; env?: NodeJS.ProcessEnv } = {}): Promise<string> {
    this.log(READ_ONLY.has(args[0]) ? 'trace' : 'info', `git ${args.join(' ')}`);
    return new Promise((resolve, reject) => {
      const p = spawn(this.gitPath, ['-c', 'core.quotePath=false', '-c', 'log.showSignature=false', ...args], {
        cwd: this.root,
        // GIT_EDITOR=":" is git's built-in no-op editor: continue/merge/revert keep their messages instead of hanging.
        env: { ...process.env, ...this.env, GIT_EDITOR: ':', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...opts.env },
      });
      const out: Buffer[] = [], err: Buffer[] = [];
      p.stdout.on('data', d => out.push(d));
      p.stderr.on('data', d => err.push(d));
      p.on('error', reject);
      p.on('close', code => {
        const stdout = Buffer.concat(out).toString('utf8'), stderr = Buffer.concat(err).toString('utf8').trim();
        if (code === 0) return resolve(stdout);
        this.log('error', stderr || stdout);
        reject(new Error(stderr.replace(/^(fatal|error): /gm, '') || stdout.trim() || `git ${args[0]} failed (exit code ${code}).`));
      });
      p.stdin.on('error', () => {}); // git may exit before reading stdin
      p.stdin.end(opts.input ?? '');
    });
  }

  gitDir(): Promise<string> {
    return (this.dir ??= this.run(['rev-parse', '--absolute-git-dir']).then(s => s.trim()));
  }
}

export const short = (h: string) => h.replace(/^([0-9a-f]{8})[0-9a-f]+/, '$1');
export const head = (git: Git) => git.run(['rev-parse', '--verify', '-q', 'HEAD']).then(s => s.trim(), () => '');
// Quotes for the POSIX sh that git uses for editors and `exec` lines (also on Windows, via Git for Windows).
export const shq = (s: string) => `'${s.replace(/\\/g, '/').replace(/'/g, `'\\''`)}'`;

// ---------- log ----------

export interface Commit { h: string; p: string[]; a: string; e: string; t: number; s: string; fp?: string; op?: string }
export interface Filter {
  text?: string; regex?: boolean; matchCase?: boolean; branch?: string; user?: string; since?: string; paths?: string[];
  firstParent?: boolean; noMerges?: boolean; topo?: boolean; follow?: boolean; lines?: [number, number];
}

export const LOG_FORMAT = '%x1e%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1f';

export function parseLog(out: string): Commit[] {
  return out.split('\x1e').slice(1).map(rec => {
    const [h, p, a, e, t, s, rest = ''] = rec.split('\x1f');
    const c: Commit = { h, p: p ? p.split(' ') : [], a, e, t: +t, s };
    const ns = rest.split('\0').map(x => x.trim()).filter(Boolean); // --follow --name-status -z tail: [status, path, (new path)]
    if (ns.length >= 2) {
      c.fp = ns[2] ?? ns[1];
      if (/^[RC]/.test(ns[0]) && ns[2]) c.op = ns[1];
    }
    return c;
  });
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function logArgs(f: Filter, skip: number, max: number): { args: string[]; graph: boolean } {
  const args = ['log', `--format=${LOG_FORMAT}`, f.topo ? '--topo-order' : '--date-order', `--skip=${skip}`, `-n${max}`];
  if (f.text) args.push(`--grep=${f.text}`);
  if (f.user) args.push(`--author=${f.regex ? escapeRegex(f.user) : f.user}`);
  if (f.text || f.user) args.push(f.regex ? '--extended-regexp' : '--fixed-strings', ...(f.matchCase ? [] : ['--regexp-ignore-case']));
  if (f.since) args.push(`--since=${f.since}`);
  if (f.firstParent) args.push('--first-parent');
  if (f.noMerges) args.push('--no-merges');
  const paths = f.paths?.filter(Boolean) ?? [];
  if (f.lines && paths[0]) args.push(`-L${f.lines[0]},${f.lines[1]}:${paths[0]}`, '-s');
  else if (f.follow) args.push('--follow', '--name-status', '-z');
  else if (paths.length) args.push('--parents'); // parent rewriting keeps the graph connected
  const revs = f.branch?.split(/\s+/).filter(Boolean) ?? [];
  if (revs.length) args.push('--end-of-options', ...revs);
  else args.push('--branches', '--remotes', '--tags', 'HEAD');
  args.push('--');
  if (!f.lines) args.push(...paths);
  return { args, graph: !f.text && !f.user && !f.since && !f.follow && !f.lines && !f.noMerges };
}

// ---------- refs & state ----------

export interface Ref { n: string; s: string; h: string; k: 'local' | 'remote' | 'tag'; r?: string; up?: string; ah?: number; bh?: number; cur?: boolean }

export async function refs(git: Git): Promise<{ refs: Ref[]; head: string | null; branch: string | null }> {
  const [out, remotes, h] = await Promise.all([
    git.run(['for-each-ref', '--format=%(refname)%1f%(objectname)%1f%(*objectname)%1f%(upstream:short)%1f%(upstream:track,nobracket)%1f%(HEAD)', 'refs/heads', 'refs/remotes', 'refs/tags']),
    git.run(['remote']).then(s => s.split('\n').filter(Boolean)),
    head(git),
  ]);
  const list: Ref[] = [];
  for (const line of out.split('\n')) {
    if (!line) continue;
    const [n, obj, peeled, up, track, star] = line.split('\x1f');
    if (n.startsWith('refs/remotes/') && n.endsWith('/HEAD')) continue;
    const k = n.startsWith('refs/heads/') ? 'local' : n.startsWith('refs/tags/') ? 'tag' : 'remote';
    const r: Ref = { n, s: n.replace(/^refs\/(heads|tags|remotes)\//, ''), h: peeled || obj, k };
    if (k === 'remote') r.r = remotes.filter(x => r.s.startsWith(x + '/')).sort((a, b) => b.length - a.length)[0];
    if (up) {
      r.up = up;
      r.ah = +(/ahead (\d+)/.exec(track)?.[1] ?? 0);
      r.bh = +(/behind (\d+)/.exec(track)?.[1] ?? 0);
    }
    if (star === '*') r.cur = true;
    list.push(r);
  }
  return { refs: list, head: h || null, branch: list.find(r => r.cur)?.s ?? null };
}

export interface RepoState { kind: 'rebase' | 'merge' | 'cherry-pick' | 'revert'; conflicts: number; step?: string; edit?: boolean }

export async function repoState(git: Git): Promise<RepoState | null> {
  const dir = await git.gitDir();
  const has = (f: string) => fs.existsSync(path.join(dir, f));
  const rb = has('rebase-merge') ? 'rebase-merge' : has('rebase-apply') ? 'rebase-apply' : undefined;
  const kind = rb ? 'rebase' : has('MERGE_HEAD') ? 'merge' : has('CHERRY_PICK_HEAD') ? 'cherry-pick' : has('REVERT_HEAD') ? 'revert' : undefined;
  if (!kind) return null;
  const conflicts = new Set((await git.run(['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean)).size;
  const st: RepoState = { kind, conflicts };
  if (rb) {
    const read = (f: string) => { try { return fs.readFileSync(path.join(dir, rb, f), 'utf8').trim(); } catch { return ''; } };
    const n = read('msgnum') || read('next'), end = read('end') || read('last');
    if (n && end) st.step = `${n}/${end}`;
    st.edit = !conflicts && has(`${rb}/amend`); // git writes "amend" when it stops for an `edit`
  }
  return st;
}

// ---------- details & changes ----------

export interface Details { h: string; p: string[]; an: string; ae: string; at: number; cn: string; ce: string; ct: number; b: string }

export async function commitDetails(git: Git, h: string): Promise<Details> {
  const o = await git.run(['log', '-1', '--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ce%x1f%ct%x1f%B', '--end-of-options', h]);
  const [H, p, an, ae, at, cn, ce, ct, ...b] = o.split('\x1f');
  return { h: H, p: p ? p.split(' ') : [], an, ae, at: +at, cn, ce, ct: +ct, b: b.join('\x1f').trimEnd() };
}

/** `from`/`to` are revisions; `to: ''` means the working tree. */
export interface Change { st: string; path: string; old?: string; from: string; to: string }

export function parseNameStatus(out: string): { st: string; path: string; old?: string }[] {
  const t = out.split('\0'), res: { st: string; path: string; old?: string }[] = [];
  for (let i = 0; i < t.length - 1;) {
    const st = t[i++];
    if (!st) continue;
    if (/^[RC]/.test(st)) res.push({ st: st[0], old: t[i++], path: t[i++] });
    else res.push({ st: st[0], path: t[i++] });
  }
  return res;
}

export async function commitChanges(git: Git, h: string, parents: string[]): Promise<Change[]> {
  const out = parents.length
    ? await git.run(['diff', '--name-status', '-z', '-M', parents[0], h, '--'])
    : await git.run(['diff-tree', '--root', '-r', '-M', '--name-status', '-z', '--no-commit-id', h]);
  const from = parents[0] ?? `${h}^`;
  return parseNameStatus(out).map(c => ({ ...c, from, to: h }));
}

/** Changes between a revision and the working tree (or a second revision). */
export async function diffChanges(git: Git, from: string, to = ''): Promise<Change[]> {
  const out = await git.run(['diff', '--name-status', '-z', '-M', from, ...(to ? [to] : []), '--']);
  return parseNameStatus(out).map(c => ({ ...c, from, to }));
}

/** Files touched by any of the commits (given newest first), each diffed across the selected commits that touched it. */
export async function unionChanges(git: Git, hashes: string[]): Promise<Change[]> {
  // shortcut: one diff per commit, capped at 300 commits; enough for any selection a person makes by hand.
  const lines = (await git.run(['log', '--no-walk=unsorted', '--format=%H %P', ...hashes.slice(0, 300)])).split('\n').filter(Boolean).reverse();
  const map = new Map<string, Change>();
  for (const line of lines) {
    const [h, ...p] = line.split(' ');
    for (const c of await commitChanges(git, h, p)) {
      const prev = map.get(c.path);
      if (!prev) { map.set(c.path, c); continue; }
      if (prev.st === 'A' && c.st === 'D') { map.delete(c.path); continue; }
      map.set(c.path, { ...prev, st: prev.st === 'A' ? 'A' : c.st === 'D' ? 'D' : 'M', to: c.to });
    }
  }
  return [...map.values()].sort((a, b) => a.path.localeCompare(b.path));
}

// ---------- history rewriting ----------

export type Action = 'pick' | 'reword' | 'edit' | 'squash' | 'fixup' | 'drop';
export const ACTIONS: Action[] = ['pick', 'reword', 'edit', 'squash', 'fixup', 'drop'];
/** One commit of a rewrite plan. `message` replaces the message of the commit this entry starts (including anything melded into it). */
export interface Entry { hash: string; action: Action; message?: string }
export interface ChainCommit { h: string; s: string; b: string; a: string; t: number }
export interface Chain { head: string; base: string | null; commits: ChainCommit[]; pushed: string[] }

/** The current branch from HEAD down to the oldest of `hashes`, oldest first. Throws when that isn't a straight line. */
export async function chain(git: Git, hashes: string[]): Promise<Chain> {
  const want = new Set(hashes);
  if (!want.size) throw new Error('No commits selected.');
  // shortcut: reads the whole first-parent history; fine up to a few hundred thousand commits.
  const out = await git.run(['rev-list', '--first-parent', '--parents', 'HEAD']);
  let base: string | null = null, count = 0, top = '';
  for (const line of out.split('\n')) {
    if (!line) continue;
    const [h, ...ps] = line.split(' ');
    top ||= h;
    count++;
    if (ps.length > 1) throw new Error(`History can't be rewritten across the merge commit ${short(h)}. Choose commits made after the last merge.`);
    want.delete(h);
    if (!want.size) { base = ps[0] ?? null; break; }
  }
  if (want.size) throw new Error(`${short([...want][0])} isn't on the current branch, so its history can't be rewritten here. Check out the branch that contains it first.`);
  const fmt = await git.run(['log', `-n${count}`, '--first-parent', '--format=%x1e%H%x1f%an%x1f%at%x1f%B', 'HEAD']);
  const commits = fmt.split('\x1e').slice(1).map(r => {
    const [h, a, t, ...b] = r.split('\x1f');
    const body = b.join('\x1f').trimEnd();
    return { h, a, t: +t, b: body, s: body.split('\n')[0] };
  }).reverse();
  const pushed = (await git.run(['for-each-ref', '--contains', commits[0].h, '--format=%(refname:short)', 'refs/remotes'])).split('\n').filter(Boolean);
  return { head: top, base, commits, pushed };
}

export const picks = (cs: ChainCommit[]): Entry[] => cs.map(c => ({ hash: c.h, action: 'pick' }));

/** Moves `sources` (in history order) directly after `target` as fixups; `message` replaces the combined message. */
export function foldInto(es: Entry[], sources: string[], target: string, message?: string): Entry[] {
  const src = es.filter(e => sources.includes(e.hash) && e.hash !== target);
  const out: Entry[] = [];
  for (const e of es) {
    if (e.hash === target) out.push(message === undefined ? e : { ...e, message }, ...src.map(s => ({ ...s, action: 'fixup' as const })));
    else if (!src.includes(e)) out.push(e);
  }
  return out;
}

/** Moves `hashes` (keeping their order) right before or after `target`. */
export function move(es: Entry[], hashes: string[], target: string, after: boolean): Entry[] {
  const moving = es.filter(e => hashes.includes(e.hash) && e.hash !== target);
  const rest = es.filter(e => !moving.includes(e));
  const i = rest.findIndex(e => e.hash === target) + (after ? 1 : 0);
  return [...rest.slice(0, i), ...moving, ...rest.slice(i)];
}

/**
 * Replays `plan` (oldest first) on top of `base` with `git rebase -i`, writing the todo list ourselves.
 * Squash messages and rewords become `exec git commit --amend -F <file>` lines, so nothing waits for an editor.
 * Returns 'paused' when git stopped for conflicts or an `edit`.
 */
export async function rewrite(git: Git, base: string | null, plan: Entry[], expectHead?: string): Promise<'done' | 'paused'> {
  const first = plan.find(e => e.action !== 'drop');
  if (first && (first.action === 'squash' || first.action === 'fixup')) throw new Error(`The oldest commit (${short(first.hash)}) can't be squashed or fixed up: there's nothing older to combine it with.`);
  if (plan.some(e => e.message !== undefined && !e.message.trim())) throw new Error('A commit message can\'t be empty.');
  if (await repoState(git)) throw new Error('Another operation (rebase, merge, cherry-pick or revert) is in progress. Finish or abort it first.');
  if (expectHead && (await head(git)) !== expectHead) throw new Error('The branch changed in the meantime. Nothing was rewritten; please try again.');

  const dir = path.join(await git.gitDir(), 'gitwright');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const todo: string[] = [];
  let msg: string | undefined, n = 0;
  const flush = () => {
    if (msg === undefined) return;
    const f = path.join(dir, `msg-${n++}.txt`);
    fs.writeFileSync(f, msg.trimEnd() + '\n');
    todo.push(`exec ${shq(git.gitPath)} commit --amend --only --allow-empty -F ${shq(f)}`);
    msg = undefined;
  };
  for (const e of plan) {
    if (e.action === 'squash' || e.action === 'fixup') { todo.push(`fixup ${e.hash}`); continue; }
    if (e.action === 'drop') { todo.push(`drop ${e.hash}`); continue; }
    flush();
    todo.push(`${e.action === 'edit' ? 'edit' : 'pick'} ${e.hash}`);
    msg = e.message;
  }
  flush();
  const file = path.join(dir, 'todo');
  fs.writeFileSync(file, todo.join('\n') + '\n');
  try {
    await git.run(['rebase', '-i', '--autostash', '--no-autosquash', ...(base ? [base] : ['--root'])], { env: { GIT_SEQUENCE_EDITOR: `cp ${shq(file)}` } });
  } catch (e) {
    if (await repoState(git)) return 'paused';
    throw e;
  }
  return (await repoState(git)) ? 'paused' : 'done';
}

// ---------- misc ----------

/** Browser URL of a commit for common hosts; credentials in the remote URL are dropped. */
export function webUrl(remote: string, hash: string): string | undefined {
  let u = remote.trim().replace(/\.git$/, '').replace(/\/$/, '');
  const scp = /^[\w.-]+@([^:/]+):(?!\/)(.+)$/.exec(u);
  if (scp) u = `https://${scp[1]}/${scp[2]}`;
  else {
    try {
      const x = new URL(u);
      if (!/^(https?|ssh|git):$/.test(x.protocol)) return undefined;
      u = `https://${x.hostname}${x.pathname}`;
    } catch { return undefined; }
  }
  const host = new URL(u).hostname;
  return host.includes('gitlab') ? `${u}/-/commit/${hash}` : host.includes('bitbucket') ? `${u}/commits/${hash}` : `${u}/commit/${hash}`;
}

export interface BlameLine { h: string; a: string; t: number; s: string }

export function parseBlame(out: string): BlameLine[] {
  const info = new Map<string, { a: string; t: number; s: string }>(), lines: BlameLine[] = [];
  let cur = '', line = 0;
  for (const l of out.split('\n')) {
    if (l.startsWith('\t')) { lines[line - 1] = { h: cur, ...info.get(cur)! }; continue; }
    const m = /^([0-9a-f]{40,64}) \d+ (\d+)/.exec(l);
    if (m) {
      cur = m[1]; line = +m[2];
      if (!info.has(cur)) info.set(cur, { a: '', t: 0, s: '' });
      continue;
    }
    const i = info.get(cur), sp = l.indexOf(' ');
    if (!i || sp < 0) continue;
    const key = l.slice(0, sp), val = l.slice(sp + 1);
    if (key === 'author') i.a = val;
    else if (key === 'author-time') i.t = +val;
    else if (key === 'summary') i.s = val;
  }
  return lines;
}
