// Runs the real git binary against throwaway repositories.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Git, chain, foldInto, logArgs, move, parseBlame, parseLog, picks, repoState, rewrite, webUrl, Entry } from '../src/git';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gitwright-test-'));
const emptyConfig = path.join(tmp, 'gitconfig');
fs.writeFileSync(emptyConfig, '');
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

const ENV = {
  GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
};
let n = 0;

/** A repository with one commit per subject; each commit adds a file named after it. */
async function repo(subjects: string[]) {
  const dir = path.join(tmp, `r${n++}`);
  fs.mkdirSync(dir);
  const git = new Git('git', dir, undefined, ENV);
  await git.run(['init', '-q', '-b', 'main']);
  for (const s of subjects) await commit(git, s);
  return git;
}
async function commit(git: Git, s: string, file = s) {
  fs.writeFileSync(path.join(git.root, file), `${s}\n`);
  await git.run(['add', '-A']);
  await git.run(['commit', '-q', '-m', s]);
}
const subjects = async (git: Git) => (await git.run(['log', '--reverse', '--format=%s'])).trim().split('\n');
const hashOf = async (git: Git, s: string) => (await git.run(['log', '--format=%H', `--grep=^${s}$`])).trim();
const filesAt = async (git: Git, rev: string) => (await git.run(['ls-tree', '--name-only', rev])).trim().split('\n');
const filesIn = async (git: Git, rev: string) => (await git.run(['diff-tree', '--no-commit-id', '--name-only', '-r', rev])).trim().split('\n');

async function apply(git: Git, hs: string[], build: (es: Entry[]) => Entry[]) {
  const ch = await chain(git, hs);
  return rewrite(git, ch.base, build(picks(ch.commits)), ch.head);
}

test('squash a non-adjacent commit with a new message', async () => {
  const git = await repo(['A', 'B', 'C', 'D']);
  const [b, d] = [await hashOf(git, 'B'), await hashOf(git, 'D')];
  assert.equal(await apply(git, [b, d], es => foldInto(es, [d], b, 'B and D')), 'done');
  assert.deepEqual(await subjects(git), ['A', 'B and D', 'C']);
  assert.deepEqual((await filesIn(git, 'HEAD~1')).sort(), ['B', 'D']);
});

test('fixup into the parent keeps the parent message', async () => {
  const git = await repo(['A', 'B', 'C']);
  const [b, c] = [await hashOf(git, 'B'), await hashOf(git, 'C')];
  await apply(git, [b, c], es => foldInto(es, [c], b));
  assert.deepEqual(await subjects(git), ['A', 'B']);
  assert.deepEqual(await filesAt(git, 'HEAD'), ['A', 'B', 'C']);
});

test('drop removes the commit and its changes', async () => {
  const git = await repo(['A', 'B', 'C']);
  const b = await hashOf(git, 'B');
  await apply(git, [b], es => es.map(e => (e.hash === b ? { ...e, action: 'drop' } : e)));
  assert.deepEqual(await subjects(git), ['A', 'C']);
  assert.deepEqual(await filesAt(git, 'HEAD'), ['A', 'C']);
});

test('reword an older commit, keeping uncommitted work', async () => {
  const git = await repo(['A', 'B', 'C']);
  fs.writeFileSync(path.join(git.root, 'C'), 'work in progress\n');
  fs.writeFileSync(path.join(git.root, 'staged'), 'x\n');
  await git.run(['add', 'staged']);
  const b = await hashOf(git, 'B');
  await apply(git, [b], es => es.map(e => (e.hash === b ? { ...e, message: 'Better B\n\nWith a body.' } : e)));
  assert.deepEqual(await subjects(git), ['A', 'Better B', 'C']);
  assert.equal((await git.run(['log', '-1', '--format=%B', 'HEAD~1'])).trim(), 'Better B\n\nWith a body.');
  assert.equal(fs.readFileSync(path.join(git.root, 'C'), 'utf8'), 'work in progress\n');
  assert.ok(fs.existsSync(path.join(git.root, 'staged')));
});

test('move a commit to another position', async () => {
  const git = await repo(['A', 'B', 'C', 'D']);
  const [b, d] = [await hashOf(git, 'B'), await hashOf(git, 'D')];
  await apply(git, [b, d], es => move(es, [d], b, false));
  assert.deepEqual(await subjects(git), ['A', 'D', 'B', 'C']);
});

test('squash into the root commit', async () => {
  const git = await repo(['A', 'B', 'C']);
  const [a, b] = [await hashOf(git, 'A'), await hashOf(git, 'B')];
  const ch = await chain(git, [a]);
  assert.equal(ch.base, null);
  await rewrite(git, ch.base, foldInto(picks(ch.commits), [b], a, 'Start'), ch.head);
  assert.deepEqual(await subjects(git), ['Start', 'C']);
});

test('refuses to rewrite across a merge', async () => {
  const git = await repo(['A']);
  await git.run(['checkout', '-q', '-b', 'side']);
  await commit(git, 'S');
  await git.run(['checkout', '-q', 'main']);
  await commit(git, 'B');
  await git.run(['merge', '-q', '--no-edit', 'side']);
  await commit(git, 'C');
  await assert.rejects(chain(git, [await hashOf(git, 'B')]), /merge commit/);
  assert.equal((await chain(git, [await hashOf(git, 'C')])).commits.length, 1, 'commits after the merge are fine');
});

test('refuses a squash with nothing below it', async () => {
  const git = await repo(['A', 'B']);
  const a = await hashOf(git, 'A');
  await assert.rejects(apply(git, [a], es => es.map(e => (e.hash === a ? { ...e, action: 'squash' } : e))), /oldest commit/);
});

test('refuses when HEAD moved since the plan was made', async () => {
  const git = await repo(['A', 'B']);
  const ch = await chain(git, [await hashOf(git, 'B')]);
  await commit(git, 'C');
  await assert.rejects(rewrite(git, ch.base, picks(ch.commits), ch.head), /changed in the meantime/);
});

test('edit pauses, then continues', async () => {
  const git = await repo(['A', 'B', 'C']);
  const b = await hashOf(git, 'B');
  assert.equal(await apply(git, [b], es => es.map(e => (e.hash === b ? { ...e, action: 'edit' } : e))), 'paused');
  const st = await repoState(git);
  assert.equal(st?.kind, 'rebase');
  assert.equal(st?.edit, true);
  fs.writeFileSync(path.join(git.root, 'B'), 'edited\n');
  await git.run(['add', 'B']);
  await git.run(['commit', '-q', '--amend', '--no-edit']);
  await git.run(['rebase', '--continue']);
  assert.equal(await repoState(git), null);
  assert.deepEqual(await subjects(git), ['A', 'B', 'C']);
  assert.equal((await git.run(['show', 'HEAD~1:B'])), 'edited\n');
});

test('conflicts pause the rewrite', async () => {
  const git = await repo(['A']);
  await commit(git, 'B', 'shared');
  await commit(git, 'C', 'shared');
  const [b, c] = [await hashOf(git, 'B'), await hashOf(git, 'C')];
  assert.equal(await apply(git, [b, c], es => move(es, [c], b, false)), 'paused');
  assert.equal((await repoState(git))?.conflicts, 1);
  await git.run(['rebase', '--abort']);
});

test('fixup staged changes into an older commit', async () => {
  const git = await repo(['A', 'B', 'C']);
  const b = await hashOf(git, 'B');
  fs.writeFileSync(path.join(git.root, 'B'), 'fixed\n');
  await git.run(['commit', '-q', '-a', `--fixup=${b}`]);
  const fix = (await git.run(['rev-parse', 'HEAD'])).trim();
  await apply(git, [b], es => foldInto(es, [fix], b));
  assert.deepEqual(await subjects(git), ['A', 'B', 'C']);
  assert.equal(await git.run(['show', 'HEAD~1:B']), 'fixed\n');
});

test('parseLog reads follow output with renames', () => {
  const out = '\x1eabc\x1fp1 p2\x1fAnn\x1fann@x\x1f100\x1fsubject\x1f\0\0R100\0old.txt\0new.txt\0'
    + '\x1edef\x1f\x1fBob\x1fbob@x\x1f99\x1ffirst\x1f\0\0A\0old.txt\0';
  const [a, b] = parseLog(out);
  assert.deepEqual(a, { h: 'abc', p: ['p1', 'p2'], a: 'Ann', e: 'ann@x', t: 100, s: 'subject', fp: 'new.txt', op: 'old.txt' });
  assert.deepEqual(b, { h: 'def', p: [], a: 'Bob', e: 'bob@x', t: 99, s: 'first', fp: 'old.txt' });
});

test('logArgs keeps the graph only for unfiltered history', () => {
  assert.equal(logArgs({}, 0, 10).graph, true);
  assert.equal(logArgs({ paths: ['src'] }, 0, 10).graph, true);
  assert.equal(logArgs({ text: 'fix' }, 0, 10).graph, false);
  const { args } = logArgs({ branch: '-x', paths: ['a'] }, 0, 10);
  assert.ok(args.indexOf('--end-of-options') < args.indexOf('-x'), 'revisions can never be read as options');
});

test('webUrl builds links and drops credentials', () => {
  assert.equal(webUrl('git@github.com:me/repo.git', 'abc'), 'https://github.com/me/repo/commit/abc');
  assert.equal(webUrl('https://user:token@gitlab.com/g/r.git', 'abc'), 'https://gitlab.com/g/r/-/commit/abc');
  assert.equal(webUrl('ssh://git@bitbucket.org/t/r.git', 'abc'), 'https://bitbucket.org/t/r/commits/abc');
  assert.equal(webUrl('/local/path', 'abc'), undefined);
});

test('parseBlame maps every line to its commit', async () => {
  const git = await repo(['A']);
  fs.appendFileSync(path.join(git.root, 'A'), 'second\n');
  await git.run(['commit', '-q', '-am', 'B']);
  const lines = parseBlame(await git.run(['blame', '--porcelain', '--', 'A']));
  assert.deepEqual(lines.map(l => l.s), ['A', 'B']);
  assert.ok(lines.every(l => /^[0-9a-f]{40}$/.test(l.h) && l.a === 'Test' && l.t > 0));
});
