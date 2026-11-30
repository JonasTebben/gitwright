// Interactive rebase editor: newest commit at the top (like the log), mouse- and keyboard-driven.
export {};
declare function acquireVsCodeApi(): { postMessage(msg: unknown): void };

type Action = 'pick' | 'reword' | 'edit' | 'squash' | 'fixup' | 'drop';
interface C { h: string; s: string; b: string; a: string; t: number }
interface Item extends C { action: Action; msg: string; edited: boolean }

const vscode = acquireVsCodeApi();
const post = (m: object) => vscode.postMessage(m);
const isMac = /Mac/.test(navigator.userAgent);
const MOD = isMac ? '⌘' : 'Ctrl+', ALT = isMac ? '⌥' : 'Alt+';
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const dateFmt = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

const ACTIONS: { a: Action; label: string; key: string; tip: string }[] = [
  { a: 'pick', label: 'Pick', key: 'P', tip: 'Keep the commit as it is' },
  { a: 'reword', label: 'Reword', key: 'R', tip: 'Keep the changes, edit the message' },
  { a: 'edit', label: 'Edit', key: 'E', tip: 'Stop at this commit so you can change it' },
  { a: 'squash', label: 'Squash', key: 'S', tip: 'Combine into the commit below and keep both messages' },
  { a: 'fixup', label: 'Fixup', key: 'F', tip: 'Combine into the commit below and keep only its message' },
  { a: 'drop', label: 'Drop', key: 'D', tip: 'Remove the commit and its changes' },
];

document.body.className = 'rebase';
document.body.innerHTML = `
<header><h1 id="title">Rebase</h1><p id="sub" class="dim"></p><p id="warn" class="warn" hidden></p></header>
<div id="tb" role="toolbar" aria-label="Rebase actions">
  ${ACTIONS.map(x => `<button data-act="${x.a}" class="actbtn a-${x.a}" title="${x.tip} (${x.key})"><span class="dot"></span>${x.label}</button>`).join('')}
  <span class="sep"></span>
  <button id="unite" title="Combine the selected commits into one and edit the message (U)">Unite</button>
  <button id="up" title="Move up (${ALT}↑)" aria-label="Move up">↑</button>
  <button id="down" title="Move down (${ALT}↓)" aria-label="Move down">↓</button>
  <span class="grow"></span>
  <button id="reset" class="secondary" title="Undo all changes made here">Reset</button>
  <button id="cancel" class="secondary">Cancel</button>
  <button id="start" class="primary" title="${MOD}Enter">Start Rebasing</button>
</div>
<div id="error" role="alert" hidden></div>
<div id="main">
  <div id="list" role="listbox" aria-multiselectable="true" tabindex="0" aria-label="Commits, newest first"></div>
  <aside id="pane"><label id="msgLabel" for="msg"></label><textarea id="msg" spellcheck="true"></textarea><p id="msgHint" class="dim"></p></aside>
</div>
<footer class="dim">Newest at the top. Squash and Fixup combine a commit into the one below it. Drag rows to reorder.
Keys: P R E S F D set the action · U unites · ${ALT}↑/↓ moves · Enter edits the message · ${MOD}Enter starts.</footer>`;

let commits: C[] = [];
let items: Item[] = []; // history order: oldest first
let sel = new Set<Item>(), cursor: Item | null = null, anchor: Item | null = null;
let busy = false, dragging: Item[] | null = null, dropAt: { item: Item; above: boolean } | null = null;
const list = $('list'), $msg = $<HTMLTextAreaElement>('msg'), $start = $<HTMLButtonElement>('start');

const isMeld = (i: Item) => i.action === 'squash' || i.action === 'fixup';
const display = () => [...items].reverse();

/** Group heads (kept commits) with the commits melded into them. */
function groups() {
  const map = new Map<Item, Item[]>(), into = new Map<Item, Item>();
  let head: Item | null = null;
  for (const it of items) {
    if (it.action === 'drop') continue;
    if (!isMeld(it)) { head = it; map.set(it, []); }
    else if (head) { map.get(head)!.push(it); into.set(it, head); }
  }
  return { map, into };
}
const effective = (head: Item, members: Item[]) =>
  head.edited ? head.msg : [head.b, ...members.filter(m => m.action === 'squash').map(m => m.b)].join('\n\n');

window.addEventListener('message', ({ data: m }) => {
  if (m.type === 'init') {
    commits = m.commits;
    $('title').textContent = `Rebase ${commits.length} commit${commits.length === 1 ? '' : 's'}${m.branch ? ` on ${m.branch}` : ''}`;
    $('sub').textContent = m.base ? `Replayed on top of ${m.base}.` : 'Starting from the first commit of the repository.';
    const warn = $('warn');
    warn.hidden = !m.pushed.length;
    warn.textContent = `Already pushed to ${m.pushed.slice(0, 3).join(', ')}. You'll need to force-push afterwards.`;
    reset();
  } else if (m.type === 'error') {
    busy = false;
    $start.textContent = 'Start Rebasing';
    showError(m.message, true);
    validate();
  }
});

function reset() {
  items = commits.map(c => ({ ...c, action: 'pick', msg: c.b, edited: false }));
  const newest = items[items.length - 1];
  sel = new Set(newest ? [newest] : []);
  cursor = anchor = newest ?? null;
  render();
}

const dirty = () => items.some((it, i) => it.h !== commits[i].h || it.action !== 'pick' || it.edited);

function render() { renderList(); renderPane(); }

function renderList() {
  const { map, into } = groups();
  list.innerHTML = display().map((it, i) => {
    const meld = isMeld(it), members = map.get(it) ?? [], target = into.get(it);
    const subject = map.has(it) && (it.edited || members.some(m => m.action === 'squash')) ? effective(it, members).split('\n')[0] : it.s;
    const cls = ['row', `a-${it.action}`, sel.has(it) && 'sel', it === cursor && 'cur', meld && 'meld'].filter(Boolean).join(' ');
    const intoTip = target ? `Combined into ${target.h.slice(0, 8)} “${target.s}”` : 'Nothing below to combine with';
    return `<div class="${cls}" role="option" id="i${i}" aria-selected="${sel.has(it)}" data-i="${i}" draggable="true">`
      + `<span class="grip" aria-hidden="true" title="Drag to reorder">⠿</span>`
      + `<select class="actsel a-${it.action}" data-i="${i}" aria-label="Action for ${esc(it.s)}">${ACTIONS.map(x => `<option value="${x.a}"${x.a === it.action ? ' selected' : ''}>${x.label}</option>`).join('')}</select>`
      + `<code class="hash">${it.h.slice(0, 8)}</code>`
      + `<span class="subj">${meld ? `<span class="into" title="${esc(intoTip)}">↓</span>` : ''}<span class="text">${esc(subject)}</span>`
      + (members.length ? `<span class="badge" title="${members.length} more commit${members.length > 1 ? 's' : ''} combined into this one">+${members.length}</span>` : '')
      + (it.edited && map.has(it) ? '<span class="badge soft">edited</span>' : '')
      + `</span><span class="author">${esc(it.a)}</span><span class="date">${dateFmt.format(it.t * 1000)}</span></div>`;
  }).join('');
  const ci = cursor ? display().indexOf(cursor) : -1;
  list.setAttribute('aria-activedescendant', ci >= 0 ? `i${ci}` : '');
  validate();
}

function renderPane() {
  const it = cursor, label = $('msgLabel'), hint = $('msgHint');
  if (!it) { label.textContent = 'Select a commit'; $msg.value = ''; $msg.readOnly = true; hint.textContent = ''; return; }
  const { map, into } = groups();
  if (isMeld(it)) {
    const t = into.get(it);
    label.textContent = it.action === 'squash' ? 'Squash: combined into the commit below' : 'Fixup: combined into the commit below';
    $msg.value = it.b; $msg.readOnly = true;
    hint.textContent = !t ? 'There is no commit below to combine it with.'
      : `Its changes go into ${t.h.slice(0, 8)} “${t.s}”. ${it.action === 'squash' ? 'Its message is added to that commit\'s message.' : 'Its message is discarded.'}`;
  } else if (it.action === 'drop') {
    label.textContent = 'Dropped';
    $msg.value = it.b; $msg.readOnly = true;
    hint.textContent = 'This commit and its changes will be removed.';
  } else {
    const members = map.get(it) ?? [];
    label.textContent = members.length ? `Message of the combined commit (${members.length + 1} commits)` : 'Commit message';
    $msg.value = effective(it, members); $msg.readOnly = false;
    hint.textContent = it.action === 'edit' ? 'Rebasing stops at this commit so you can change it, then you click Continue in the Git log.'
      : members.length || it.edited ? 'The first line is the subject.' : 'Type to reword this commit.';
  }
}

$msg.addEventListener('input', () => {
  const it = cursor;
  if (!it || $msg.readOnly) return;
  it.msg = $msg.value;
  it.edited = true;
  if (it.action === 'pick') it.action = 'reword';
  renderList();
});

function problem(): string | null {
  const first = items.find(i => i.action !== 'drop');
  if (first && isMeld(first)) return `“${first.s}” is the oldest commit left, so there is nothing below it to combine with. Set it to Pick or move it up.`;
  for (const [h, ms] of groups().map) if (!effective(h, ms).trim()) return `The message of “${h.s}” can't be empty.`;
  return null;
}
function validate() {
  const p = problem();
  if (p) showError(p, false);
  else if (!$('error').classList.contains('hard')) $('error').hidden = true;
  $start.disabled = !!p || busy;
}
function showError(msg: string, hard: boolean) {
  const el = $('error');
  el.hidden = false;
  el.textContent = msg;
  el.classList.toggle('hard', hard);
}

function entries() {
  const { map } = groups();
  return items.map(it => {
    const e: { hash: string; action: Action; message?: string } = { hash: it.h, action: it.action };
    const ms = map.get(it);
    if (ms) {
      const msg = effective(it, ms);
      if (msg.trim() !== it.b.trim() || ms.some(m => m.action === 'squash')) e.message = msg;
    }
    if (e.action === 'reword' && e.message === undefined) e.action = 'pick';
    return e;
  });
}

function start() {
  if (busy || problem()) return;
  busy = true;
  $('error').classList.remove('hard');
  $start.textContent = 'Rebasing…';
  validate();
  post({ type: 'start', entries: entries() });
}

// ---------- editing ----------
const targets = () => (sel.size ? items.filter(i => sel.has(i)) : cursor ? [cursor] : []);
function setAction(a: Action) {
  for (const it of targets()) it.action = a;
  render();
  if (a === 'reword') $msg.focus();
}
function unite() {
  const chosen = targets();
  if (chosen.length < 2) return showError('Select two or more commits to unite (Shift- or ' + MOD.replace('+', '') + '-click).', false);
  const [head, ...rest] = chosen;
  if (head.action === 'drop' || isMeld(head)) head.action = 'pick';
  rest.forEach(r => (r.action = 'squash'));
  items = items.filter(i => !rest.includes(i));
  items.splice(items.indexOf(head) + 1, 0, ...rest);
  sel = new Set([head]); cursor = anchor = head;
  render();
  $msg.focus();
}
function moveSel(dir: 1 | -1) { // +1 = newer = up in the list
  const idx = items.map((it, i) => (sel.has(it) ? i : -1)).filter(i => i >= 0);
  if (!idx.length || (dir > 0 ? idx[idx.length - 1] >= items.length - 1 : idx[0] <= 0)) return;
  for (const i of dir > 0 ? idx.reverse() : idx) [items[i], items[i + dir]] = [items[i + dir], items[i]];
  renderList();
  ensureVisible();
}
function ensureVisible() {
  const ci = cursor ? display().indexOf(cursor) : -1;
  document.getElementById(`i${ci}`)?.scrollIntoView({ block: 'nearest' });
}

// ---------- selection & mouse ----------
const rowAt = (t: EventTarget | null) => { const el = (t as Element).closest('.row') as HTMLElement | null; return el ? display()[+el.dataset.i!] : undefined; };
function select(it: Item, e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) {
  const d = display(), mod = isMac ? e.metaKey : e.ctrlKey;
  if (e.shiftKey && anchor) {
    const [a, b] = [d.indexOf(anchor), d.indexOf(it)].sort((x, y) => x - y);
    sel = new Set(d.slice(a, b + 1));
  } else if (mod) {
    sel.has(it) ? sel.delete(it) : sel.add(it);
    anchor = it;
  } else { sel = new Set([it]); anchor = it; }
  cursor = it;
  render();
}
list.addEventListener('mousedown', e => {
  if ((e.target as Element).closest('select')) return; // let the dropdown open without re-rendering under it
  const it = rowAt(e.target);
  if (it && e.button === 0 && !(sel.has(it) && sel.size > 1 && !e.shiftKey && !e.metaKey && !e.ctrlKey)) select(it, e);
});
list.addEventListener('click', e => {
  const it = rowAt(e.target);
  if (it && !(e.target as Element).closest('select') && sel.has(it) && sel.size > 1 && !e.shiftKey && !e.metaKey && !e.ctrlKey) select(it, e);
});
list.addEventListener('dblclick', e => { const it = rowAt(e.target); if (it && !isMeld(it) && it.action !== 'drop') $msg.focus(); });
list.addEventListener('change', e => {
  const s = (e.target as Element).closest('select') as HTMLSelectElement | null;
  if (!s) return;
  const it = display()[+s.dataset.i!];
  it.action = s.value as Action;
  cursor = it;
  if (!sel.has(it)) { sel = new Set([it]); anchor = it; }
  render();
  list.focus();
});

list.addEventListener('dragstart', e => {
  const it = rowAt(e.target);
  if (!it || !e.dataTransfer) return;
  dragging = sel.has(it) ? items.filter(i => sel.has(i)) : [it];
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', dragging.map(i => i.h).join(' '));
});
list.addEventListener('dragover', e => {
  const it = rowAt(e.target), el = (e.target as Element).closest('.row');
  if (!dragging || !it || !el || dragging.includes(it)) { dropAt = null; return syncDrop(); }
  e.preventDefault();
  const b = el.getBoundingClientRect();
  dropAt = { item: it, above: e.clientY < b.top + b.height / 2 };
  syncDrop();
});
list.addEventListener('drop', e => {
  e.preventDefault();
  if (dragging && dropAt) {
    const moving = dragging, rest = items.filter(i => !moving.includes(i));
    const at = rest.indexOf(dropAt.item) + (dropAt.above ? 1 : 0); // above in the list = newer = later in history
    items = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
  }
  dragging = null; dropAt = null;
  render();
});
list.addEventListener('dragend', () => { dragging = null; dropAt = null; syncDrop(); });
function syncDrop() {
  const d = display();
  for (const el of list.children as HTMLCollectionOf<HTMLElement>) {
    const it = d[+el.dataset.i!];
    el.classList.toggle('drop-above', dropAt?.item === it && dropAt.above);
    el.classList.toggle('drop-below', dropAt?.item === it && !dropAt.above);
  }
}

// ---------- keyboard ----------
list.addEventListener('keydown', e => {
  const d = display(), ci = cursor ? d.indexOf(cursor) : -1;
  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); return moveSel(e.key === 'ArrowUp' ? 1 : -1); }
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? d.length - 1 : Math.max(0, Math.min(d.length - 1, ci + (e.key === 'ArrowUp' ? -1 : 1)));
    select(d[to], { shiftKey: e.shiftKey, metaKey: false, ctrlKey: false });
    return ensureVisible();
  }
  if (e.metaKey || e.ctrlKey) return;
  const act = ACTIONS.find(x => x.key.toLowerCase() === e.key.toLowerCase());
  if (act) { e.preventDefault(); return setAction(act.a); }
  if (e.key.toLowerCase() === 'u') { e.preventDefault(); return unite(); }
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); return setAction('drop'); }
  if (e.key === 'Enter' && cursor && !isMeld(cursor) && cursor.action !== 'drop') { e.preventDefault(); $msg.focus(); }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); start(); }
  if (e.key === 'Escape' && document.activeElement === $msg) list.focus();
});

document.querySelectorAll<HTMLElement>('[data-act]').forEach(b => b.addEventListener('click', () => setAction(b.dataset.act as Action)));
$('unite').addEventListener('click', unite);
$('up').addEventListener('click', () => moveSel(1));
$('down').addEventListener('click', () => moveSel(-1));
$('reset').addEventListener('click', () => { $('error').classList.remove('hard'); reset(); });
$('cancel').addEventListener('click', () => post({ type: 'cancel', dirty: dirty() }));
$start.addEventListener('click', start);

post({ type: 'ready' });
