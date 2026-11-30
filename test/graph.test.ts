import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { layout, newGraph } from '../src/graph';

test('a straight line stays in lane 0', () => {
  const rows = layout([{ h: 'c', p: ['b'] }, { h: 'b', p: ['a'] }, { h: 'a', p: [] }], newGraph());
  assert.deepEqual(rows.map(r => [r.c, r.w]), [[0, 1], [0, 1], [0, 1]]);
  assert.deepEqual(rows[0].l, [0, 1, 0, 2, 0]); // top commit: only the edge down to its parent
  assert.deepEqual(rows[2].l, [0, 0, 0, 1, 0]); // root: only the edge in from its child
});

test('a merge opens a second lane that rejoins at the fork point', () => {
  // m merges f into b; both come from a.
  const rows = layout([
    { h: 'm', p: ['b', 'f'] },
    { h: 'f', p: ['a'] },
    { h: 'b', p: ['a'] },
    { h: 'a', p: [] },
  ], newGraph());
  assert.equal(rows[0].c, 0);
  assert.equal(rows[1].c, 1, 'the merged branch gets its own lane');
  assert.equal(rows[2].c, 0);
  assert.equal(rows[3].c, 0, 'both lanes converge on the common parent');
  assert.equal(rows[2].w, 2, 'the side lane bends back in on the row above the fork point');
  assert.equal(rows[3].w, 1);
  assert.notEqual(rows[0].k, rows[1].k, 'lanes get different colours');
});

test('layout continues across pages', () => {
  const st = newGraph();
  const a = layout([{ h: 'c', p: ['b'] }], st);
  const b = layout([{ h: 'b', p: ['a'] }], st);
  assert.equal(a[0].c, 0);
  assert.equal(b[0].c, 0);
  assert.equal(b[0].k, a[0].k);
});
