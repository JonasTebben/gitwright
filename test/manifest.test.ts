// Keeps package.json and the registered commands in sync.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';

const root = path.join(__dirname, '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const src = fs.readFileSync(path.join(root, 'src', 'commands.ts'), 'utf8');
const registered = new Set([...src.matchAll(/reg\('(\w+)'/g)].map(m => `gitwright.${m[1]}`));
for (const mode of ['Soft', 'Mixed', 'Hard', 'Keep']) registered.add(`gitwright.reset${mode}`); // registered in a loop
const declared = new Set<string>(pkg.contributes.commands.map((c: { command: string }) => c.command));

test('every declared command is registered', () => {
  assert.deepEqual([...declared].filter(c => !registered.has(c)), []);
});

test('every registered command is declared', () => {
  assert.deepEqual([...registered].filter(c => !declared.has(c)), []);
});

test('menus only reference declared commands and submenus', () => {
  const submenus = new Set(pkg.contributes.submenus.map((s: { id: string }) => s.id));
  for (const [menu, items] of Object.entries<{ command?: string; submenu?: string }[]>(pkg.contributes.menus)) {
    for (const i of items) {
      if (i.command) assert.ok(declared.has(i.command), `${menu}: ${i.command}`);
      if (i.submenu) assert.ok(submenus.has(i.submenu), `${menu}: ${i.submenu}`);
    }
  }
});

test('webview commands the log posts are declared', () => {
  const web = fs.readFileSync(path.join(root, 'webview', 'log.ts'), 'utf8');
  for (const [, id] of web.matchAll(/id: '(gitwright\.\w+)'/g)) assert.ok(declared.has(id), id);
});
