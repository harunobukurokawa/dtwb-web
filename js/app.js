// UI。ロジックは parser / edit / query に置き、ここは DOM 操作のみ。
import { parse } from './parser.js';
import { decodeBytes, encodeText } from './io.js';
import { addNode, addProperty, remove, setValue, statusOf, toggleStatus, tryApply } from './edit.js';
import { childNodes, computePaths, displayName, props, search } from './query.js';

const $ = (id) => document.getElementById(id);
const state = { src: '', cst: null, filename: 'sample.dts', selected: null, expanded: new Set(), paths: null, query: '' };

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, '');
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const k of kids) if (k != null) e.append(k);
  return e;
}

function showMsg(text, isError = false) {
  const m = $('msg');
  m.textContent = text || '';
  m.hidden = !text;
  m.className = 'msg' + (isError ? ' error' : '');
}

function setTab(name) {
  const tree = name === 'tree';
  $('paneTree').hidden = !tree;
  $('paneDetail').hidden = tree;
  $('tabTree').setAttribute('aria-selected', String(tree));
  $('tabDetail').setAttribute('aria-selected', String(!tree));
}

function load(src, filename) {
  const cst = parse(src);
  state.src = src;
  state.cst = cst;
  state.filename = filename;
  state.query = '';
  $('search').value = '';
  state.selected = null;
  state.expanded = new Set();
  state.paths = cst.ok ? computePaths(cst) : null;
  if (cst.ok) {
    for (const [path, node] of state.paths.byPath) if (path.split('/').length <= 3 && node.items.length) state.expanded.add(path);
    if (cst.roots[0]) state.selected = state.paths.pathOf.get(cst.roots[0]);
  }
  showMsg(cst.ok ? '' : `構文エラー(行${cst.error.line}, 列${cst.error.col}): ${cst.error.message}\n編集は無効です。ダウンロードは原文のままです。`, !cst.ok);
  setTab('tree');
  render();
}

function selectedNode() {
  return state.paths && state.selected ? state.paths.byPath.get(state.selected) || null : null;
}

/** 編集を適用して再描画。拒否されたらメッセージを出して元のまま。 */
function commit(op, quiet = false) {
  const r = tryApply(state.src, state.cst, op);
  if (!r.ok) { if (!quiet) showMsg(r.message, true); return r.message; }
  const keep = state.selected;
  const expanded = state.expanded;
  state.src = r.src;
  state.cst = r.cst;
  state.paths = computePaths(r.cst);
  state.expanded = expanded;
  let sel = keep;
  while (sel && !state.paths.byPath.has(sel)) sel = sel.includes('/') ? sel.slice(0, sel.lastIndexOf('/')) || '/' : null;
  state.selected = sel;
  showMsg('');
  render();
  return null;
}

/** ダイアログ用: 編集を試し、失敗なら理由の文字列、成功なら null を返す */
function attempt(makeOp) {
  try { return commit(makeOp(), true); } catch (e) { return e.message; }
}

function guard(fn) {
  try { return fn(); } catch (e) { showMsg(e.message, true); return null; }
}

/** 入力ダイアログ。submit(values) がエラー文字列を返したら、開いたままエラーを表示する。 */
function ask(title, fields, submit) {
  const dlg = $('dlg');
  $('dlgTitle').textContent = title;
  const box = $('dlgFields');
  const err = $('dlgErr');
  box.replaceChildren();
  err.hidden = true;
  const inputs = {};
  for (const f of fields) {
    const input = f.multiline ? el('textarea', { id: 'f_' + f.key, rows: 4, spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off' })
      : el('input', { id: 'f_' + f.key, type: 'text', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off' });
    input.value = f.value || '';
    inputs[f.key] = input;
    box.append(el('label', { for: 'f_' + f.key }, f.label), input);
    if (f.hint) box.append(el('div', { class: 'dec' }, f.hint));
  }
  $('dlgOk').onclick = () => {
    const values = Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, v.value]));
    const e = submit(values);
    if (e) { err.textContent = e; err.hidden = false; } else dlg.close();
  };
  $('dlgCancel').onclick = () => dlg.close();
  dlg.showModal();
  Object.values(inputs)[0]?.focus();
}

// ---- ツリー ----
function hasWarning(node) {
  return node.items.some((i) => i.kind === 'opaque' || (i.kind === 'prop' && i.opaque) || (i.kind === 'node' && hasWarning(i)));
}

function treeItem(node) {
  const path = state.paths.pathOf.get(node);
  const kids = childNodes(node);
  const open = state.expanded.has(path);
  const li = el('li');
  const tgl = el('button', {
    class: 'tgl' + (kids.length ? '' : ' leaf'), type: 'button', 'aria-label': open ? '折りたたむ' : '展開',
    onclick: () => { open ? state.expanded.delete(path) : state.expanded.add(path); renderTree(); },
  }, kids.length ? (open ? '▾' : '▸') : '');
  const name = el('button', {
    class: 'tname' + (state.selected === path ? ' sel' : ''), type: 'button',
    onclick: () => { state.selected = path; renderDetail(); setTab('detail'); renderTree(); },
  }, displayName(node), el('span', { class: 'cnt' }, `${props(node).length}`), hasWarning(node) ? el('span', { class: 'wmark', title: '非対応構文あり' }, '⚠') : null);
  li.append(el('div', { class: 'trow' }, tgl, name));
  if (open && kids.length) li.append(el('ul', {}, ...kids.map(treeItem)));
  return li;
}

function renderTree() {
  const pane = $('paneTree');
  pane.replaceChildren();
  if (!state.cst || !state.cst.ok) {
    pane.append(el('div', { class: 'empty' }, state.cst ? 'ツリーを表示できません。' : '「開く」から .dts ファイルを選択してください。'));
    return;
  }
  if (state.query.trim()) {
    const hits = search(state.cst, state.src, state.query);
    if (!hits.length) pane.append(el('div', { class: 'empty' }, '一致するノードはありません。'));
    for (const h of hits) {
      pane.append(el('button', { class: 'hit', type: 'button', onclick: () => { state.selected = h.path; renderDetail(); setTab('detail'); } },
        displayName(h.node), el('small', {}, h.path + ' — ' + h.hit)));
    }
    if (hits.length >= 200) pane.append(el('div', { class: 'empty' }, '先頭 200 件のみ表示しています。'));
    return;
  }
  if (!state.cst.roots.length) pane.append(el('div', { class: 'empty' }, 'ノードがありません。'));
  pane.append(el('ul', { class: 'tree' }, ...state.cst.roots.map(treeItem)));
}

// ---- 詳細 ----
function valueText(p) {
  return p.valueRange ? state.src.slice(p.valueRange.start, p.valueRange.end) : '';
}

function renderDetail() {
  const pane = $('paneDetail');
  pane.replaceChildren();
  const node = selectedNode();
  if (!node) { pane.append(el('div', { class: 'empty' }, 'ツリーでノードを選択してください。')); return; }
  const st = statusOf(node);
  pane.append(el('h2', {}, state.selected));
  pane.append(el('div', { class: 'actions' },
    el('button', { class: 'btn small', type: 'button', onclick: () => guard(() => commit(toggleStatus(state.src, node))) },
      st === 'disabled' ? 'status を okay にする' : 'status を disabled にする'),
    el('button', { class: 'btn small', type: 'button', onclick: addProp }, '+ プロパティ'),
    el('button', { class: 'btn small', type: 'button', onclick: addChild }, '+ 子ノード'),
    node.name === '/' ? null : el('button', { class: 'btn small danger', type: 'button', onclick: () => delItem(node, 'ノード ' + state.selected) }, 'ノードを削除')));
  pane.append(el('div', { class: 'dec' }, '現在の status: ' + (st === null ? '(なし/対象外)' : st)));
  pane.append(el('h2', {}, `プロパティ (${node.items.filter((i) => i.kind !== 'node').length})`));
  for (const it of node.items) {
    if (it.kind === 'node') continue;
    if (it.kind === 'opaque') {
      pane.append(el('div', { class: 'card opaque' }, el('pre', { class: 'val' }, state.src.slice(it.range.start, it.range.end)), el('div', { class: 'note' }, '⚠ ' + it.reason)));
      continue;
    }
    const card = el('div', { class: 'card' + (it.opaque ? ' opaque' : '') }, el('div', { class: 'pname' }, it.name));
    const vt = valueText(it);
    if (vt) card.append(el('pre', { class: 'val' }, vt));
    const decoded = it.values.filter((v) => v.type === 'string').map((v) => v.decoded);
    if (decoded.some((d, i) => d !== it.values.filter((v) => v.type === 'string')[i].raw.slice(1, -1))) card.append(el('div', { class: 'dec' }, '文字列(デコード): ' + JSON.stringify(decoded)));
    if (it.opaque) card.append(el('div', { class: 'note' }, '⚠ ' + it.reason + '(編集できません)'));
    card.append(el('div', { class: 'actions' },
      it.opaque ? null : el('button', { class: 'btn small', type: 'button', onclick: () => editProp(it) }, '編集'),
      el('button', { class: 'btn small danger', type: 'button', onclick: () => delItem(it, 'プロパティ ' + it.name) })));
    pane.append(card);
  }
}

function editProp(p) {
  ask('値の編集: ' + p.name, [{ key: 'v', label: '値(原文。例: <1 2>、"text"、[00 11])。空で値なし', value: valueText(p), multiline: true, hint: '文字列内の " は \\" と書きます。' }],
    (r) => attempt(() => setValue(state.src, p, r.v)));
}

function addProp() {
  const node = selectedNode();
  ask('プロパティを追加', [{ key: 'n', label: '名前' }, { key: 'v', label: '値(原文。空で値なし)', multiline: true }],
    (r) => attempt(() => addProperty(state.src, node, r.n, r.v)));
}

function addChild() {
  const node = selectedNode();
  ask('子ノードを追加', [{ key: 'n', label: '名前' }, { key: 'u', label: 'ユニットアドレス(任意)' }, { key: 'l', label: 'ラベル(任意)' }],
    (r) => {
      const e = attempt(() => addNode(state.src, node, { name: r.n, unit: r.u, label: r.l }));
      if (!e) { state.expanded.add(state.selected); renderTree(); }
      return e;
    });
}

function delItem(item, label) {
  if (!confirm(label + ' を削除します。よろしいですか?')) return;
  guard(() => commit(remove(state.src, item)));
}

// ---- 警告 ----
function updateWarnBtn() {
  const n = state.cst && state.cst.ok ? state.cst.warnings.length : 0;
  $('warnBtn').hidden = n === 0;
  $('warnBtn').textContent = `警告 ${n} 件`;
}

function render() {
  $('fname').textContent = state.filename;
  updateWarnBtn();
  renderTree();
  renderDetail();
}

// ---- イベント ----
$('tabTree').addEventListener('click', () => setTab('tree'));
$('tabDetail').addEventListener('click', () => setTab('detail'));
$('search').addEventListener('input', (e) => { state.query = e.target.value; setTab('tree'); renderTree(); });
$('warnBtn').addEventListener('click', () => {
  const ul = $('warnList');
  ul.replaceChildren(...state.cst.warnings.map((w) => el('li', {}, `行${w.line}: ${w.message}`)));
  $('warnDlg').showModal();
});
$('warnClose').addEventListener('click', () => $('warnDlg').close());
$('file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    load(decodeBytes(await f.arrayBuffer()), f.name);
  } catch {
    showMsg('UTF-8 として読み込めませんでした。UTF-8 の .dts を選択してください。', true);
  }
});
$('download').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([encodeText(state.src)], { type: 'text/plain' }));
  const a = el('a', { href: url, download: state.filename || 'edited.dts' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

async function init() {
  try {
    const res = await fetch('data/sample.dts');
    if (!res.ok) throw new Error(String(res.status));
    load(decodeBytes(await res.arrayBuffer()), 'sample.dts');
  } catch {
    render();
    showMsg('サンプルを読み込めませんでした(file:// で開いている場合は、HTTP 経由で開くか「開く」からファイルを選択してください)。');
  }
}
init();
