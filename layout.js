/**
 * layout.js — pure layout model (n-ary split tree) for the pane area.
 *
 * No DOM / Electron dependency. Works in the renderer (window.Layout) and in
 * Node (module.exports).
 *
 * Tree nodes:
 *   { type: 'split', dir: 'row' | 'col', children: Node[], sizes: number[] }
 *   { type: 'pane', id: string }
 *
 * 'row' = children side by side (vertical dividers), 'col' = stacked.
 * `sizes` are ratios summing to 1.
 *
 * All functions are NON-MUTATING: they return a new tree (inputs are never
 * modified). An empty layout is `null` (e.g. removePane of the last pane).
 *
 * A "path" is an array of child indices from the root to a node. A splitPath
 * is the path of a split node ([] = root).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Layout = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const EPS = 1e-9;
  const DEFAULT_MIN_SIZE = 120; // px

  // ---------- constructors / helpers ----------

  function pane(id) {
    return { type: 'pane', id: String(id) };
  }

  function split(dir, children, sizes) {
    const n = children.length;
    return {
      type: 'split',
      dir,
      children,
      sizes: sizes ? normalize(sizes) : new Array(n).fill(1 / n),
    };
  }

  function normalize(sizes) {
    const sum = sizes.reduce((a, b) => a + b, 0);
    if (!(sum > 0)) return new Array(sizes.length).fill(1 / sizes.length);
    return sizes.map((s) => s / sum);
  }

  function clone(node) {
    if (node === null) return null;
    if (node.type === 'pane') return { type: 'pane', id: node.id };
    return {
      type: 'split',
      dir: node.dir,
      children: node.children.map(clone),
      sizes: node.sizes.slice(),
    };
  }

  function getNode(tree, path) {
    let node = tree;
    for (const i of path) {
      if (!node || node.type !== 'split' || !node.children[i]) return null;
      node = node.children[i];
    }
    return node;
  }

  /** Path to the pane with this id, or null. */
  function findPane(tree, paneId) {
    if (!tree) return null;
    if (tree.type === 'pane') return tree.id === paneId ? [] : null;
    for (let i = 0; i < tree.children.length; i++) {
      const sub = findPane(tree.children[i], paneId);
      if (sub) return [i].concat(sub);
    }
    return null;
  }

  /** Pane ids in tree order (left→right / top→bottom). */
  function paneIds(tree) {
    if (!tree) return [];
    if (tree.type === 'pane') return [tree.id];
    return tree.children.reduce((acc, c) => acc.concat(paneIds(c)), []);
  }

  /**
   * Canonical form: single-child splits collapse into the child, and a split
   * child with the same dir as its parent is flattened into the parent
   * (sizes multiplied). Sizes are re-normalized.
   */
  function simplify(node) {
    if (node === null || node.type === 'pane') return node;
    const children = [];
    const sizes = [];
    node.children.forEach((child, i) => {
      const c = simplify(child);
      if (c.type === 'split' && c.dir === node.dir) {
        c.children.forEach((gc, j) => {
          children.push(gc);
          sizes.push(node.sizes[i] * c.sizes[j]);
        });
      } else {
        children.push(c);
        sizes.push(node.sizes[i]);
      }
    });
    if (children.length === 1) return children[0];
    return { type: 'split', dir: node.dir, children, sizes: normalize(sizes) };
  }

  /** Replace the node at `path` with `replacement` (new tree). */
  function replaceAt(tree, path, replacement) {
    if (path.length === 0) return replacement;
    const [i, ...rest] = path;
    const children = tree.children.slice();
    children[i] = replaceAt(tree.children[i], rest, replacement);
    return { type: 'split', dir: tree.dir, children, sizes: tree.sizes.slice() };
  }

  // ---------- operations ----------

  /**
   * Split `paneId` in direction `dir`; the new pane goes after (right/below)
   * or before (left/above) it. If the parent already splits in `dir` the new
   * pane becomes a sibling, otherwise the pane is wrapped in a new split.
   * The split pane's ratio is shared 50/50 with the new pane.
   */
  function splitPane(tree, paneId, dir, newPaneId, position = 'after') {
    if (dir !== 'row' && dir !== 'col') throw new Error('dir must be row|col');
    if (position !== 'after' && position !== 'before') throw new Error('position must be after|before');
    if (findPane(tree, String(newPaneId))) throw new Error('pane id already exists: ' + newPaneId);
    const path = findPane(tree, paneId);
    if (!path) throw new Error('pane not found: ' + paneId);

    const target = getNode(tree, path);
    const fresh = pane(newPaneId);
    const parentPath = path.slice(0, -1);
    const parent = path.length ? getNode(tree, parentPath) : null;

    if (parent && parent.dir === dir) {
      const i = path[path.length - 1];
      const children = parent.children.slice();
      const sizes = parent.sizes.slice();
      const half = sizes[i] / 2;
      if (position === 'after') {
        children.splice(i + 1, 0, fresh);
        sizes.splice(i, 1, half, half);
      } else {
        children.splice(i, 0, fresh);
        sizes.splice(i, 1, half, half);
      }
      return replaceAt(tree, parentPath, { type: 'split', dir, children, sizes });
    }

    const wrapped = {
      type: 'split',
      dir,
      children: position === 'after' ? [clone(target), fresh] : [fresh, clone(target)],
      sizes: [0.5, 0.5],
    };
    return replaceAt(tree, path, wrapped);
  }

  /** Remove a pane. Returns null if it was the last one. */
  function removePane(tree, paneId) {
    const path = findPane(tree, paneId);
    if (!path) throw new Error('pane not found: ' + paneId);
    if (path.length === 0) return null;
    const parentPath = path.slice(0, -1);
    const parent = getNode(tree, parentPath);
    const i = path[path.length - 1];
    const children = parent.children.filter((_, k) => k !== i);
    const sizes = parent.sizes.filter((_, k) => k !== i);
    const next = replaceAt(tree, parentPath, {
      type: 'split',
      dir: parent.dir,
      children,
      sizes: normalize(sizes),
    });
    return simplify(next);
  }

  /**
   * Move the divider between child `index` and `index+1` of the split at
   * `splitPath` by `delta` (a fraction of that split's usable length; positive
   * grows child `index`). Clamped so neither neighbour drops below the minimum.
   *
   * opts.length  — usable pixel length of the split (computeRects reports it
   *                on each divider as `length`). Required to enforce minSize.
   * opts.minSize — minimum pane size in px (default 120).
   * Without opts.length a 5% minimum ratio is used.
   */
  function resize(tree, splitPath, index, delta, opts = {}) {
    const node = getNode(tree, splitPath);
    if (!node || node.type !== 'split') throw new Error('splitPath does not point to a split');
    if (!(index >= 0 && index < node.children.length - 1)) throw new Error('divider index out of range');

    const minSize = opts.minSize == null ? DEFAULT_MIN_SIZE : opts.minSize;
    let minRatio = opts.length > 0 ? minSize / opts.length : 0.05;
    // Cannot satisfy the minimum for every child: fall back to an even share.
    minRatio = Math.min(minRatio, 1 / node.children.length);

    const a = node.sizes[index];
    const b = node.sizes[index + 1];
    let lo = Math.min(0, minRatio - a); // most negative allowed (>= -(a-min))
    let hi = Math.max(0, b - minRatio); // most positive allowed
    const d = Math.max(lo, Math.min(hi, delta));

    const sizes = node.sizes.slice();
    sizes[index] = a + d;
    sizes[index + 1] = b - d;
    return replaceAt(tree, splitPath, {
      type: 'split',
      dir: node.dir,
      children: node.children.map(clone),
      sizes,
    });
  }

  /** Equalize one split's ratios, or every split when splitPath is omitted. */
  function equalize(tree, splitPath) {
    if (!tree) return tree;
    if (splitPath === undefined) {
      const eq = (n) =>
        n.type === 'pane'
          ? { type: 'pane', id: n.id }
          : {
              type: 'split',
              dir: n.dir,
              children: n.children.map(eq),
              sizes: new Array(n.children.length).fill(1 / n.children.length),
            };
      return eq(tree);
    }
    const node = getNode(tree, splitPath);
    if (!node || node.type !== 'split') throw new Error('splitPath does not point to a split');
    return replaceAt(tree, splitPath, {
      type: 'split',
      dir: node.dir,
      children: node.children.map(clone),
      sizes: new Array(node.children.length).fill(1 / node.children.length),
    });
  }

  /** Swap two panes' positions (slots keep their sizes). */
  function swapPanes(tree, a, b) {
    const pa = findPane(tree, a);
    const pb = findPane(tree, b);
    if (!pa) throw new Error('pane not found: ' + a);
    if (!pb) throw new Error('pane not found: ' + b);
    if (a === b) return clone(tree);
    const swap = (n) =>
      n.type === 'pane'
        ? { type: 'pane', id: n.id === a ? b : n.id === b ? a : n.id }
        : { type: 'split', dir: n.dir, children: n.children.map(swap), sizes: n.sizes.slice() };
    return swap(tree);
  }

  /**
   * Remove `paneId` and re-insert it as a split on the given edge of
   * `targetPaneId`. edge: left | right | top | bottom.
   */
  function movePaneToEdge(tree, paneId, targetPaneId, edge) {
    const map = {
      left: ['row', 'before'],
      right: ['row', 'after'],
      top: ['col', 'before'],
      bottom: ['col', 'after'],
    };
    if (!map[edge]) throw new Error('edge must be left|right|top|bottom');
    if (!findPane(tree, paneId)) throw new Error('pane not found: ' + paneId);
    if (!findPane(tree, targetPaneId)) throw new Error('pane not found: ' + targetPaneId);
    if (paneId === targetPaneId) return clone(tree);
    const without = removePane(tree, paneId);
    return splitPane(without, targetPaneId, map[edge][0], paneId, map[edge][1]);
  }

  /**
   * Ready-made R×C layout: a 'col' split of 'row' splits.
   *
   * Panes are placed row-major with `cols` per row; the row count is
   * ceil(n / cols). So with more panes than R*cols extra rows are added, and
   * with fewer panes the column count is kept — the last row simply holds
   * the remainder and fills the full width (no empty cells). `rows` is the
   * nominal row count of the preset; the actual row count follows the pane
   * count. All sizes equal. Returns null for no panes.
   */
  function grid(rows, cols, paneIds) {
    const ids = paneIds.map(String);
    const n = ids.length;
    if (n === 0) return null;
    if (!(rows >= 1) || !(cols >= 1)) throw new Error('rows and cols must be >= 1');

    const counts = [];
    for (let left = n; left > 0; left -= cols) counts.push(Math.min(cols, left));

    let k = 0;
    const rowNodes = counts.map((c) => {
      const cells = ids.slice(k, k + c).map(pane);
      k += c;
      return cells.length === 1 ? cells[0] : split('row', cells);
    });
    return rowNodes.length === 1 ? rowNodes[0] : split('col', rowNodes);
  }

  // ---------- geometry ----------

  /**
   * Compute pixel rectangles. Rounding is distributed so that children (plus
   * gutters) fill the container exactly, with no gaps.
   *
   * Returns {
   *   panes:    { [id]: {x, y, width, height} },
   *   dividers: [{ splitPath, index, dir, rect, length }]
   * }
   * `dir` is the split's dir ('row' divider is a vertical bar). `length` is
   * the split's usable length (extent along dir minus gutters) — pass it to
   * resize() as opts.length.
   */
  function computeRects(tree, width, height, gutter = 0) {
    const out = { panes: {}, dividers: [] };
    if (!tree) return out;

    (function walk(node, rect, path) {
      if (node.type === 'pane') {
        out.panes[node.id] = rect;
        return;
      }
      const horizontal = node.dir === 'row';
      const total = horizontal ? rect.width : rect.height;
      const n = node.children.length;
      const available = Math.max(0, total - gutter * (n - 1));

      // Cumulative rounding → integer sizes that sum to `available` exactly.
      let cum = 0;
      let prev = 0;
      let offset = horizontal ? rect.x : rect.y;
      for (let i = 0; i < n; i++) {
        cum += node.sizes[i];
        const bound = i === n - 1 ? available : Math.round(cum * available);
        const len = bound - prev;
        prev = bound;

        const childRect = horizontal
          ? { x: offset, y: rect.y, width: len, height: rect.height }
          : { x: rect.x, y: offset, width: rect.width, height: len };
        walk(node.children[i], childRect, path.concat(i));
        offset += len;

        if (i < n - 1) {
          out.dividers.push({
            splitPath: path.slice(),
            index: i,
            dir: node.dir,
            length: available,
            rect: horizontal
              ? { x: offset, y: rect.y, width: gutter, height: rect.height }
              : { x: rect.x, y: offset, width: rect.width, height: gutter },
          });
          offset += gutter;
        }
      }
    })(tree, { x: 0, y: 0, width, height }, []);

    return out;
  }

  /**
   * Nearest pane in `direction` (left|right|up|down; top/bottom accepted) for
   * keyboard navigation. Among panes that lie fully beyond the current pane's
   * edge and overlap it on the other axis, picks the closest; ties (within
   * 1px) go to the largest overlap, then tree order. null if none.
   */
  function neighbor(tree, rects, paneId, direction) {
    const dirMap = { left: 'left', right: 'right', up: 'up', down: 'down', top: 'up', bottom: 'down' };
    const d = dirMap[direction];
    if (!d) throw new Error('direction must be left|right|up|down');
    const all = rects.panes || rects; // computeRects() result or its `panes` map
    const cur = all[paneId];
    if (!cur) return null;

    const overlap = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0);
    const cands = [];
    for (const id of paneIds(tree)) {
      if (id === paneId) continue;
      const r = all[id];
      if (!r) continue;
      let gap;
      let ov;
      if (d === 'right') {
        gap = r.x - (cur.x + cur.width);
        ov = overlap(cur.y, cur.y + cur.height, r.y, r.y + r.height);
      } else if (d === 'left') {
        gap = cur.x - (r.x + r.width);
        ov = overlap(cur.y, cur.y + cur.height, r.y, r.y + r.height);
      } else if (d === 'down') {
        gap = r.y - (cur.y + cur.height);
        ov = overlap(cur.x, cur.x + cur.width, r.x, r.x + r.width);
      } else {
        gap = cur.y - (r.y + r.height);
        ov = overlap(cur.x, cur.x + cur.width, r.x, r.x + r.width);
      }
      if (gap < -EPS || ov <= 0) continue;
      cands.push({ id, gap, ov });
    }
    if (!cands.length) return null;
    const minGap = Math.min(...cands.map((c) => c.gap));
    const near = cands.filter((c) => c.gap <= minGap + 1);
    let best = near[0];
    for (const c of near) if (c.ov > best.ov) best = c;
    return best.id;
  }

  /** Copy of the tree with every pane id replaced by fn(id) (must stay unique). */
  function mapPaneIds(tree, fn) {
    if (tree === null) return null;
    const seen = new Set();
    const walk = (n) => {
      if (n.type === 'pane') {
        const id = String(fn(n.id));
        if (seen.has(id)) throw new Error('duplicate pane id after mapping: ' + id);
        seen.add(id);
        return { type: 'pane', id };
      }
      return { type: 'split', dir: n.dir, children: n.children.map(walk), sizes: n.sizes.slice() };
    };
    return walk(tree);
  }

  // ---------- drag & drop helpers ----------

  /**
   * Which pane / zone is under (x, y)? `rects` is computeRects().panes (or
   * the panes map). Zone is 'left' | 'right' | 'top' | 'bottom' when the point
   * is within the outer `edgeRatio` (default 25%) of that side, else 'center'.
   * In a corner the nearer edge wins. Returns null over a gutter / outside.
   */
  function dropTarget(rects, x, y, edgeRatio = 0.25) {
    const all = rects.panes || rects;
    for (const id of Object.keys(all)) {
      const r = all[id];
      if (x < r.x || y < r.y || x >= r.x + r.width || y >= r.y + r.height) continue;
      const fx = (x - r.x) / r.width;
      const fy = (y - r.y) / r.height;
      const dist = [['left', fx], ['right', 1 - fx], ['top', fy], ['bottom', 1 - fy]];
      let best = dist[0];
      for (const d of dist) if (d[1] < best[1]) best = d;
      return { paneId: id, zone: best[1] < edgeRatio ? best[0] : 'center' };
    }
    return null;
  }

  /** Rectangle that a drop in `zone` would occupy (for the highlight). */
  function dropRect(rect, zone) {
    const hw = Math.floor(rect.width / 2);
    const hh = Math.floor(rect.height / 2);
    switch (zone) {
      case 'left': return { x: rect.x, y: rect.y, width: hw, height: rect.height };
      case 'right': return { x: rect.x + rect.width - hw, y: rect.y, width: hw, height: rect.height };
      case 'top': return { x: rect.x, y: rect.y, width: rect.width, height: hh };
      case 'bottom': return { x: rect.x, y: rect.y + rect.height - hh, width: rect.width, height: hh };
      default: return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }
  }

  // ---------- where to open a new pane (auto-tile off) ----------

  /**
   * The pane with the largest area in `rects` (computeRects().panes), first
   * in tree order on ties; panes without a rect count as 0. null if empty.
   */
  function largestPane(tree, rects) {
    let best = null;
    let bestArea = -1;
    paneIds(tree).forEach((id) => {
      const r = rects && rects[id];
      const area = r ? r.width * r.height : 0;
      if (area > bestArea) {
        best = id;
        bestArea = area;
      }
    });
    return best;
  }

  /** Split direction along the long edge of a rect: 'row' = side by side. */
  function longEdgeDir(rect) {
    return rect && rect.height > rect.width ? 'col' : 'row';
  }

  // ---------- persistence ----------

  /** Structural validation; throws on invalid trees. Returns the tree. */
  function validate(node, seen = new Set()) {
    if (node === null) return node;
    if (!node || typeof node !== 'object') throw new Error('invalid node');
    if (node.type === 'pane') {
      if (typeof node.id !== 'string' || !node.id) throw new Error('pane needs a string id');
      if (seen.has(node.id)) throw new Error('duplicate pane id: ' + node.id);
      seen.add(node.id);
      return node;
    }
    if (node.type !== 'split') throw new Error('unknown node type');
    if (node.dir !== 'row' && node.dir !== 'col') throw new Error('invalid split dir');
    if (!Array.isArray(node.children) || node.children.length < 1) throw new Error('split needs children');
    if (!Array.isArray(node.sizes) || node.sizes.length !== node.children.length) {
      throw new Error('sizes/children length mismatch');
    }
    if (node.sizes.some((s) => typeof s !== 'number' || !(s > 0))) throw new Error('sizes must be positive numbers');
    const sum = node.sizes.reduce((a, b) => a + b, 0);
    if (Math.abs(sum - 1) > 1e-6) throw new Error('sizes must sum to 1');
    node.children.forEach((c) => validate(c, seen));
    return node;
  }

  function serialize(tree) {
    return JSON.stringify(tree);
  }

  /** Accepts a JSON string or an already parsed object. Validates. */
  function deserialize(data) {
    const parsed = typeof data === 'string' ? JSON.parse(data) : data;
    return clone(validate(parsed));
  }

  return {
    pane,
    split,
    getNode,
    findPane,
    paneIds,
    simplify,
    splitPane,
    removePane,
    resize,
    equalize,
    swapPanes,
    movePaneToEdge,
    grid,
    computeRects,
    neighbor,
    mapPaneIds,
    dropTarget,
    dropRect,
    largestPane,
    longEdgeDir,
    validate,
    serialize,
    deserialize,
    DEFAULT_MIN_SIZE,
  };
});
