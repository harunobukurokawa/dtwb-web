// CST の走査・パス算出・検索。DOM に依存しない。

export const childNodes = (node) => node.items.filter((i) => i.kind === 'node');
export const props = (node) => node.items.filter((i) => i.kind === 'prop');

/** 表示名: label: name@unit */
export function displayName(node) {
  return (node.labels.length ? node.labels.map((l) => l + ': ').join('') : '') + node.name + (node.unit !== null ? '@' + node.unit : '');
}

const segment = (node) => node.name + (node.unit !== null ? '@' + node.unit : '');

/**
 * 各ノードのパスを計算する。同一親に同じ名前が複数ある場合は 2 つ目以降に #n を付ける。
 * @returns {{pathOf: Map<object,string>, byPath: Map<string,object>}}
 */
export function computePaths(cst) {
  const pathOf = new Map();
  const byPath = new Map();
  const assign = (nodes, parentPath) => {
    const seen = new Map();
    for (const n of nodes) {
      const seg = segment(n);
      const c = (seen.get(seg) || 0) + 1;
      seen.set(seg, c);
      const s = c > 1 ? seg + '#' + c : seg;
      const path = parentPath === null ? s : parentPath === '/' ? '/' + s : parentPath + '/' + s;
      pathOf.set(n, path);
      byPath.set(path, n);
      assign(childNodes(n), path);
    }
  };
  assign(cst.roots, null);
  return { pathOf, byPath };
}

export function countItems(cst) {
  let n = 0;
  const walk = (items) => {
    for (const i of items) {
      n++;
      if (i.kind === 'node') walk(i.items);
    }
  };
  walk(cst.items.filter((i) => i.kind === 'node'));
  return n;
}

export function countSubtree(item) {
  let n = 1;
  if (item.kind === 'node') for (const c of item.items) n += countSubtree(c);
  return n;
}

/** ノード名・プロパティ名・値(原文)の部分一致検索。大文字小文字は無視。 */
export function search(cst, src, query, limit = 200) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const { pathOf } = computePaths(cst);
  const out = [];
  const visit = (node) => {
    if (out.length >= limit) return;
    let hit = null;
    if (displayName(node).toLowerCase().includes(q)) hit = 'ノード名';
    else {
      for (const p of props(node)) {
        if (p.name.toLowerCase().includes(q)) { hit = 'プロパティ名: ' + p.name; break; }
        if (p.valueRange && src.slice(p.valueRange.start, p.valueRange.end).toLowerCase().includes(q)) { hit = '値: ' + p.name; break; }
      }
    }
    if (hit) out.push({ node, path: pathOf.get(node), hit });
    for (const c of childNodes(node)) visit(c);
  };
  for (const r of cst.roots) visit(r);
  return out;
}
