import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parse } from '../js/parser.js';
import { addNode, addProperty, remove, setValue, statusOf, toggleStatus, tryApply, applyEdits } from '../js/edit.js';
import { computePaths, displayName, search } from '../js/query.js';

const fx = (n) => fs.readFileSync(new URL('./fixtures/' + n, import.meta.url), 'utf8');
const find = (node, name, unit) => node.items.find((i) => i.name === name && (unit === undefined || i.unit === unit));

// 編集範囲の外側(前後の文字列)が変わっていないことを確認する
function assertOutsideUnchanged(before, after, edits) {
  const e = edits[0];
  assert.equal(after.slice(0, e.start), before.slice(0, e.start));
  assert.equal(after.slice(after.length - (before.length - e.end)), before.slice(e.end));
}

function run(src, makeOp) {
  const c = parse(src);
  const op = makeOp(c);
  const r = tryApply(src, c, op);
  return { c, op, r };
}

test('値の置換: 他の表記・コメントは不変', () => {
  const src = fx('basic.dts');
  const { op, r } = run(src, (c) => setValue(src, find(find(c.roots[0], 'cpu'), 'clock-frequency'), '<2000000>'));
  assert.ok(r.ok);
  assert.ok(r.src.includes('clock-frequency = <2000000>;   /* 1MHz */'));
  assertOutsideUnchanged(src, r.src, op.edits);
  assert.ok(r.src.includes('#address-cells = <0x1>;') && r.src.includes('#size-cells = <1>;'));
});

test('値の置換: 文字列エスケープ入りの値', () => {
  const src = fx('basic.dts');
  const { r } = run(src, (c) => setValue(src, find(find(c.roots[0], 'strings'), 'quote'), '"b \\"y\\" ;"'));
  assert.ok(r.ok);
  const p = find(find(r.cst.roots[0], 'strings'), 'quote');
  assert.equal(p.values[0].decoded, 'b "y" ;');
});

test('値の置換: 値なし→あり、あり→値なし', () => {
  const src = fx('basic.dts');
  let x = run(src, (c) => setValue(src, find(find(c.roots[0], 'cpu'), 'empty-prop'), '<1>'));
  assert.ok(x.r.ok);
  assert.ok(x.r.src.includes('empty-prop = <1>;'));
  x = run(src, (c) => setValue(src, find(find(c.roots[0], 'cpu'), 'reg'), ''));
  assert.ok(x.r.ok);
  assert.ok(x.r.src.includes('\t\treg;\n'));
});

test('不正な値は拒否(元のソースは変わらない)', () => {
  const src = fx('basic.dts');
  const bad = ['<1', '"abc', '<1>; foo', '<1> } {', '<(1+2', '/bits/ 7 <1>', "<'x'>"];
  for (const raw of bad) {
    const { r } = run(src, (c) => setValue(src, find(find(c.roots[0], 'cpu'), 'reg'), raw));
    assert.equal(r.ok, false, raw);
    assert.ok(r.message);
  }
});

test('非対応プロパティは編集不可', () => {
  const src = fx('unsupported.dts');
  const c = parse(src);
  assert.throws(() => setValue(src, find(c.roots[0], 'g'), '<1>'), /編集できません/);
});

test('status 切替: 文字列の内側だけ置換', () => {
  const src = fx('basic.dts');
  const x = run(src, (c) => toggleStatus(src, find(find(c.roots[0], 'soc'), 'serial')));
  assert.ok(x.r.ok);
  assert.equal(x.r.src.length - src.length, 'disabled'.length - 'okay'.length);
  assert.ok(x.r.src.includes('status = "disabled";'));
  assertOutsideUnchanged(src, x.r.src, x.op.edits);
  const again = run(x.r.src, (c) => toggleStatus(x.r.src, find(find(c.roots[0], 'soc'), 'serial')));
  assert.equal(again.r.src, src); // 2 回切替で完全に元に戻る
  assert.equal(statusOf(find(find(parse(src).roots[0], 'soc'), 'serial')), 'okay');
});

test('status が無ければ disabled を追加(インデント・改行を踏襲)', () => {
  const src = fx('basic.dts');
  const x = run(src, (c) => toggleStatus(src, find(c.roots[0], 'cpu')));
  assert.ok(x.r.ok);
  assert.ok(x.r.src.includes('\t\tempty-prop;\n\t\tstatus = "disabled";\n\t};'));
  assertOutsideUnchanged(src, x.r.src, x.op.edits);
});

test('プロパティ追加: 値あり/なし、CRLF を踏襲', () => {
  const src = fx('crlf.dts');
  const x = run(src, (c) => addProperty(src, find(c.roots[0], 'node'), 'flag', ''));
  assert.ok(x.r.ok);
  assert.equal(x.r.src, '/ {\r\n\tmodel = "crlf";\r\n\tnode {\r\n\t\tp = <1>;\r\n\t\tflag;\r\n\t};\r\n};\r\n');
  const y = run(src, (c) => addProperty(src, find(c.roots[0], 'node'), 'q', '<0x10>'));
  assert.ok(y.r.src.includes('\t\tq = <0x10>;\r\n'));
  assert.equal(y.r.src.includes('\n') && y.r.src.replace(/\r\n/g, '').includes('\n'), false); // 素の \n が混入しない
});

test('プロパティ追加: 空ノード・1 行ノード', () => {
  let src = '/ {\n\tempty {\n\t};\n\tone { a; };\n};\n';
  let x = run(src, (c) => addProperty(src, find(c.roots[0], 'empty'), 'p', '<1>'));
  assert.equal(x.r.src, '/ {\n\tempty {\n\t\tp = <1>;\n\t};\n\tone { a; };\n};\n');
  x = run(src, (c) => addProperty(src, find(c.roots[0], 'one'), 'p', '<1>'));
  assert.equal(x.r.src, '/ {\n\tempty {\n\t};\n\tone { a; p = <1>; };\n};\n');
  src = '/ {\n  sp {\n  };\n};\n';
  x = run(src, (c) => addProperty(src, find(c.roots[0], 'sp'), 'p', ''));
  assert.equal(x.r.src, '/ {\n  sp {\n      p;\n  };\n};\n');
});

test('プロパティ追加: 不正な名前・値を拒否', () => {
  const src = fx('basic.dts');
  const c = parse(src);
  assert.throws(() => addProperty(src, c.roots[0], 'a b', ''), /使えない文字/);
  const r = tryApply(src, c, addProperty(src, c.roots[0], 'x', '<1>; evil'));
  assert.equal(r.ok, false);
});

test('ノード追加', () => {
  const src = fx('basic.dts');
  const x = run(src, (c) => addNode(src, find(c.roots[0], 'soc'), { name: 'i2c', unit: '3000', label: 'i2c0' }));
  assert.ok(x.r.ok);
  assert.ok(x.r.src.includes('\t\ti2c0: i2c@3000 {\n\t\t};\n\t};'));
  assert.equal(displayName(find(find(x.r.cst.roots[0], 'soc'), 'i2c')), 'i2c0: i2c@3000');
  assertOutsideUnchanged(src, x.r.src, x.op.edits);
  const c = parse(src);
  assert.throws(() => addNode(src, c.roots[0], { name: 'bad name' }), /使えない文字/);
  assert.throws(() => addNode(src, c.roots[0], { name: 'n', label: '1x' }), /ラベル/);
});

test('削除: 行ごと削除し周囲は不変', () => {
  const src = fx('basic.dts');
  let x = run(src, (c) => remove(src, find(find(c.roots[0], 'cpu'), 'clock-frequency')));
  assert.ok(x.r.ok);
  // 同じ行のコメントは触らず、項目だけを消す
  assert.equal(x.r.src, src.replace('clock-frequency = <1000000>;', ''));
  x = run(src, (c) => remove(src, find(c.roots[0], 'strings')));
  assert.ok(x.r.ok);
  assert.equal(x.r.cst.roots[0].items.some((i) => i.name === 'strings'), false);
  assertOutsideUnchanged(src, x.r.src, x.op.edits);
});

test('削除: 同じ行に他の項目があるときはその項目だけ', () => {
  const src = '/ {\n\tone { a; b; c; };\n};\n';
  const x = run(src, (c) => remove(src, find(find(c.roots[0], 'one'), 'b')));
  assert.equal(x.r.src, '/ {\n\tone { a;  c; };\n};\n');
});

test('ルートノードは削除不可', () => {
  const src = fx('basic.dts');
  assert.throws(() => remove(src, parse(src).roots[0]), /ルート/);
});

test('編集の積み重ね後も、元のコメントと表記が残る', () => {
  let src = fx('basic.dts');
  const steps = [
    (c) => toggleStatus(src, find(find(c.roots[0], 'soc'), 'serial')),
    (c) => addProperty(src, find(c.roots[0], 'cpu'), 'new', '"v"'),
    (c) => remove(src, find(find(c.roots[0], 'strings'), 'nl')),
  ];
  for (const s of steps) {
    const c = parse(src);
    const r = tryApply(src, c, s(c));
    assert.ok(r.ok, r.message);
    src = r.src;
  }
  for (const keep of ['/* ヘッダコメント', '// 末尾コメント', '/* 1MHz */', '#address-cells = <0x1>;', 'quote = "a \\"x\\"";', '[de ad BE ef]']) {
    assert.ok(src.includes(keep), keep);
  }
});

test('applyEdits: 重なる編集は例外', () => {
  assert.throws(() => applyEdits('abcdef', [{ start: 0, end: 3, text: '' }, { start: 2, end: 4, text: '' }]), /重なって/);
});

test('パスと検索', () => {
  const src = fx('basic.dts');
  const c = parse(src);
  const { pathOf, byPath } = computePaths(c);
  assert.equal(pathOf.get(c.roots[0]), '/');
  assert.equal(pathOf.get(find(find(c.roots[0], 'soc'), 'serial')), '/soc/serial@1000');
  assert.equal(byPath.get('&uart0'), c.roots[1]);
  const hits = search(c, src, 'SERIAL');
  assert.ok(hits.some((h) => h.path === '/soc/serial@1000'));
  assert.ok(search(c, src, 'clock-freq').some((h) => h.hit.startsWith('プロパティ名')));
  assert.ok(search(c, src, '0x1000').some((h) => h.hit.startsWith('値')));
  assert.deepEqual(search(c, src, '  '), []);
});

test('重複するパスには #n が付く', () => {
  const c = parse('/ { a { }; a { }; };');
  const { pathOf } = computePaths(c);
  assert.deepEqual(c.roots[0].items.map((n) => pathOf.get(n)), ['/a', '/a#2']);
});
