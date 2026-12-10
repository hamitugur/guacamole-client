const test = require('node:test');
const assert = require('node:assert');
const L = require('../layout.js');

const P = (id) => ({ type: 'pane', id });
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} !~ ${b}`);

/** Canonical-form invariants every operation must preserve. */
function assertCanonical(node) {
  if (node === null) return;
  L.validate(node);
  if (node.type === 'split') {
    assert.ok(node.children.length >= 2, 'split with <2 children');
    for (const c of node.children) {
      if (c.type === 'split') assert.notStrictEqual(c.dir, node.dir, 'same-dir nesting');
      assertCanonical(c);
    }
  }
}

// ---------- splitPane ----------

test('splitPane on root pane wraps in a split', () => {
  const t = L.splitPane(P('a'), 'a', 'row', 'b');
  assert.deepStrictEqual(t, { type: 'split', dir: 'row', children: [P('a'), P('b')], sizes: [0.5, 0.5] });
});

test('splitPane before places new pane first', () => {
  const t = L.splitPane(P('a'), 'a', 'col', 'b', 'before');
  assert.deepStrictEqual(L.paneIds(t), ['b', 'a']);
  assert.strictEqual(t.dir, 'col');
});

test('splitPane same dir adds sibling and halves only the split pane', () => {
  let t = L.splitPane(P('a'), 'a', 'row', 'b'); // [.5,.5]
  t = L.splitPane(t, 'b', 'row', 'c'); // [.5,.25,.25]
  assert.deepStrictEqual(L.paneIds(t), ['a', 'b', 'c']);
  assert.deepStrictEqual(t.sizes, [0.5, 0.25, 0.25]);
  assertCanonical(t);
});

test('splitPane different dir wraps only that pane', () => {
  let t = L.splitPane(P('a'), 'a', 'row', 'b');
  t = L.splitPane(t, 'b', 'col', 'c');
  assert.strictEqual(t.dir, 'row');
  assert.strictEqual(t.children[1].type, 'split');
  assert.strictEqual(t.children[1].dir, 'col');
  assert.deepStrictEqual(t.sizes, [0.5, 0.5]);
  assertCanonical(t);
});

test('splitPane does not mutate input and rejects bad input', () => {
  const t = L.splitPane(P('a'), 'a', 'row', 'b');
  const snap = JSON.stringify(t);
  L.splitPane(t, 'a', 'col', 'c');
  assert.strictEqual(JSON.stringify(t), snap);
  assert.throws(() => L.splitPane(t, 'zzz', 'row', 'c'));
  assert.throws(() => L.splitPane(t, 'a', 'row', 'b')); // duplicate id
  assert.throws(() => L.splitPane(t, 'a', 'diag', 'c'));
});

// ---------- removePane ----------

test('removePane of last pane gives null', () => {
  assert.strictEqual(L.removePane(P('a'), 'a'), null);
});

test('removePane collapses single-child split and renormalizes', () => {
  const t = L.splitPane(P('a'), 'a', 'row', 'b');
  assert.deepStrictEqual(L.removePane(t, 'a'), P('b'));

  let u = L.splitPane(L.splitPane(P('a'), 'a', 'row', 'b'), 'b', 'row', 'c'); // .5 .25 .25
  u = L.removePane(u, 'a');
  assert.deepStrictEqual(u.sizes, [0.5, 0.5]);
  assertCanonical(u);
});

test('removePane flattens when collapse exposes same-dir split', () => {
  // row[a, col[b, row[c, d]]]  -> remove b -> row[a, c, d]
  let t = L.splitPane(P('a'), 'a', 'row', 'b');
  t = L.splitPane(t, 'b', 'col', 'x');
  t = L.splitPane(t, 'x', 'row', 'd');
  t = L.removePane(t, 'b');
  assertCanonical(t);
  assert.strictEqual(t.dir, 'row');
  assert.deepStrictEqual(L.paneIds(t), ['a', 'x', 'd']);
  near(t.sizes.reduce((a, b) => a + b), 1);
  near(t.sizes[0], 0.5);
  near(t.sizes[1], 0.25);
});

test('removePane unknown id throws', () => {
  assert.throws(() => L.removePane(P('a'), 'q'));
});

// ---------- resize ----------

test('resize moves divider and keeps sum 1', () => {
  const t = L.splitPane(P('a'), 'a', 'row', 'b');
  const r = L.resize(t, [], 0, 0.1);
  near(r.sizes[0], 0.6);
  near(r.sizes[1], 0.4);
  assert.deepStrictEqual(t.sizes, [0.5, 0.5]); // input untouched
});

test('resize only affects the two neighbours', () => {
  let t = L.splitPane(L.splitPane(P('a'), 'a', 'row', 'b'), 'a', 'row', 'c'); // [.25,.25,.5]
  const r = L.resize(t, [], 0, 0.1);
  near(r.sizes[0], 0.35);
  near(r.sizes[1], 0.15);
  near(r.sizes[2], 0.5);
});

test('resize respects minimum pane size (px)', () => {
  const t = L.splitPane(P('a'), 'a', 'row', 'b');
  // usable length 1000px, min 120px => min ratio .12
  const r = L.resize(t, [], 0, 10, { length: 1000, minSize: 120 });
  near(r.sizes[1], 0.12);
  near(r.sizes[0], 0.88);
  const r2 = L.resize(t, [], 0, -10, { length: 1000 });
  near(r2.sizes[0], 0.12);
});

test('resize does not move when already below minimum in the shrinking direction', () => {
  const t = { type: 'split', dir: 'row', children: [P('a'), P('b')], sizes: [0.05, 0.95] };
  const r = L.resize(t, [], 0, -0.02, { length: 1000 });
  near(r.sizes[0], 0.05);
  const grow = L.resize(t, [], 0, 0.1, { length: 1000 });
  near(grow.sizes[0], 0.15);
});

test('resize works on nested split paths and rejects bad paths', () => {
  let t = L.splitPane(P('a'), 'a', 'row', 'b');
  t = L.splitPane(t, 'b', 'col', 'c'); // row[a, col[b,c]]
  const r = L.resize(t, [1], 0, 0.2);
  near(r.children[1].sizes[0], 0.7);
  assert.deepStrictEqual(r.sizes, [0.5, 0.5]);
  assert.throws(() => L.resize(t, [0], 0, 0.1)); // pane, not split
  assert.throws(() => L.resize(t, [], 1, 0.1)); // index out of range
});

// ---------- equalize ----------

test('equalize one split vs whole tree', () => {
  let t = L.splitPane(P('a'), 'a', 'row', 'b');
  t = L.splitPane(t, 'b', 'col', 'c');
  t = L.resize(t, [], 0, 0.3);
  t = L.resize(t, [1], 0, 0.3);
  const e1 = L.equalize(t, [1]);
  near(e1.children[1].sizes[0], 0.5);
  near(e1.sizes[0], 0.8); // root untouched
  const eAll = L.equalize(t);
  assert.deepStrictEqual(eAll.sizes, [0.5, 0.5]);
  assert.deepStrictEqual(eAll.children[1].sizes, [0.5, 0.5]);
  assert.throws(() => L.equalize(t, [0]));
});

// ---------- swapPanes ----------

test('swapPanes swaps positions and keeps slot sizes', () => {
  let t = L.splitPane(L.splitPane(P('a'), 'a', 'row', 'b'), 'a', 'col', 'c');
  t = L.resize(t, [], 0, 0.2);
  const s = L.swapPanes(t, 'c', 'b');
  assert.deepStrictEqual(L.paneIds(s), L.paneIds(t).map((id) => (id === 'c' ? 'b' : id === 'b' ? 'c' : id)));
  assert.deepStrictEqual(s.sizes, t.sizes);
  assertCanonical(s);
  assert.deepStrictEqual(L.swapPanes(t, 'a', 'a'), t);
  assert.throws(() => L.swapPanes(t, 'a', 'nope'));
});

// ---------- movePaneToEdge ----------

test('movePaneToEdge to each edge', () => {
  const base = L.splitPane(L.splitPane(P('a'), 'a', 'row', 'b'), 'b', 'row', 'c'); // row[a,b,c]
  for (const [edge, dir, order] of [
    ['left', 'row', ['a', 'c', 'b']],
    ['right', 'row', ['a', 'b', 'c']],
    ['top', 'col', null],
    ['bottom', 'col', null],
  ]) {
    const m = L.movePaneToEdge(base, 'c', 'b', edge);
    assertCanonical(m);
    assert.deepStrictEqual(L.paneIds(m).slice().sort(), ['a', 'b', 'c']);
    if (order) assert.deepStrictEqual(L.paneIds(m), order);
    else {
      const path = L.findPane(m, 'b');
      assert.strictEqual(L.getNode(m, path.slice(0, -1)).dir, dir);
    }
  }
  const top = L.movePaneToEdge(base, 'a', 'c', 'top');
  assert.deepStrictEqual(L.paneIds(top), ['b', 'a', 'c']);
});

test('movePaneToEdge with two panes and onto itself', () => {
  const t = L.splitPane(P('a'), 'a', 'row', 'b');
  const m = L.movePaneToEdge(t, 'a', 'b', 'bottom');
  assert.strictEqual(m.dir, 'col');
  assert.deepStrictEqual(L.paneIds(m), ['b', 'a']);
  assert.deepStrictEqual(L.movePaneToEdge(t, 'a', 'a', 'left'), t);
  assert.throws(() => L.movePaneToEdge(t, 'a', 'b', 'middle'));
});

// ---------- grid ----------

test('grid R×C exact fit', () => {
  const ids = ['1', '2', '3', '4', '5', '6'];
  const g = L.grid(2, 3, ids);
  assertCanonical(g);
  assert.strictEqual(g.dir, 'col');
  assert.strictEqual(g.children.length, 2);
  g.children.forEach((r) => {
    assert.strictEqual(r.dir, 'row');
    assert.strictEqual(r.children.length, 3);
  });
  assert.deepStrictEqual(L.paneIds(g), ids);
  g.sizes.forEach((s) => near(s, 0.5));
});

test('grid with more panes adds rows; last row has fewer columns', () => {
  const ids = Array.from({ length: 10 }, (_, i) => 'p' + i);
  const g = L.grid(3, 3, ids);
  assertCanonical(g);
  assert.deepStrictEqual(g.children.map((r) => (r.type === 'pane' ? 1 : r.children.length)), [3, 3, 3, 1]);
  assert.deepStrictEqual(L.paneIds(g), ids);
});

test('grid with fewer panes keeps cols; last row fills the width', () => {
  const rowCounts = (g) => (g.type === 'pane' ? [1] : g.dir === 'row' ? [g.children.length] : g.children.map((r) => (r.type === 'pane' ? 1 : r.children.length)));
  const cases = [
    [3, 3, ['a', 'b', 'c', 'd'], [3, 1]],
    [3, 4, ['a', 'b', 'c', 'd', 'e', 'f', 'g'], [4, 3]],
    [2, 3, ['a', 'b'], [2]],
  ];
  for (const [r, c, ids, expected] of cases) {
    const g = L.grid(r, c, ids);
    assertCanonical(g);
    assert.deepStrictEqual(rowCounts(g), expected);
    assert.deepStrictEqual(L.paneIds(g), ids);
    // no empty cells: rects tile the container exactly
    const { panes } = L.computeRects(g, 900, 600, 0);
    assert.strictEqual(Object.keys(panes).length, ids.length);
    const area = Object.values(panes).reduce((s, q) => s + q.width * q.height, 0);
    assert.strictEqual(area, 900 * 600);
  }
  // last row spans full width
  const g = L.grid(3, 3, ['a', 'b', 'c', 'd']);
  assert.strictEqual(L.computeRects(g, 900, 600, 0).panes.d.width, 900);
});

test('grid degenerate cases', () => {
  assert.strictEqual(L.grid(2, 2, []), null);
  assert.deepStrictEqual(L.grid(2, 2, ['a']), P('a'));
  const two = L.grid(2, 3, ['a', 'b']); // single row, side by side
  assert.strictEqual(two.dir, 'row');
  assert.deepStrictEqual(L.paneIds(two), ['a', 'b']);
  const stacked = L.grid(3, 1, ['a', 'b', 'c']);
  assert.strictEqual(stacked.dir, 'col');
  assert.throws(() => L.grid(0, 2, ['a']));
});

// ---------- computeRects ----------

function assertTiles(tree, W, H, gutter) {
  const { panes, dividers } = L.computeRects(tree, W, H, gutter);
  // paint every pixel column/row coverage using a coarse scan
  const cover = Array.from({ length: H }, () => new Uint8Array(W));
  for (const r of [...Object.values(panes), ...dividers.map((d) => d.rect)]) {
    assert.ok(Number.isInteger(r.x) && Number.isInteger(r.y), 'integer origin');
    assert.ok(Number.isInteger(r.width) && Number.isInteger(r.height), 'integer size');
    assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= W && r.y + r.height <= H, 'inside container');
    for (let y = r.y; y < r.y + r.height; y++) for (let x = r.x; x < r.x + r.width; x++) cover[y][x]++;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) assert.strictEqual(cover[y][x], 1, `pixel ${x},${y}`);
  return { panes, dividers };
}

test('computeRects fills the container exactly (no rounding gaps)', () => {
  const trees = [
    P('a'),
    L.grid(3, 4, Array.from({ length: 12 }, (_, i) => 'p' + i)),
    L.grid(2, 2, ['a', 'b', 'c', 'd', 'e']),
    L.splitPane(L.splitPane(P('a'), 'a', 'row', 'b'), 'b', 'row', 'c'),
  ];
  for (const t of trees) {
    for (const [W, H, g] of [[1000, 700, 0], [1001, 733, 4], [97, 53, 3], [1920, 1080, 6]]) {
      assertTiles(t, W, H, g);
    }
  }
});

test('computeRects fills exactly with uneven ratios', () => {
  let t = L.grid(2, 3, ['a', 'b', 'c', 'd', 'e', 'f']);
  t = L.resize(t, [0], 0, 0.0731);
  t = L.resize(t, [], 0, -0.0377);
  assertTiles(t, 1237, 811, 5);
});

test('computeRects layout and divider data', () => {
  let t = L.splitPane(P('a'), 'a', 'row', 'b');
  const { panes, dividers } = L.computeRects(t, 1000, 500, 10);
  assert.deepStrictEqual(panes.a, { x: 0, y: 0, width: 495, height: 500 });
  assert.deepStrictEqual(panes.b, { x: 505, y: 0, width: 495, height: 500 });
  assert.strictEqual(dividers.length, 1);
  assert.deepStrictEqual(dividers[0], {
    splitPath: [],
    index: 0,
    dir: 'row',
    length: 990,
    rect: { x: 495, y: 0, width: 10, height: 500 },
  });
});

test('computeRects nested divider carries its own path', () => {
  let t = L.splitPane(P('a'), 'a', 'row', 'b');
  t = L.splitPane(t, 'b', 'col', 'c');
  const { dividers } = L.computeRects(t, 800, 600, 4);
  const nested = dividers.find((d) => d.splitPath.length === 1);
  assert.deepStrictEqual(nested.splitPath, [1]);
  assert.strictEqual(nested.dir, 'col');
  assert.strictEqual(nested.length, 596);
  assert.strictEqual(nested.rect.width, 398);
});

test('computeRects null tree', () => {
  assert.deepStrictEqual(L.computeRects(null, 100, 100, 4), { panes: {}, dividers: [] });
});

test('min size is honoured end-to-end via divider.length', () => {
  let t = L.splitPane(P('a'), 'a', 'row', 'b');
  const d = L.computeRects(t, 1000, 600, 4).dividers[0];
  t = L.resize(t, d.splitPath, d.index, 5, { length: d.length });
  const { panes } = L.computeRects(t, 1000, 600, 4);
  assert.ok(panes.b.width >= 120);
  assert.ok(panes.b.width <= 121);
});

// ---------- neighbor ----------

test('neighbor in a 2x2 grid', () => {
  const t = L.grid(2, 2, ['a', 'b', 'c', 'd']);
  const r = L.computeRects(t, 800, 600, 4);
  assert.strictEqual(L.neighbor(t, r, 'a', 'right'), 'b');
  assert.strictEqual(L.neighbor(t, r, 'a', 'down'), 'c');
  assert.strictEqual(L.neighbor(t, r, 'd', 'left'), 'c');
  assert.strictEqual(L.neighbor(t, r, 'd', 'up'), 'b');
  assert.strictEqual(L.neighbor(t, r, 'a', 'left'), null);
  assert.strictEqual(L.neighbor(t, r, 'a', 'up'), null);
  assert.strictEqual(L.neighbor(t, r.panes, 'a', 'bottom'), 'c'); // alias + panes map
});

test('neighbor picks the adjacent pane, not a farther one in the same row', () => {
  const t = L.grid(1, 3, ['a', 'b', 'c']);
  const r = L.computeRects(t, 900, 300, 4);
  assert.strictEqual(L.neighbor(t, r, 'a', 'right'), 'b');
  assert.strictEqual(L.neighbor(t, r, 'c', 'left'), 'b');
});

test('neighbor prefers largest overlap among equally near candidates', () => {
  // row[a, col[b, c]] with b tall, c short
  let t = L.splitPane(P('a'), 'a', 'row', 'b');
  t = L.splitPane(t, 'b', 'col', 'c');
  t = L.resize(t, [1], 0, 0.3, { length: 596 }); // b = .8, c = .2
  const r = L.computeRects(t, 800, 600, 4);
  assert.strictEqual(L.neighbor(t, r, 'a', 'right'), 'b');
  assert.strictEqual(L.neighbor(t, r, 'c', 'left'), 'a');
  assert.strictEqual(L.neighbor(t, r, 'b', 'down'), 'c');
});

test('neighbor across uneven rows (3 on top, 1 below)', () => {
  const t = L.grid(2, 3, ['a', 'b', 'c', 'd']); // rows [3,1]
  const r = L.computeRects(t, 900, 600, 0);
  assert.strictEqual(L.neighbor(t, r, 'd', 'up'), 'a'); // d spans full width; equal overlaps -> tree order
  assert.strictEqual(L.neighbor(t, r, 'c', 'down'), 'd');
  const t2 = L.grid(1, 3, ['a', 'b', 'c']);
  const r2 = L.computeRects(t2, 900, 300, 0);
  assert.strictEqual(L.neighbor(t2, r2, 'b', 'down'), null);
});

// ---------- mapPaneIds ----------

test('mapPaneIds renames panes, keeps shape and ratios, does not mutate', () => {
  let t = L.grid(2, 2, ['a', 'b', 'c']);
  t = L.resize(t, [], 0, 0.1);
  const snap = JSON.stringify(t);
  const m = L.mapPaneIds(t, (id) => 'x-' + id);
  assert.deepStrictEqual(L.paneIds(m), ['x-a', 'x-b', 'x-c']);
  assert.deepStrictEqual(m.sizes, t.sizes);
  assert.strictEqual(JSON.stringify(t), snap);
  assert.strictEqual(L.mapPaneIds(null, (i) => i), null);
  assert.throws(() => L.mapPaneIds(t, () => 'same'));
});

// ---------- dropTarget / dropRect ----------

test('dropTarget zones: center, edges, corners, gutter', () => {
  const t = L.grid(1, 2, ['a', 'b']);
  const { panes } = L.computeRects(t, 1004, 400, 4); // a: 0..500, gutter 500..504, b: 504..1004
  assert.deepStrictEqual(L.dropTarget(panes, 250, 200), { paneId: 'a', zone: 'center' });
  assert.deepStrictEqual(L.dropTarget(panes, 10, 200), { paneId: 'a', zone: 'left' });
  assert.deepStrictEqual(L.dropTarget(panes, 490, 200), { paneId: 'a', zone: 'right' });
  assert.deepStrictEqual(L.dropTarget(panes, 250, 5), { paneId: 'a', zone: 'top' });
  assert.deepStrictEqual(L.dropTarget(panes, 250, 395), { paneId: 'a', zone: 'bottom' });
  assert.deepStrictEqual(L.dropTarget(panes, 800, 200), { paneId: 'b', zone: 'center' });
  assert.deepStrictEqual(L.dropTarget(panes, 502, 200), null); // gutter
  assert.deepStrictEqual(L.dropTarget(panes, -1, 10), null);
  assert.deepStrictEqual(L.dropTarget(panes, 2000, 10), null);
  // corner: nearer edge wins (5px from left vs 50px from top of a 400px-high pane)
  assert.strictEqual(L.dropTarget(panes, 5, 50).zone, 'left');
  assert.strictEqual(L.dropTarget(panes, 100, 5).zone, 'top');
  // 25% boundary
  assert.strictEqual(L.dropTarget(panes, 124, 200).zone, 'left');
  assert.strictEqual(L.dropTarget(panes, 126, 200).zone, 'center');
});

test('dropRect halves the target on the dropped edge', () => {
  const r = { x: 10, y: 20, width: 101, height: 60 };
  assert.deepStrictEqual(L.dropRect(r, 'center'), r);
  assert.deepStrictEqual(L.dropRect(r, 'left'), { x: 10, y: 20, width: 50, height: 60 });
  assert.deepStrictEqual(L.dropRect(r, 'right'), { x: 61, y: 20, width: 50, height: 60 });
  assert.deepStrictEqual(L.dropRect(r, 'top'), { x: 10, y: 20, width: 101, height: 30 });
  assert.deepStrictEqual(L.dropRect(r, 'bottom'), { x: 10, y: 50, width: 101, height: 30 });
});

// ---------- serialize / deserialize ----------

test('serialize round-trip', () => {
  let t = L.grid(3, 3, Array.from({ length: 7 }, (_, i) => 'p' + i));
  t = L.resize(t, [0], 1, 0.0421);
  const back = L.deserialize(L.serialize(t));
  assert.deepStrictEqual(back, t);
  assert.deepStrictEqual(L.deserialize(JSON.parse(L.serialize(t))), t);
  assert.strictEqual(L.deserialize(L.serialize(null)), null);
  assert.deepStrictEqual(L.deserialize(L.serialize(P('x'))), P('x'));
});

test('deserialize rejects invalid trees', () => {
  const bad = [
    '{"type":"nope"}',
    '{"type":"pane"}',
    '{"type":"split","dir":"row","children":[{"type":"pane","id":"a"}],"sizes":[0.5]}',
    '{"type":"split","dir":"row","children":[{"type":"pane","id":"a"},{"type":"pane","id":"b"}],"sizes":[1]}',
    '{"type":"split","dir":"row","children":[{"type":"pane","id":"a"},{"type":"pane","id":"a"}],"sizes":[0.5,0.5]}',
    '{"type":"split","dir":"diag","children":[{"type":"pane","id":"a"},{"type":"pane","id":"b"}],"sizes":[0.5,0.5]}',
    '{"type":"split","dir":"row","children":[{"type":"pane","id":"a"},{"type":"pane","id":"b"}],"sizes":[-1,2]}',
  ];
  for (const b of bad) assert.throws(() => L.deserialize(b), b);
});

// ---------- randomized invariants ----------

test('random operation sequences keep the tree canonical and tiling', () => {
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
  let t = P('p0');
  let next = 1;
  for (let i = 0; i < 400; i++) {
    const ids = L.paneIds(t);
    const pick = () => ids[Math.floor(rnd() * ids.length)];
    const op = Math.floor(rnd() * 6);
    if (op === 0 || ids.length < 2) {
      t = L.splitPane(t, pick(), rnd() < 0.5 ? 'row' : 'col', 'p' + next++, rnd() < 0.5 ? 'after' : 'before');
    } else if (op === 1) {
      t = L.removePane(t, pick());
    } else if (op === 2) {
      t = L.swapPanes(t, pick(), pick());
    } else if (op === 3) {
      t = L.movePaneToEdge(t, pick(), pick(), ['left', 'right', 'top', 'bottom'][Math.floor(rnd() * 4)]);
    } else if (op === 4) {
      const d = L.computeRects(t, 1200, 800, 4).dividers;
      if (d.length) {
        const dv = d[Math.floor(rnd() * d.length)];
        t = L.resize(t, dv.splitPath, dv.index, rnd() - 0.5, { length: dv.length });
      }
    } else {
      t = L.equalize(t);
    }
    assertCanonical(t);
    assert.strictEqual(new Set(L.paneIds(t)).size, L.paneIds(t).length);
    if (i % 20 === 0) assertTiles(t, 1200, 800, 4);
  }
});

test('largestPane: biggest area, first on ties, null when empty', () => {
  const t = L.split('row', [P('a'), L.split('col', [P('b'), P('c')], [0.5, 0.5])], [0.4, 0.6]);
  const rects = L.computeRects(t, 1000, 600, 0).panes;
  assert.strictEqual(L.largestPane(t, rects), 'a'); // 400x600 > 600x300
  const eq = L.grid(2, 2, ['a', 'b', 'c', 'd']);
  assert.strictEqual(L.largestPane(eq, L.computeRects(eq, 800, 600, 0).panes), 'a');
  assert.strictEqual(L.largestPane(null, {}), null);
  assert.strictEqual(L.largestPane(P('x'), {}), 'x'); // no rects yet
});

test('longEdgeDir: split along the long edge', () => {
  assert.strictEqual(L.longEdgeDir({ width: 800, height: 400 }), 'row');
  assert.strictEqual(L.longEdgeDir({ width: 400, height: 800 }), 'col');
  assert.strictEqual(L.longEdgeDir({ width: 500, height: 500 }), 'row');
  assert.strictEqual(L.longEdgeDir(undefined), 'row');
});

test('opening panes into the largest one does not spiral', () => {
  // Simulate auto-tile OFF: 6 openings, each splitting the largest pane.
  const W = 1600;
  const H = 900;
  let t = P('p0');
  for (let i = 1; i <= 6; i++) {
    const rects = L.computeRects(t, W, H, 0).panes;
    const target = L.largestPane(t, rects);
    t = L.splitPane(t, target, L.longEdgeDir(rects[target]), `p${i}`, 'after');
    assertCanonical(t);
  }
  const areas = Object.values(L.computeRects(t, W, H, 0).panes).map((r) => r.width * r.height);
  // Splitting the focused (newest) pane would give 1/2, 1/4, ... 1/64 of the
  // area: a 32x spread. Largest-first keeps it within 2x.
  assert.ok(Math.max(...areas) / Math.min(...areas) <= 2 + 1e-9, String(areas));
});
