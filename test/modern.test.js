import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parse } from '../js/parser.js';
import { setValue, addProperty, remove, tryApply } from '../js/edit.js';
import { gapsAreTrivia } from './helpers.js';

const src = fs.readFileSync(new URL('./fixtures/modern.dts', import.meta.url), 'utf8');
const slice = (r) => src.slice(r.start, r.end);
const root = () => parse(src).roots[0];
const find = (node, name) => node.items.find((i) => i.name === name);

test('modern.dts: 警告なしでパースでき、隙間も正常', () => {
  const c = parse(src);
  assert.equal(c.ok, true);
  assert.deepEqual(c.warnings, []);
  gapsAreTrivia(src);
});

test('/omit-if-no-ref/: ノードとして読み、範囲は修飾子から始まる', () => {
  const r = root();
  const a = find(r, 'pin');
  assert.equal(a.kind, 'node');
  assert.deepEqual(a.modifiers, ['/omit-if-no-ref/']);
  assert.deepEqual(a.labels, ['pin_a']);
  assert.ok(slice(a.range).startsWith('/omit-if-no-ref/ pin_a: pin@1 {'));
  assert.ok(slice(a.range).endsWith('};'));
  assert.equal(find(a, 'child').kind, 'node'); // 子孫も見える
  assert.equal(find(a, 'reg').opaque, false);
  const b = find(r, 'pin_b');
  assert.deepEqual(b.modifiers, ['/omit-if-no-ref/']); // ラベルの後ろに置かれた場合
  assert.deepEqual(b.labels, ['lbl']);
  assert.ok(slice(b.range).startsWith('lbl: /omit-if-no-ref/ pin_b'));
});

test('/omit-if-no-ref/ の後ろ・連続', () => {
  const r = root();
  assert.deepEqual(find(r, 'twice').modifiers, ['/omit-if-no-ref/', '/omit-if-no-ref/']);
  assert.equal(find(r, 'after').values[0].cells[0].raw, '1'); // 後続も正常
});

test('/bits/ N', () => {
  const n = find(root(), 'n');
  const bytes = find(n, 'bytes');
  assert.equal(bytes.opaque, false);
  assert.equal(bytes.values[0].bits, 8);
  assert.equal(slice(bytes.values[0].range), '/bits/ 8 <0x12 0x34>');
  assert.equal(find(n, 'wide').values[0].bits, 64);
  const s = find(n, 'sixteen');
  assert.deepEqual(s.values.map((v) => v.bits), [16, undefined]); // 2 つ目は前置きなし
  assert.equal(slice(s.valueRange), '/bits/ 16 <1 2>, <3>');
});

test('括弧の式・マクロ・マクロ呼び出しは原文のまま 1 要素', () => {
  const n = find(root(), 'n');
  assert.deepEqual(find(n, 'expr').values[0].cells, [{ kind: 'expr', raw: '(1 + 2)' }, { kind: 'expr', raw: '(3 << 4)' }]);
  assert.deepEqual(find(n, 'nested').values[0].cells.map((c) => c.raw), ['((1 + 2) * (3 - 1))', '7']);
  assert.deepEqual(find(n, 'macros').values[0].cells.map((c) => [c.kind, c.raw]), [['macro', 'GIC_SPI'], ['num', '5'], ['macro', 'IRQ_TYPE_LEVEL_HIGH']]);
  assert.deepEqual(find(n, 'call').values[0].cells.map((c) => [c.kind, c.raw]), [['expr', 'FOO(1, 2)'], ['ref', '&lbl'], ['num', '0x10'], ['expr', 'BAR(BAZ(3))']]);
  assert.deepEqual(find(n, 'mixed').values.map((v) => v.type), ['string', 'cells', 'bytes']);
  assert.equal(find(n, 'inline').opaque, false);
});

test('編集: 式・マクロ入りの値を受理し、他は不変', () => {
  const c = parse(src);
  const n = find(c.roots[0], 'n');
  for (const [name, raw] of [['macros', '<GIC_SPI 6 IRQ_TYPE_EDGE_RISING>'], ['expr', '<(2 * 4)>'], ['bytes', '/bits/ 8 <0xff>']]) {
    const r = tryApply(src, c, setValue(src, find(n, name), raw));
    assert.ok(r.ok, r.message);
    assert.equal(slice(find(find(r.cst.roots[0], 'n'), name).valueRange) === raw, false); // 元の src に対する slice なので比較は別途
    assert.equal(r.src.includes(`${name} = ${raw};`), true);
  }
  const r = tryApply(src, c, addProperty(src, find(c.roots[0], 'pin'), 'extra', '<MACRO_X 1>'));
  assert.ok(r.ok, r.message);
});

test('修飾子付きノードの削除は修飾子ごと', () => {
  const c = parse(src);
  const r = tryApply(src, c, remove(src, find(c.roots[0], 'pin')));
  assert.ok(r.ok, r.message);
  assert.equal(r.src.includes('omit-if-no-ref/ pin_a'), false);
  assert.ok(r.src.includes('lbl: /omit-if-no-ref/ pin_b'));
  const r2 = tryApply(src, c, remove(src, find(c.roots[0], 'pin_b')));
  assert.ok(r2.ok, r2.message);
  assert.equal(r2.src.includes('pin_b'), false);
});

test('不正な構文は引き続き拒否/警告', () => {
  assert.equal(parse('/ { a = <(1 + 2>; };').ok, false); // 式の括弧が閉じない → 文が終わらず致命エラー or 警告
  const c = parse("/ { a = /bits/ 7 <1>; b = /bits/ 8 [00]; c = <'x'>; };");
  assert.equal(c.ok, true);
  assert.equal(c.warnings.length, 3);
  assert.equal(parse('/ { /omit-if-no-ref/ p; };').ok, false);
});

test('マクロ呼び出しの文は警告つきで原文保持(致命エラーにしない)', () => {
  const s = '/ {\n\tn {\n\t\tPIN_SLP(gpa0-0, INPUT, DOWN);\n\t\ta = <1>;\n\t};\n};\n';
  const c = parse(s);
  assert.equal(c.ok, true);
  assert.equal(c.warnings.length, 1);
  assert.equal(c.warnings[0].line, 3);
  assert.match(c.warnings[0].message, /マクロ呼び出し/);
  const n = c.roots[0].items[0];
  assert.equal(n.items[0].kind, 'opaque');
  assert.equal(s.slice(n.items[0].range.start, n.items[0].range.end), 'PIN_SLP(gpa0-0, INPUT, DOWN);');
  assert.equal(n.items[1].name, 'a');
});
