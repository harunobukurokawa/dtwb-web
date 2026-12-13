// 編集操作: すべて「範囲置換」の組 { start, end, text } を返す純関数。
// 未編集部分(コメント・空白・数値表記)には一切触れない。
import { parse } from './parser.js';
import { countItems, countSubtree } from './query.js';

const PROP_NAME_RE = /^[A-Za-z0-9,._+*#?@-]+$/;
const NODE_NAME_RE = /^[A-Za-z0-9,._+-]+$/;
const UNIT_RE = /^[A-Za-z0-9,._-]+$/;
const LABEL_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const lineStart = (src, pos) => src.lastIndexOf('\n', pos - 1) + 1;
const lineEndAfterNewline = (src, pos) => {
  const e = src.indexOf('\n', pos);
  return e < 0 ? src.length : e + 1;
};
const indentOf = (src, pos) => /^[ \t]*/.exec(src.slice(lineStart(src, pos)))[0];
export const detectEol = (src) => {
  const i = src.indexOf('\n');
  return i > 0 && src[i - 1] === '\r' ? '\r\n' : '\n';
};

/** 編集群を適用する(開始位置の降順)。範囲が重なる場合は例外。 */
export function applyEdits(src, edits) {
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].end > sorted[i - 1].start) throw new Error('編集範囲が重なっています');
  }
  let out = src;
  for (const e of sorted) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

/**
 * 編集を適用して再パースし、検証する。失敗したら元のソースを返さず ok:false。
 * 検証: 致命エラーが出ない / 警告が増えない / 項目数が expectedDelta だけ変化する。
 */
export function tryApply(src, cst, op) {
  const next = applyEdits(src, op.edits);
  const re = parse(next);
  if (!re.ok) return { ok: false, message: '編集後に構文エラーになるため拒否しました: ' + re.error.message + `(行${re.error.line})` };
  if (re.warnings.length > cst.warnings.length) return { ok: false, message: '非対応構文を含むため拒否しました: ' + re.warnings[re.warnings.length - 1].message };
  if (countItems(re) - countItems(cst) !== op.delta) return { ok: false, message: '入力が複数の項目に分かれてしまうため拒否しました(; や { } を含めないでください)' };
  return { ok: true, src: next, cst: re };
}

function insertionPoint(src, node, content, eol) {
  const close = node.closeBrace;
  const ls = lineStart(src, close);
  const before = src.slice(ls, close);
  if (/^[ \t]*$/.test(before)) {
    let indent;
    if (node.items.length) indent = indentOf(src, node.items[node.items.length - 1].range.start);
    else indent = before + (before.includes(' ') ? '    ' : '\t');
    return { start: ls, end: ls, text: content(indent, eol) };
  }
  // '}' が行頭でない(1 行に書かれたノード)
  const pre = /\s$/.test(src[close - 1]) ? '' : ' ';
  return { start: close, end: close, text: pre + content('', ' ').replace(/ $/, '') + ' ' };
}

export function validatePropName(name) {
  if (!PROP_NAME_RE.test(name)) throw new Error('プロパティ名に使えない文字が含まれています');
}

export function addProperty(src, node, name, raw) {
  name = name.trim();
  raw = (raw || '').trim();
  validatePropName(name);
  const eol = detectEol(src);
  const body = raw ? `${name} = ${raw};` : `${name};`;
  return { edits: [insertionPoint(src, node, (indent, e) => indent + body + e, eol)], delta: 1 };
}

export function addNode(src, parent, { name, unit, label }) {
  name = (name || '').trim();
  unit = (unit || '').trim();
  label = (label || '').trim();
  if (!NODE_NAME_RE.test(name)) throw new Error('ノード名に使えない文字が含まれています');
  if (unit && !UNIT_RE.test(unit)) throw new Error('ユニットアドレスに使えない文字が含まれています');
  if (label && !LABEL_RE.test(label)) throw new Error('ラベルに使えない文字が含まれています');
  const eol = detectEol(src);
  const head = (label ? label + ': ' : '') + name + (unit ? '@' + unit : '');
  const content = (indent, e) => (e === ' ' ? head + ' { };' : indent + head + ' {' + e + indent + '};' + e);
  return { edits: [insertionPoint(src, parent, content, eol)], delta: 1 };
}

export function setValue(src, prop, raw) {
  if (prop.opaque) throw new Error('非対応構文を含むプロパティは編集できません');
  raw = raw.trim();
  if (!raw) {
    if (!prop.valueRange) return { edits: [], delta: 0 };
    return { edits: [{ start: prop.nameRange.end, end: prop.valueRange.end, text: '' }], delta: 0 };
  }
  if (!prop.valueRange) return { edits: [{ start: prop.nameRange.end, end: prop.nameRange.end, text: ' = ' + raw }], delta: 0 };
  return { edits: [{ start: prop.valueRange.start, end: prop.valueRange.end, text: raw }], delta: 0 };
}

export function statusOf(node) {
  const p = node.items.find((i) => i.kind === 'prop' && i.name === 'status');
  return p && !p.opaque && p.values.length === 1 && p.values[0].type === 'string' ? p.values[0].decoded : null;
}

export function toggleStatus(src, node) {
  const p = node.items.find((i) => i.kind === 'prop' && i.name === 'status');
  if (!p) return addProperty(src, node, 'status', '"disabled"');
  if (p.opaque) throw new Error('status が非対応構文のため切り替えできません');
  const single = p.values.length === 1 && p.values[0].type === 'string';
  const target = single && p.values[0].decoded === 'disabled' ? 'okay' : single && p.values[0].decoded === 'okay' ? 'disabled' : 'okay';
  if (single) {
    const r = p.values[0].range; // 引用符の内側だけを置換
    return { edits: [{ start: r.start + 1, end: r.end - 1, text: target }], delta: 0 };
  }
  return setValue(src, p, `"${target}"`);
}

export function remove(src, item) {
  if (item.kind === 'node' && item.name === '/' && !item.parent) throw new Error('ルートノードは削除できません');
  const r = item.range;
  const ls = lineStart(src, r.start);
  const le = lineEndAfterNewline(src, r.end);
  const alone = /^[ \t]*$/.test(src.slice(ls, r.start)) && /^[ \t]*(\r?\n|$)/.test(src.slice(r.end, le));
  const edit = alone ? { start: ls, end: le, text: '' } : { start: r.start, end: r.end, text: '' };
  return { edits: [edit], delta: -countSubtree(item) };
}
