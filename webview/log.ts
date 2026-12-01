// Git log webview: virtualized commit list with graph, branches pane, filters, details and drag & drop history editing.
// Context menus are VS Code's own: elements carry `data-vscode-context`, menus live in package.json.
export {};
declare function acquireVsCodeApi(): { postMessage(msg: unknown): void };

type Kind = 'local' | 'remote' | 'tag';
interface G { c: number; k: number; w: number; l: number[] }
interface Row { h: string; p: string[]; s: string; a: string; e: string; t: number; g?: G; fp?: string; op?: string }
interface Ref { n: string; s: string; h: string; k: Kind; r?: string; up?: string; ah?: number; bh?: number; cur?: boolean }
interface Change { st: string; path: string; old?: string; from: string; to: string }
interface Details { h: string; p: string[]; an: string; ae: string; at: number; cn: string; ce: string; ct: number; b: string }
interface Fixed { paths: string[]; follow?: boolean; lines?: [number, number] }
interface RepoState { kind: string; conflicts: number; step?: string; edit?: boolean }
interface Opts { firstParent: boolean; noMerges: boolean; topo: boolean; mine: boolean; branch: boolean }
type Col = 'author' | 'date' | 'hash';
interface Layout { refs: number; side: number; files: number; showRefs: boolean; showSide: boolean; opts: Opts; cols: Record<Col, number> }
type Zone = 'above' | 'below' | 'onto';

const vscode = acquireVsCodeApi();
const post = (m: object) => vscode.postMessage(m);
const RH = 22, LW = 12, COLORS = 8;
const isMac = /Mac/.test(navigator.userAgent);
const MOD = isMac ? '⌘' : 'Ctrl+';
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const ctxAttr = (o: object) => `data-vscode-context="${esc(JSON.stringify(o))}"`;
const short = (h: string) => h.replace(/^([0-9a-f]{8})[0-9a-f]+/, '$1');
const base = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const dir = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/')));

const svg = (body: string, size = 16) => `<svg viewBox="0 0 16 16" width="${size}" height="${size}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round">${body}</svg>`;
const ICON = {
  branches: svg('<circle cx="4.5" cy="3.5" r="1.7"/><circle cx="4.5" cy="12.5" r="1.7"/><circle cx="11.5" cy="5.5" r="1.7"/><path d="M4.5 5.2v5.6M11.5 7.2c0 2.6-7 1.8-7 3.6"/>'),
  side: svg('<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M10 2.5v11"/>'),
  clear: svg('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>'),
  opts: svg('<path d="M2 4.5h7M13 4.5h1M2 11.5h2M8 11.5h6"/><circle cx="11" cy="4.5" r="1.6"/><circle cx="6" cy="11.5" r="1.6"/>'),
  branch: svg('<circle cx="5" cy="3.5" r="1.5"/><circle cx="5" cy="12.5" r="1.5"/><circle cx="11" cy="5.5" r="1.5"/><path d="M5 5v6M11 7c0 2.5-6 1.8-6 3.8"/>', 14),
  tag: svg('<path d="M2.5 2.5h5l6 6-5 5-6-6z"/><circle cx="5.5" cy="5.5" r=".8"/>', 14),
  cloud: svg('<path d="M4.5 12.5h7a3 3 0 0 0 .3-6 4 4 0 0 0-7.6 1A2.5 2.5 0 0 0 4.5 12.5z"/>', 14),
  head: svg('<circle cx="8" cy="8" r="2.5"/><path d="M8 1.5v4M8 10.5v4"/>', 14),
  star: svg('<path d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z"/>', 14),
};

document.body.className = 'log';
document.body.innerHTML = `
<div id="toolbar" role="toolbar" aria-label="Log filters">
  <button id="toggleRefs" class="icon" title="Hide the branches pane" aria-label="Branches pane" aria-pressed="true">${ICON.branches}</button>
  <select id="repo" title="Repository" aria-label="Repository" hidden></select>
  <div class="field grow" title="Filter by commit message or hash">
    <input id="text" type="search" placeholder="Filter by message or hash" aria-label="Filter by message or hash" spellcheck="false">
    <button id="regex" class="tog" title="Use regular expression" aria-label="Use regular expression" aria-pressed="false">.*</button>
    <button id="case" class="tog" title="Match case" aria-label="Match case" aria-pressed="false">Aa</button>
  </div>
  <input id="branch" list="branchList" placeholder="Branch: all" aria-label="Branch or revision range" spellcheck="false" title="Branch, tag, or range like main..feature">
  <datalist id="branchList"></datalist>
  <input id="user" list="userList" placeholder="User: all" aria-label="User" spellcheck="false">
  <datalist id="userList"></datalist>
  <select id="since" aria-label="Date">
    <option value="">Date: all</option><option value="24 hours ago">Last 24 hours</option><option value="7 days ago">Last 7 days</option>
    <option value="30 days ago">Last 30 days</option><option value="1 year ago">Last year</option>
  </select>
  <input id="paths" placeholder="Paths" aria-label="Paths, comma separated" spellcheck="false" title="Only commits touching these paths (comma separated)">
  <span id="fixedChip" class="chip" hidden></span>
  <button id="clear" class="icon" title="Clear all filters" aria-label="Clear all filters" hidden>${ICON.clear}</button>
  <details id="opts"><summary class="icon" title="View options: first parent only, hide merges, order, highlighting" aria-label="View options">${ICON.opts}</summary>
    <div class="menu" role="group" aria-label="View options">
      <label><input type="checkbox" data-opt="firstParent"> First parent only</label>
      <label><input type="checkbox" data-opt="noMerges"> Hide merge commits</label>
      <label><input type="checkbox" data-opt="topo"> Topological order</label>
      <hr>
      <label><input type="checkbox" data-opt="mine"> Highlight my commits</label>
      <label><input type="checkbox" data-opt="branch"> Highlight current branch</label>
    </div>
  </details>
  <button id="toggleSide" class="icon" title="Hide the details pane" aria-label="Details pane" aria-pressed="true">${ICON.side}</button>
</div>
<div id="banner" role="status" hidden></div>
<div id="main">
  <nav id="refs" aria-label="Branches">
    <input id="refFilter" type="search" placeholder="Filter branches" aria-label="Filter branches" spellcheck="false">
    <div id="refTree" role="tree" aria-label="Branches and tags"></div>
  </nav>
  <div class="vsplit" data-pane="refs" role="separator" aria-orientation="vertical" title="Drag to resize"></div>
  <section id="log">
    <div class="hdr" aria-hidden="true" title="Drag a column edge to resize, double-click it to reset"><span class="subj">Commit</span><span class="author">Author<i class="csplit" data-col="author"></i></span><span class="date">Date<i class="csplit" data-col="date"></i></span><span class="hash">Hash<i class="csplit" data-col="hash"></i></span></div>
    <div id="list" role="listbox" aria-multiselectable="true" aria-label="Commits" tabindex="0"><div id="spacer"></div><div id="rows"></div></div>
    <div id="empty" hidden></div>
    <div id="status" aria-live="polite"></div>
  </section>
  <div class="vsplit" data-pane="side" role="separator" aria-orientation="vertical" title="Drag to resize"></div>
  <aside id="side" aria-label="Commit details">
    <div id="files" role="listbox" aria-label="Changed files" tabindex="0"></div>
    <div class="hsplit" role="separator" aria-orientation="horizontal" title="Drag to resize"></div>
    <div id="details" tabindex="-1"></div>
  </aside>
</div>
<dialog id="dlg" aria-labelledby="dlgTitle">
  <form method="dialog">
    <h2 id="dlgTitle"></h2>
    <textarea id="dlgText" rows="9" spellcheck="true" aria-labelledby="dlgTitle"></textarea>
    <p class="hint">The first line is the subject. ${MOD}Enter to confirm, Esc to cancel.</p>
    <div class="buttons"><button value="cancel" formnovalidate class="secondary">Cancel</button><button id="dlgOk" value="ok" class="primary">OK</button></div>
  </form>
</dialog>`;

// ---------- state ----------
let rows: Row[] = [];
const index = new Map<string, number>();
let more = false, requested = false, graphOn = true, loading = false, error = '';
let refs: Ref[] = [], byHash = new Map<string, Ref[]>(), head: string | null = null, curBranch: string | null = null;
let favorites = new Set<string>(), synced = new Set<string>();
let sel = new Set<string>(), cursor = -1, anchor = -1, pendingCollapse = -1;
let root = '', vid = '', me = '', fixed: Fixed | null = null;
let rewritable: Set<string> | null = null, inBranch = new Set<string>();
const collapsed = new Set<string>(['tags']);
let detailsKey = 0, files: Change[] = [], fileCursor = -1;
let drag: string[] | null = null, drop: { i: number; zone: Zone } | null = null;
let layout: Layout = { refs: 220, side: 360, files: 45, showRefs: true, showSide: true, opts: { firstParent: false, noMerges: false, topo: false, mine: false, branch: false }, cols: { author: 130, date: 128, hash: 68 } };
const defaultCols = { ...layout.cols };

const list = $('list'), rowsEl = $('rows'), spacer = $('spacer');
const $text = $<HTMLInputElement>('text'), $branch = $<HTMLInputElement>('branch'), $user = $<HTMLInputElement>('user');
const $since = $<HTMLSelectElement>('since'), $paths = $<HTMLInputElement>('paths'), $regex = $('regex'), $case = $('case');

// ---------- messages ----------
window.addEventListener('message', ({ data: m }) => {
  switch (m.type) {
    case 'init': return onInit(m);
    case 'reinit': return post({ type: 'ready' });
    case 'refs': return onRefs(m);
    case 'commits': return onCommits(m);
    case 'details': if (m.key === detailsKey) { renderFiles(m.files); renderCommit(m.commit ?? null); } return;
    case 'contains': return onContains(m);
    case 'state': return onState(m.state);
    case 'select': return revealHash(m.hash);
    case 'filter': return setFilterUI(m.filter);
    case 'prompt': return openPrompt(m);
  }
});

function onInit(m: any) {
  root = m.root; vid = m.vid; me = m.me; fixed = m.fixed ?? null;
  if (m.layout) layout = { ...layout, ...m.layout, opts: { ...layout.opts, ...m.layout.opts }, cols: { ...layout.cols, ...m.layout.cols } };
  const repo = $<HTMLSelectElement>('repo');
  repo.innerHTML = m.repos.map((r: any) => `<option value="${esc(r.root)}"${r.root === root ? ' selected' : ''}>${esc(r.name)}</option>`).join('');
  repo.hidden = m.repos.length < 2;
  document.querySelectorAll<HTMLInputElement>('[data-opt]').forEach(i => (i.checked = layout.opts[i.dataset.opt as keyof Opts]));
  if (fixed) {
    layout.showRefs = false;
    $paths.hidden = true;
    const chip = $('fixedChip');
    chip.hidden = false;
    chip.textContent = fixed.paths.length ? `${fixed.paths[0]}${fixed.lines ? `:${fixed.lines[0]}–${fixed.lines[1]}` : ''}` : 'Whole repository';
    chip.title = fixed.follow ? 'File history, following renames' : fixed.lines ? 'History of the selected lines' : 'Folder history';
  }
  applyLayout();
  rows = []; index.clear(); sel.clear(); cursor = anchor = -1;
  if (!root) {
    showEmpty('No Git repository is open in this workspace.', 'Initialize Repository', () => post({ type: 'cmd', id: 'gitwright.initRepo' }));
    return paint();
  }
  query(0);
}

function readFilter() {
  const paths = $paths.value.split(',').map(s => s.trim()).filter(Boolean);
  const o = layout.opts;
  return {
    text: $text.value.trim() || undefined, regex: pressed($regex) || undefined, matchCase: pressed($case) || undefined,
    branch: $branch.value.trim() || undefined, user: $user.value.trim() || undefined, since: $since.value || undefined,
    paths: paths.length ? paths : undefined, firstParent: o.firstParent || undefined, noMerges: o.noMerges || undefined, topo: o.topo || undefined,
  };
}
const filtersActive = () => !!($text.value.trim() || $branch.value.trim() || $user.value.trim() || $since.value || $paths.value.trim());

let qTimer = 0;
function query(delay = 250) {
  clearTimeout(qTimer);
  qTimer = window.setTimeout(() => {
    loading = true;
    $('log').classList.add('loading');
    post({ type: 'query', filter: readFilter() });
    $('clear').hidden = !filtersActive();
  }, delay);
}

function setFilterUI(f: any) {
  $text.value = f.text ?? ''; $branch.value = f.branch ?? ''; $user.value = f.user ?? ''; $since.value = f.since ?? ''; $paths.value = (f.paths ?? []).join(', ');
  setPressed($regex, !!f.regex); setPressed($case, !!f.matchCase);
  $('clear').hidden = !filtersActive();
  loading = true;
  $('log').classList.add('loading');
}

function onCommits(m: any) {
  loading = false; requested = false;
  $('log').classList.remove('loading');
  const cursorHash = rows[cursor]?.h, oldCursor = cursor, hadSel = sel.size > 0;
  if (m.reset) {
    rows = []; index.clear();
    if (!m.keep) { sel.clear(); cursor = anchor = -1; list.scrollTop = 0; }
  }
  for (const r of m.rows as Row[]) { index.set(r.h, rows.length); rows.push(r); }
  more = m.more; graphOn = m.graph; error = m.error ?? '';
  if (m.reset && m.keep) {
    sel = new Set([...sel].filter(h => index.has(h)));
    cursor = cursorHash ? index.get(cursorHash) ?? -1 : -1;
    // After a rewrite the selected commits have new hashes: keep the cursor where it was.
    if (hadSel && !sel.size && rows.length) { cursor = anchor = Math.max(0, Math.min(oldCursor, rows.length - 1)); sel.add(rows[cursor].h); }
  }
  computeHighlights();
  const users = [...new Set([me, ...rows.slice(0, 5000).map(r => r.a)].filter(Boolean))].slice(0, 300);
  $('userList').innerHTML = users.map(u => `<option value="${esc(u)}">`).join('');
  if (error) showEmpty(error, 'Clear filters', clearFilters);
  else if (!rows.length) {
    if (filtersActive()) showEmpty('No commits match these filters.', 'Clear filters', clearFilters);
    else showEmpty('No commits yet. Make your first commit and it will show up here.');
  } else $('empty').hidden = true;
  paint();
  if (m.reset && !m.keep && rows.length) selectOnly(0);
  else selChanged(m.reset);
}

function showEmpty(msg: string, action?: string, fn?: () => void) {
  const el = $('empty');
  el.hidden = false;
  el.innerHTML = `<p>${esc(msg)}</p>${action ? `<button class="primary">${esc(action)}</button>` : ''}`;
  el.querySelector('button')?.addEventListener('click', () => fn?.());
}

function clearFilters() {
  $text.value = $branch.value = $user.value = $since.value = $paths.value = '';
  query(0);
}

function onRefs(m: any) {
  refs = m.refs; head = m.head; curBranch = m.branch;
  favorites = new Set(m.favorites ?? []);
  const remoteAt = new Map(refs.filter(r => r.k === 'remote').map(r => [r.s, r.h]));
  synced = new Set(refs.filter(r => r.k === 'local' && r.up && remoteAt.get(r.up) === r.h).map(r => r.up!));
  byHash = new Map();
  const order = { local: 0, remote: 1, tag: 2 };
  for (const r of [...refs].sort((a, b) => Number(!!b.cur) - Number(!!a.cur) || order[a.k] - order[b.k])) {
    if (r.k === 'remote' && synced.has(r.s)) continue;
    byHash.set(r.h, [...(byHash.get(r.h) ?? []), r]);
  }
  $('branchList').innerHTML = ['HEAD', ...refs.map(r => r.s)].map(s => `<option value="${esc(s)}">`).join('');
  computeHighlights();
  renderRefs();
  paint();
  selChanged(false);
}

// ---------- highlights & rewritability ----------
function computeHighlights() {
  inBranch = new Set();
  const stack = head && index.has(head) ? [head] : [];
  while (stack.length) {
    const h = stack.pop()!;
    if (inBranch.has(h)) continue;
    inBranch.add(h);
    for (const p of rows[index.get(h)!].p) if (index.has(p)) stack.push(p);
  }
  // Only a straight first-parent line from HEAD can be rewritten. In filtered views we can't tell, so the host decides.
  rewritable = null;
  if (graphOn && !filtersActive() && !fixed && !layout.opts.firstParent) {
    rewritable = new Set();
    for (let h = head; h && index.has(h);) {
      const r = rows[index.get(h)!];
      if (r.p.length > 1) break;
      rewritable.add(h);
      h = r.p[0];
    }
  }
}
const canRewrite = (h: string) => !rewritable || rewritable.has(h);

// ---------- commit list ----------
function rowIndex(t: EventTarget | null) {
  const el = (t as Element | null)?.closest?.('.row') as HTMLElement | null;
  return el ? +el.dataset.i! : -1;
}

function graphSvg(g: G, isHead: boolean) {
  const ys = [0, RH / 2, RH], x = (c: number) => c * LW + LW / 2;
  let p = '';
  for (let j = 0; j < g.l.length; j += 5) {
    const [x1, y1, x2, y2, k] = g.l.slice(j, j + 5);
    const X1 = x(x1), X2 = x(x2), Y1 = ys[y1], Y2 = ys[y2], ym = (Y1 + Y2) / 2;
    p += `<path class="c${k % COLORS}" d="${X1 === X2 ? `M${X1} ${Y1}V${Y2}` : `M${X1} ${Y1}C${X1} ${ym} ${X2} ${ym} ${X2} ${Y2}`}"/>`;
  }
  p += `<circle class="c${g.k % COLORS}${isHead ? ' hd' : ''}" cx="${x(g.c)}" cy="${RH / 2}" r="${isHead ? 4.2 : 3.4}"/>`;
  return `<svg class="graph" width="${g.w * LW}" height="${RH}" aria-hidden="true">${p}</svg>`;
}

function labels(h: string, clickable = false) {
  const rs = byHash.get(h) ?? [];
  const items = rs.map(r => {
    const sync = r.k === 'local' && r.up && synced.has(r.up);
    const title = r.k === 'remote' ? `Remote branch ${r.s}` : r.k === 'tag' ? `Tag ${r.s}` : `${r.cur ? 'Current branch' : 'Branch'} ${r.s}${sync ? `, in sync with ${r.up}` : r.up ? ` (tracks ${r.up})` : ''}`;
    return `<span class="ref ${r.k}${r.cur ? ' cur' : ''}"${clickable ? ` data-filter="${esc(r.s)}" role="button" tabindex="0"` : ''} title="${esc(title)}">${r.k === 'tag' ? ICON.tag : ''}${esc(r.s)}${sync ? '<span class="sync" aria-hidden="true">⇅</span>' : ''}</span>`;
  });
  if (h === head && !curBranch) items.unshift('<span class="ref head" title="Detached HEAD">HEAD</span>');
  return items.length ? `<span class="refs">${items.join('')}</span>` : '';
}

function rowHtml(r: Row, i: number) {
  const s = sel.has(r.h);
  const cls = ['row', s && 'sel', i === cursor && 'cur', r.p.length > 1 && 'merge', r.h === head && 'head',
    layout.opts.mine && me && r.e === me && 'mine', layout.opts.branch && inBranch.has(r.h) && 'onb',
    drop?.i === i && `drop-${drop.zone}`].filter(Boolean).join(' ');
  const renamed = fixed && r.fp && r.fp !== fixed.paths[0] ? `<span class="dim path" title="Path at this commit">${esc(r.fp)}</span>` : '';
  return `<div class="${cls}" id="r${i}" role="option" aria-selected="${s}" aria-posinset="${i + 1}" aria-setsize="${more ? -1 : rows.length}" aria-label="${esc(`${r.s}, ${r.a}, ${fullDate(r.t)}, ${r.h.slice(0, 8)}${r.p.length > 1 ? ', merge commit' : ''}${(byHash.get(r.h) ?? []).map(x => `, ${x.k === 'tag' ? 'tag' : 'branch'} ${x.s}`).join('')}`)}" data-i="${i}" draggable="${canRewrite(r.h)}" ${ctxAttr({ webviewSection: 'gitwrightCommit' })}>`
    + `<span class="subj">${graphOn && r.g ? graphSvg(r.g, r.h === head) : ''}<span class="msg" title="${esc(r.s)}">${esc(r.s)}</span>${renamed}${labels(r.h)}</span>`
    + `<span class="author" title="${esc(`${r.a} <${r.e}>`)}">${esc(r.a)}</span>`
    + `<span class="date" title="${esc(fullDate(r.t))}">${esc(when(r.t))}</span>`
    + `<span class="hash" title="${r.h}">${r.h.slice(0, 8)}</span></div>`;
}

function paint() {
  spacer.style.height = `${rows.length * RH}px`;
  const top = list.scrollTop, h = list.clientHeight;
  const first = Math.max(0, Math.floor(top / RH) - 8), last = Math.min(rows.length, Math.ceil((top + h) / RH) + 8);
  let html = '';
  for (let i = first; i < last; i++) html += rowHtml(rows[i], i);
  rowsEl.style.transform = `translateY(${first * RH}px)`;
  rowsEl.innerHTML = html;
  if (more && !requested && !loading && last >= rows.length - 300) { requested = true; post({ type: 'more' }); }
  renderStatus();
}
let raf = 0;
list.addEventListener('scroll', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(paint); }, { passive: true });
new ResizeObserver(() => paint()).observe(list);

/** Selection changes only touch classes, so the element under the mouse survives and click/dblclick still fire. */
function syncRows() {
  for (const el of rowsEl.children as HTMLCollectionOf<HTMLElement>) {
    const i = +el.dataset.i!, s = sel.has(rows[i].h);
    el.classList.toggle('sel', s);
    el.classList.toggle('cur', i === cursor);
    el.setAttribute('aria-selected', String(s));
  }
}

const ordered = () => [...sel].filter(h => index.has(h)).sort((a, b) => index.get(a)! - index.get(b)!);

let dTimer = 0;
function selChanged(fetch = true) {
  const hs = ordered();
  list.dataset.vscodeContext = JSON.stringify({
    webviewSection: 'gitwrightList', preventDefaultContextMenuItems: true, root, vid, hashes: hs,
    glSingle: hs.length === 1, glMulti: hs.length > 1, glTwo: hs.length === 2,
    glHead: hs.length === 1 && hs[0] === head, glRw: hs.length > 0 && hs.every(canRewrite),
  });
  list.setAttribute('aria-activedescendant', cursor >= 0 && document.getElementById(`r${cursor}`) ? `r${cursor}` : '');
  syncRows();
  renderStatus();
  if (!fetch) return;
  clearTimeout(dTimer);
  dTimer = window.setTimeout(() => {
    detailsKey++;
    if (!hs.length) { renderFiles([]); renderCommit(null); return; }
    post({ type: 'select', hashes: hs, key: detailsKey });
  }, 120);
}

function setSel(hs: Iterable<string>, cur: number, anc = cur) { sel = new Set(hs); cursor = cur; anchor = anc; selChanged(); }
function selectOnly(i: number) { setSel([rows[i].h], i); }
function selectRange(a: number, b: number, add: boolean) {
  const s = add ? new Set(sel) : new Set<string>();
  for (let i = Math.min(a, b); i <= Math.max(a, b); i++) s.add(rows[i].h);
  setSel(s, b, a);
}
function toggle(i: number) {
  const s = new Set(sel);
  s.has(rows[i].h) ? s.delete(rows[i].h) : s.add(rows[i].h);
  setSel(s, i);
}
function ensureVisible(i: number) {
  const top = i * RH;
  if (top < list.scrollTop) list.scrollTop = top;
  else if (top + RH > list.scrollTop + list.clientHeight) list.scrollTop = top + RH - list.clientHeight;
}
function revealHash(h: string) {
  const i = index.get(h);
  if (i === undefined) return post({ type: 'reveal', hash: h });
  selectOnly(i);
  list.scrollTop = Math.max(0, i * RH - list.clientHeight / 3);
  list.focus();
}

list.addEventListener('mousedown', e => {
  const i = rowIndex(e.target);
  if (i < 0) return;
  const h = rows[i].h, mod = isMac ? e.metaKey : e.ctrlKey;
  if (e.button === 2 || (isMac && e.ctrlKey)) { if (!sel.has(h)) selectOnly(i); return; } // right click keeps a multi-selection
  if (e.button !== 0) return;
  pendingCollapse = -1;
  if (e.shiftKey) { e.preventDefault(); selectRange(anchor < 0 ? i : anchor, i, mod); }
  else if (mod) toggle(i);
  else if (sel.has(h) && sel.size > 1) pendingCollapse = i; // wait: this may become a drag of the whole selection
  else selectOnly(i);
});
list.addEventListener('click', e => {
  const i = rowIndex(e.target);
  if (i >= 0 && i === pendingCollapse) selectOnly(i);
  pendingCollapse = -1;
});
list.addEventListener('dblclick', e => { if (rowIndex(e.target) >= 0) openSelection(); });

function openSelection() {
  const hs = ordered();
  if (!hs.length) return;
  const r = rows[index.get(hs[0])!];
  if (hs.length === 1 && fixed?.paths.length === 1 && (fixed.follow || fixed.lines)) {
    post({ type: 'cmd', id: 'gitwright.fileDiff', ctx: { path: r.fp ?? fixed.paths[0], old: r.op, from: r.p[0] ?? `${r.h}^`, to: r.h } });
  } else post({ type: 'cmd', id: 'gitwright.showChanges', ctx: { hashes: hs } });
}

list.addEventListener('keydown', e => {
  const mod = isMac ? e.metaKey : e.ctrlKey, page = Math.max(1, Math.floor(list.clientHeight / RH) - 1);
  let to = -1;
  switch (e.key) {
    case 'ArrowDown': to = cursor + 1; break;
    case 'ArrowUp': to = cursor - 1; break;
    case 'PageDown': to = cursor + page; break;
    case 'PageUp': to = cursor - page; break;
    case 'Home': to = 0; break;
    case 'End': to = rows.length - 1; break;
    case 'Enter': e.preventDefault(); return openSelection();
    case 'Escape': if (sel.size > 1 && cursor >= 0) selectOnly(cursor); return;
    default:
      if (mod && e.key.toLowerCase() === 'c' && sel.size) { e.preventDefault(); post({ type: 'cmd', id: 'gitwright.copyHash', ctx: { hashes: ordered() } }); }
      else if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); setSel(rows.map(r => r.h), cursor, 0); }
      else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey && e.key !== ' ') $text.focus(); // type to filter
      return;
  }
  if (!rows.length) return;
  e.preventDefault();
  to = Math.max(0, Math.min(rows.length - 1, cursor < 0 ? 0 : to));
  if (e.shiftKey) selectRange(anchor < 0 ? to : anchor, to, false);
  else selectOnly(to);
  ensureVisible(to);
});

function renderStatus() {
  const st = $('status');
  if (drag && drop) {
    const t = short(rows[drop.i].h), n = drag.length === 1 ? 'the commit' : `${drag.length} commits`;
    st.textContent = drop.zone === 'onto' ? `Drop to fix up ${n} into ${t}. Hold ${isMac ? '⌥' : 'Alt'} to squash and edit the message.` : `Drop to move ${n} ${drop.zone === 'above' ? 'after' : 'before'} ${t}.`;
    return;
  }
  if (drag) { st.textContent = 'Drop onto a commit to combine, or between commits to reorder.'; return; }
  const count = rows.length ? `${rows.length.toLocaleString()}${more ? '+' : ''} commits` : '';
  st.textContent = [count, sel.size > 1 && `${sel.size} selected`, loading && 'Loading…'].filter(Boolean).join(' · ');
}

// ---------- drag & drop history editing ----------
list.addEventListener('dragstart', e => {
  const i = rowIndex(e.target);
  if (i < 0 || !e.dataTransfer) return;
  if (!sel.has(rows[i].h)) selectOnly(i);
  pendingCollapse = -1;
  drag = ordered();
  if (!drag.every(canRewrite)) { e.preventDefault(); drag = null; return; }
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', drag.join(' '));
  const ghost = document.createElement('div');
  ghost.className = 'ghost';
  ghost.textContent = drag.length === 1 ? rows[i].s : `${drag.length} commits`;
  document.body.appendChild(ghost);
  e.dataTransfer.setDragImage(ghost, 10, 10);
  setTimeout(() => ghost.remove());
  renderStatus();
});
list.addEventListener('dragover', e => {
  if (!drag) return;
  const i = rowIndex(e.target);
  const el = (e.target as Element).closest('.row');
  let next: typeof drop = null;
  if (i >= 0 && el && !drag.includes(rows[i].h) && canRewrite(rows[i].h)) {
    const b = el.getBoundingClientRect(), y = (e.clientY - b.top) / b.height;
    next = { i, zone: y < 0.28 ? 'above' : y > 0.72 ? 'below' : 'onto' };
    e.preventDefault();
    e.dataTransfer!.dropEffect = 'move';
  }
  if (next?.i !== drop?.i || next?.zone !== drop?.zone) { drop = next; syncDrop(); }
});
list.addEventListener('drop', e => {
  e.preventDefault();
  if (drag && drop) post({ type: 'cmd', id: 'gitwright.dnd', ctx: { hashes: drag, target: rows[drop.i].h, zone: drop.zone, alt: e.altKey } });
  endDrag();
});
list.addEventListener('dragend', endDrag);
list.addEventListener('dragleave', e => { if (!list.contains(e.relatedTarget as Node)) { drop = null; syncDrop(); } });
// dragend is lost if the dragged row was scrolled out of the DOM; the first mouse move afterwards cleans up.
document.addEventListener('mousemove', e => { if (drag && !e.buttons) endDrag(); });
function endDrag() { drag = null; drop = null; syncDrop(); }
// Toggle classes instead of repainting: removing the dragged element mid-drag would cancel the drag.
function syncDrop() {
  for (const el of rowsEl.children as HTMLCollectionOf<HTMLElement>) {
    const i = +el.dataset.i!;
    for (const z of ['above', 'below', 'onto']) el.classList.toggle(`drop-${z}`, drop?.i === i && drop.zone === z);
  }
  renderStatus();
}

// ---------- branches pane ----------
interface TNode { key: string; label: string; kids: Map<string, TNode>; ref?: Ref }

function treeOf(rs: Ref[], key: string, name: (r: Ref) => string): TNode {
  const top: TNode = { key, label: '', kids: new Map() };
  for (const r of rs) {
    const parts = name(r).split('/');
    let n = top;
    parts.forEach((p, i) => {
      const leaf = i === parts.length - 1, k = `${n.key}/${p}${leaf ? '' : '/'}`;
      let c = n.kids.get(k);
      if (!c) n.kids.set(k, (c = { key: k, label: p, kids: new Map() }));
      if (leaf) c.ref = r;
      n = c;
    });
  }
  return top;
}
const countRefs = (n: TNode): number => (n.ref ? 1 : 0) + [...n.kids.values()].reduce((s, k) => s + countRefs(k), 0);

function leafHtml(r: Ref, label: string, depth: number) {
  const fav = favorites.has(r.n);
  const ctx = { webviewSection: 'gitwrightRef', preventDefaultContextMenuItems: true, root, vid, ref: r.n, name: r.s, remote: r.r, glKind: r.k, glCur: !!r.cur, glFav: fav };
  const track = [r.ah ? `<span title="${r.ah} commit${r.ah > 1 ? 's' : ''} to push">↑${r.ah}</span>` : '', r.bh ? `<span title="${r.bh} commit${r.bh > 1 ? 's' : ''} to pull">↓${r.bh}</span>` : ''].join('');
  const active = $branch.value.trim() === r.s;
  return `<div class="tn leaf${r.cur ? ' cur' : ''}${active ? ' active' : ''}" role="treeitem" tabindex="-1" style="--d:${depth}" data-h="${r.h}" data-name="${esc(r.s)}" ${ctxAttr(ctx)} title="${esc(`${r.n}\nClick: jump to it · Double-click: show only this branch`)}">`
    + `${r.k === 'tag' ? ICON.tag : r.k === 'remote' ? ICON.cloud : ICON.branch}<span class="nm">${esc(label)}</span>${fav ? `<span class="fav" title="Favorite">${ICON.star}</span>` : ''}<span class="track">${track}</span></div>`;
}

function nodeHtml(n: TNode, depth: number, open: boolean): string {
  const kids = [...n.kids.values()].sort((a, b) => Number(!!a.ref) - Number(!!b.ref) || a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
  return kids.map(k => {
    if (k.ref && !k.kids.size) return leafHtml(k.ref, k.label, depth);
    const isOpen = open || !collapsed.has(k.key);
    return `<div class="tn folder" role="treeitem" tabindex="-1" aria-expanded="${isOpen}" style="--d:${depth}" data-key="${esc(k.key)}"><span class="tw" aria-hidden="true"></span><span class="nm">${esc(k.label)}</span><span class="cnt">${countRefs(k)}</span></div>`
      + (isOpen ? `<div role="group">${nodeHtml(k, depth + 1, open)}</div>` : '');
  }).join('');
}

function section(key: string, label: string, body: string, count: number, open: boolean) {
  if (!count) return '';
  const isOpen = open || !collapsed.has(key);
  return `<div class="tn folder sec" role="treeitem" tabindex="-1" aria-expanded="${isOpen}" style="--d:0" data-key="${key}"><span class="tw" aria-hidden="true"></span><span class="nm">${label}</span><span class="cnt">${count}</span></div>`
    + (isOpen ? `<div role="group">${body}</div>` : '');
}

function renderRefs() {
  const q = $<HTMLInputElement>('refFilter').value.trim().toLowerCase();
  const match = (r: Ref) => !q || r.s.toLowerCase().includes(q);
  const of = (k: Kind) => refs.filter(r => r.k === k && match(r));
  const local = of('local'), remote = of('remote'), tags = of('tag'), favs = refs.filter(r => favorites.has(r.n) && match(r));
  const byRemote = new Map<string, Ref[]>();
  for (const r of remote) byRemote.set(r.r ?? r.s.split('/')[0], [...(byRemote.get(r.r ?? r.s.split('/')[0]) ?? []), r]);
  const headCtx = { webviewSection: 'gitwrightRef', preventDefaultContextMenuItems: true, root, vid, ref: 'HEAD', name: 'HEAD', glKind: 'head', glCur: true };
  let html = head ? `<div class="tn leaf headItem" role="treeitem" tabindex="-1" style="--d:0" data-h="${head}" data-name="HEAD" ${ctxAttr(headCtx)} title="Click: jump to HEAD · Double-click: show only the current branch">${ICON.head}<span class="nm">HEAD${curBranch ? ` <span class="dim">(${esc(curBranch)})</span>` : ' <span class="dim">(detached)</span>'}</span></div>` : '';
  html += section('fav', 'Favorites', favs.map(r => leafHtml(r, r.s, 1)).join(''), favs.length, !!q);
  html += section('local', 'Local', nodeHtml(treeOf(local, 'local', r => r.s), 1, !!q), local.length, !!q);
  html += section('remote', 'Remote', [...byRemote].map(([name, rs]) => {
    const key = `remote/${name}/`, open = !!q || !collapsed.has(key);
    return `<div class="tn folder" role="treeitem" tabindex="-1" aria-expanded="${open}" style="--d:1" data-key="${esc(key)}"><span class="tw" aria-hidden="true"></span>${ICON.cloud}<span class="nm">${esc(name)}</span><span class="cnt">${rs.length}</span></div>`
      + (open ? `<div role="group">${nodeHtml(treeOf(rs, key, r => r.s.slice(name.length + 1)), 2, !!q)}</div>` : '');
  }).join(''), remote.length, !!q);
  html += section('tags', 'Tags', nodeHtml(treeOf(tags, 'tags', r => r.s), 1, !!q), tags.length, !!q);
  const tree = $('refTree');
  const focusKey = (document.activeElement as HTMLElement)?.closest?.('#refTree') ? (document.activeElement as HTMLElement).dataset.key ?? (document.activeElement as HTMLElement).dataset.name : undefined;
  tree.innerHTML = html || `<p class="dim pad">${q ? 'No matching branches.' : 'No branches yet.'}</p>`;
  tree.querySelector('.tn')?.setAttribute('tabindex', '0'); // roving tabindex entry point
  if (focusKey) (tree.querySelector(`[data-key="${CSS.escape(focusKey)}"],[data-name="${CSS.escape(focusKey)}"]`) as HTMLElement | null)?.focus();
}

function filterToBranch(name: string) {
  $branch.value = $branch.value.trim() === name ? '' : name;
  query(0);
  renderRefs();
}

const tree = $('refTree');
tree.addEventListener('click', e => {
  const n = (e.target as Element).closest('.tn') as HTMLElement | null;
  if (!n) return;
  n.focus();
  if (n.dataset.key) { collapsed.has(n.dataset.key) ? collapsed.delete(n.dataset.key) : collapsed.add(n.dataset.key); renderRefs(); }
  else if (n.dataset.h) revealHash(n.dataset.h);
});
tree.addEventListener('dblclick', e => {
  const n = (e.target as Element).closest('.tn.leaf') as HTMLElement | null;
  if (n?.dataset.name) filterToBranch(n.dataset.name);
});
tree.addEventListener('keydown', e => {
  const items = [...tree.querySelectorAll<HTMLElement>('.tn')], i = items.indexOf(document.activeElement as HTMLElement), n = items[i];
  const go = (j: number) => { items[Math.max(0, Math.min(items.length - 1, j))]?.focus(); e.preventDefault(); };
  if (e.key === 'ArrowDown') go(i + 1);
  else if (e.key === 'ArrowUp') go(i - 1);
  else if (!n) return;
  else if (e.key === 'ArrowRight' && n.dataset.key && collapsed.has(n.dataset.key)) { collapsed.delete(n.dataset.key); renderRefs(); e.preventDefault(); }
  else if (e.key === 'ArrowLeft' && n.dataset.key && !collapsed.has(n.dataset.key)) { collapsed.add(n.dataset.key); renderRefs(); e.preventDefault(); }
  else if (e.key === 'Enter' && n.dataset.name) { filterToBranch(n.dataset.name); e.preventDefault(); }
  else if (e.key === ' ' && n.dataset.h) { revealHash(n.dataset.h); e.preventDefault(); }
});
$('refFilter').addEventListener('input', renderRefs);
$('refFilter').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown') { tree.querySelector<HTMLElement>('.tn')?.focus(); e.preventDefault(); }
  if (e.key === 'Escape') { ($('refFilter') as HTMLInputElement).value = ''; renderRefs(); }
});

// ---------- details pane ----------
function renderFiles(fs: Change[]) {
  files = fs; fileCursor = -1;
  const el = $('files');
  if (!sel.size) { el.innerHTML = '<p class="dim pad">Select a commit to see its changes.</p>'; return; }
  el.innerHTML = `<div class="ph">${fs.length} file${fs.length === 1 ? '' : 's'} changed${sel.size > 1 ? ` in ${sel.size} commits` : ''}</div>`
    + fs.map((f, i) => `<div class="file" role="option" tabindex="-1" data-i="${i}" ${ctxAttr({ webviewSection: 'gitwrightFile', preventDefaultContextMenuItems: true, root, vid, glSt: f.st, ...f })} title="${esc(f.old ? `${f.old} → ${f.path}` : f.path)}">`
      + `<span class="st st-${f.st}" title="${({ A: 'Added', M: 'Modified', D: 'Deleted', R: 'Renamed', C: 'Copied', T: 'Type changed' } as Record<string, string>)[f.st] ?? f.st}">${f.st}</span>`
      + `<span class="fn">${esc(base(f.path))}</span><span class="dir">${esc(dir(f.path))}${f.old ? ` ← ${esc(f.old)}` : ''}</span></div>`).join('');
}

function openFile(i: number, preview: boolean) {
  if (!files[i]) return;
  fileCursor = i;
  document.querySelectorAll('#files .file').forEach((el, j) => el.classList.toggle('sel', j === i));
  post({ type: 'cmd', id: 'gitwright.fileDiff', ctx: { ...files[i], preview } });
}
const fileIdx = (t: EventTarget | null) => { const el = (t as Element).closest('.file') as HTMLElement | null; return el ? +el.dataset.i! : -1; };
$('files').addEventListener('click', e => { const i = fileIdx(e.target); if (i >= 0) openFile(i, true); });
$('files').addEventListener('dblclick', e => { const i = fileIdx(e.target); if (i >= 0) openFile(i, false); });
$('files').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const i = Math.max(0, Math.min(files.length - 1, fileCursor + (e.key === 'ArrowDown' ? 1 : -1)));
    openFile(i, true);
    ($('files').querySelector(`[data-i="${i}"]`) as HTMLElement | null)?.scrollIntoView({ block: 'nearest' });
    e.preventDefault();
  } else if (e.key === 'Enter' && fileCursor >= 0) openFile(fileCursor, false);
});

/** Escapes text, turning URLs and hashes of loaded commits into links. */
function linkify(text: string) {
  let out = '', last = 0;
  for (const m of text.matchAll(/https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]|\b[0-9a-f]{7,40}\b/g)) {
    const s = m[0];
    out += esc(text.slice(last, m.index));
    if (s.startsWith('http')) out += `<a href="${esc(s)}">${esc(s)}</a>`;
    else {
      const full = [...index.keys()].find(k => k.startsWith(s));
      out += full ? `<a href="#" data-go="${full}">${s}</a>` : s;
    }
    last = m.index! + s.length;
  }
  return out + esc(text.slice(last));
}

function renderCommit(d: Details | null) {
  const el = $('details');
  if (!d) {
    const hs = ordered();
    el.innerHTML = hs.length > 1
      ? `<div class="subject">${hs.length} commits selected</div><ul class="multi">${hs.slice(0, 50).map(h => { const r = rows[index.get(h)!]; return `<li><a href="#" data-go="${h}">${h.slice(0, 8)}</a> ${esc(r.s)}</li>`; }).join('')}${hs.length > 50 ? `<li class="dim">and ${hs.length - 50} more</li>` : ''}</ul>`
      : '';
    return;
  }
  const [subject, ...body] = d.b.split('\n');
  const person = (n: string, e: string, t: number) => `${esc(n)} <a href="mailto:${esc(e)}" class="dim">&lt;${esc(e)}&gt;</a><br><span class="dim">${esc(fullDate(t))}</span>`;
  el.innerHTML = `<div class="subject">${linkify(subject)}</div>`
    + (body.join('\n').trim() ? `<pre class="body">${linkify(body.join('\n').trim())}</pre>` : '')
    + `<dl>`
    + `<dt>Commit</dt><dd><code>${d.h}</code> <a href="#" data-copy="${d.h}" title="Copy full hash">Copy</a></dd>`
    + (d.p.length ? `<dt>Parent${d.p.length > 1 ? 's' : ''}</dt><dd>${d.p.map(p => `<a href="#" data-go="${p}"><code>${p.slice(0, 8)}</code></a>`).join(' ')}</dd>` : '')
    + `<dt>Author</dt><dd>${person(d.an, d.ae, d.at)}</dd>`
    + (d.cn !== d.an || d.ce !== d.ae ? `<dt>Committer</dt><dd>${person(d.cn, d.ce, d.ct)}</dd>` : '')
    + (byHash.has(d.h) ? `<dt>Refs</dt><dd>${labels(d.h, true)}</dd>` : '')
    + `<dt>Branches</dt><dd id="contains" class="dim">Looking…</dd></dl>`;
}

function onContains(m: { hash: string; list: string[]; total: number }) {
  const el = $('contains');
  if (!el || ordered()[0] !== m.hash) return;
  el.classList.remove('dim');
  el.innerHTML = !m.total ? '<span class="dim">Not on any branch</span>'
    : `<span class="dim">In ${m.total} branch${m.total === 1 ? '' : 'es'}:</span> ${m.list.map(b => `<a href="#" data-filter="${esc(b)}">${esc(b)}</a>`).join(', ')}`
      + (m.total > m.list.length ? ` <a href="#" data-all="${m.hash}">Show all</a>` : '');
}

$('details').addEventListener('click', e => {
  const a = (e.target as Element).closest('a,[data-filter]') as HTMLElement | null;
  if (!a || a.getAttribute('href')?.startsWith('http') || a.getAttribute('href')?.startsWith('mailto')) return;
  e.preventDefault();
  if (a.dataset.go) revealHash(a.dataset.go);
  else if (a.dataset.copy) post({ type: 'cmd', id: 'gitwright.copyHash', ctx: { hashes: [a.dataset.copy] } });
  else if (a.dataset.filter) filterToBranch(a.dataset.filter);
  else if (a.dataset.all) post({ type: 'contains', hash: a.dataset.all });
});

// ---------- operation-in-progress banner ----------
function onState(s: RepoState | null) {
  const el = $('banner');
  el.hidden = !s;
  if (!s) return;
  const what = ({ rebase: 'Rebase', merge: 'Merge', 'cherry-pick': 'Cherry-pick', revert: 'Revert' } as Record<string, string>)[s.kind] ?? s.kind;
  const msg = s.conflicts ? `${what} paused: ${s.conflicts} file${s.conflicts > 1 ? 's have' : ' has'} conflicts. Resolve and stage them, then continue.`
    : s.edit ? `${what} paused so you can edit this commit. Make your changes and click Continue (staged changes are amended automatically).`
    : `${what} in progress.`;
  const btn = (op: string, label: string, primary = false) => `<button data-op="${op}" class="${primary ? 'primary' : 'secondary'}">${label}</button>`;
  el.innerHTML = `<span class="msg">${esc(msg)}${s.step ? ` <span class="dim">Step ${esc(s.step)}</span>` : ''}</span>`
    + (s.conflicts ? btn('resolve', 'Resolve Conflicts') : '') + btn('continue', 'Continue', !s.conflicts)
    + (s.kind !== 'merge' ? btn('skip', 'Skip Commit') : '') + btn('abort', 'Abort');
}
$('banner').addEventListener('click', e => {
  const op = ((e.target as Element).closest('[data-op]') as HTMLElement | null)?.dataset.op;
  if (op) post({ type: 'cmd', id: 'gitwright.repoOp', ctx: { op } });
});

// ---------- message dialog ----------
const dlg = $<HTMLDialogElement>('dlg'), dlgText = $<HTMLTextAreaElement>('dlgText');
let promptId = 0;
function openPrompt(m: { id: number; title: string; value: string; ok: string }) {
  promptId = m.id;
  $('dlgTitle').textContent = m.title;
  $('dlgOk').textContent = m.ok || 'OK';
  dlgText.value = m.value;
  dlg.returnValue = '';
  dlg.showModal();
  dlgText.focus();
  dlgText.setSelectionRange(0, m.value.split('\n')[0].length);
}
dlg.addEventListener('close', () => post({ type: 'prompt', id: promptId, value: dlg.returnValue === 'ok' ? dlgText.value : null }));
dlgText.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); dlg.close('ok'); } });

// ---------- toolbar, layout, splitters ----------
const pressed = (b: HTMLElement) => b.getAttribute('aria-pressed') === 'true';
const setPressed = (b: HTMLElement, v: boolean) => b.setAttribute('aria-pressed', String(v));
for (const b of [$regex, $case]) b.addEventListener('click', () => { setPressed(b, !pressed(b)); if ($text.value.trim()) query(0); });
$text.addEventListener('input', () => query());
$user.addEventListener('input', () => query(400));
$branch.addEventListener('change', () => { query(0); renderRefs(); });
$branch.addEventListener('keydown', e => { if (e.key === 'Enter') { query(0); renderRefs(); } });
$paths.addEventListener('change', () => query(0));
$since.addEventListener('change', () => query(0));
for (const i of [$text, $branch, $user, $paths]) i.addEventListener('keydown', e => {
  if (e.key === 'Escape' && i.value) { i.value = ''; query(0); renderRefs(); e.stopPropagation(); }
  else if (e.key === 'ArrowDown' && i === $text) { list.focus(); if (cursor < 0 && rows.length) selectOnly(0); e.preventDefault(); }
});
$('clear').addEventListener('click', clearFilters);
$('repo').addEventListener('change', e => post({ type: 'repo', root: (e.target as HTMLSelectElement).value }));
document.querySelectorAll<HTMLInputElement>('[data-opt]').forEach(i => i.addEventListener('change', () => {
  const k = i.dataset.opt as keyof Opts;
  layout.opts[k] = i.checked;
  saveLayout();
  if (k === 'mine' || k === 'branch') { computeHighlights(); paint(); } else query(0);
}));
document.addEventListener('click', e => { const o = $<HTMLDetailsElement>('opts'); if (o.open && !o.contains(e.target as Node)) o.open = false; });
document.addEventListener('keydown', e => {
  if ((isMac ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); $text.focus(); $text.select(); }
});
$('toggleRefs').addEventListener('click', () => { layout.showRefs = !layout.showRefs; applyLayout(); saveLayout(); });
$('toggleSide').addEventListener('click', () => { layout.showSide = !layout.showSide; applyLayout(); saveLayout(); });

function applyLayout() {
  const s = document.documentElement.style;
  s.setProperty('--refs-w', `${layout.refs}px`);
  s.setProperty('--side-w', `${layout.side}px`);
  s.setProperty('--files-h', `${layout.files}%`);
  for (const c of Object.keys(layout.cols) as Col[]) s.setProperty(`--col-${c}`, `${layout.cols[c]}px`);
  document.body.classList.toggle('no-refs', !layout.showRefs);
  document.body.classList.toggle('no-side', !layout.showSide);
  setPressed($('toggleRefs'), layout.showRefs);
  setPressed($('toggleSide'), layout.showSide);
  $('toggleRefs').title = `${layout.showRefs ? 'Hide' : 'Show'} the branches pane`;
  $('toggleSide').title = `${layout.showSide ? 'Hide' : 'Show'} the details pane`;
  $('toggleRefs').hidden = !!fixed;
}
let saveTimer = 0;
function saveLayout() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => post({ type: 'layout', layout: fixed ? { ...layout, showRefs: true } : layout }), 300);
}

document.querySelectorAll<HTMLElement>('.vsplit,.hsplit').forEach(s => s.addEventListener('pointerdown', e => {
  const pane = s.dataset.pane, horizontal = s.classList.contains('hsplit');
  const start = horizontal ? e.clientY : e.clientX, initial = pane === 'refs' ? layout.refs : pane === 'side' ? layout.side : layout.files;
  const sideH = $('side').clientHeight;
  s.setPointerCapture(e.pointerId);
  s.classList.add('dragging');
  const onMove = (ev: PointerEvent) => {
    const d = (horizontal ? ev.clientY : ev.clientX) - start;
    if (pane === 'refs') layout.refs = Math.max(120, Math.min(600, initial + d));
    else if (pane === 'side') layout.side = Math.max(200, Math.min(900, initial - d));
    else layout.files = Math.max(15, Math.min(85, initial + (d / sideH) * 100));
    applyLayout();
  };
  s.addEventListener('pointermove', onMove);
  s.addEventListener('pointerup', () => { s.removeEventListener('pointermove', onMove); s.classList.remove('dragging'); saveLayout(); paint(); }, { once: true });
}));

// Column handles sit on a column's left edge, so dragging left widens it; the Commit column takes the rest.
document.querySelectorAll<HTMLElement>('.csplit').forEach(h => {
  const col = h.dataset.col as Col;
  h.addEventListener('pointerdown', e => {
    e.preventDefault();
    const start = e.clientX, initial = layout.cols[col];
    h.setPointerCapture(e.pointerId);
    h.classList.add('dragging');
    const onMove = (ev: PointerEvent) => { layout.cols[col] = Math.max(40, Math.min(480, initial - (ev.clientX - start))); applyLayout(); };
    h.addEventListener('pointermove', onMove);
    h.addEventListener('pointerup', () => { h.removeEventListener('pointermove', onMove); h.classList.remove('dragging'); saveLayout(); }, { once: true });
  });
  h.addEventListener('dblclick', () => { layout.cols[col] = defaultCols[col]; applyLayout(); saveLayout(); });
});

// ---------- dates ----------
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const dateFmt = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const fullFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short' });
const fullDate = (t: number) => fullFmt.format(t * 1000);
function when(t: number) {
  const d = new Date(t * 1000), now = new Date(), mins = (now.getTime() - d.getTime()) / 60000;
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${Math.floor(mins)} min ago`;
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 864e5);
  if (days === 0) return `Today ${timeFmt.format(d)}`;
  if (days === 1) return `Yesterday ${timeFmt.format(d)}`;
  return `${dateFmt.format(d)} ${timeFmt.format(d)}`;
}

post({ type: 'ready' });
