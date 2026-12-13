import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parse } from '../js/parser.js';
import { setValue, addProperty, tryApply } from '../js/edit.js';
import { computePaths } from '../js/query.js';
import { gapsAreTrivia } from './helpers.js';

const fx = (n) => fs.readFileSync(new URL('./fixtures/' + n, import.meta.url), 'utf8');
const find = (node, name) => node.items.find((i) => i.name === name);
const slice = (src, r) => src.slice(r.start, r.end);

test('条件分岐: 最初の分岐だけ解析し、#else 以降は保持項目(致命エラーにならない)', () => {
  const src = fx('conditional.dts');
  const c = parse(src);
  assert.equal(c.ok, true, c.error && c.error.message);
  gapsAreTrivia(src.replace(/^#.*$/gm, '')); // 前処理行を除いて隙間検査(行は preproc トークン)
  const root = c.roots[0];
  assert.deepEqual(root.items.filter((i) => i.kind === 'node').map((n) => n.name), ['first', 'third']); // second は見えない
  const skipped = root.items.find((i) => i.kind === 'opaque' && /#else/.test(i.reason));
  assert.ok(skipped);
  assert.ok(slice(src, skipped.range).startsWith('#else'));
  assert.ok(slice(src, skipped.range).includes('second {'));
  assert.equal(slice(src, skipped.range).includes('#endif'), false); // #endif は含まない
  assert.equal(find(find(root, 'third'), 'b').opaque, false);
});

test('値の途中の #if/#else: そのプロパティだけ opaque で、後続は正常', () => {
  const src = fx('conditional.dts');
  const c = parse(src);
  const can = c.roots[1];
  const p = find(can, 'standby-gpios');
  assert.equal(p.opaque, true);
  assert.match(p.reason, /前処理指示/);
  assert.ok(slice(src, p.range).startsWith('standby-gpios ='));
  assert.ok(slice(src, p.range).endsWith('<&pinctrl 2 GPIO_ACTIVE_HIGH>;'));
  assert.equal(find(can, 'status').values[0].decoded, 'okay');
});

test('ネストと #elif: 最初の分岐の内容だけが見える', () => {
  const c = parse(fx('conditional.dts'));
  const names = c.roots[2].items.filter((i) => i.kind === 'prop').map((p) => p.name);
  assert.deepEqual(names, ['x', 'y', 'after']); // y は内側の最初の分岐。z/w(#elif/#else)は見えない
});

test('対応する #endif が無い #else は畳まない(従来どおり前処理行として保持)', () => {
  const c = parse('/ {\n#else\n\ta = <1>;\n};\n');
  assert.equal(c.ok, true);
  assert.equal(find(c.roots[0], 'a').opaque, false);
});

test('警告の種類(category)', () => {
  const c = parse(fx('conditional.dts'));
  const cats = new Set(c.warnings.map((w) => w.category));
  assert.ok(cats.has('conditional') && cats.has('preproc') && cats.has('value'));
  const u = parse(fx('unsupported.dts'));
  const byCat = Object.groupBy ? Object.groupBy(u.warnings, (w) => w.category) : {};
  assert.ok(u.warnings.every((w) => typeof w.category === 'string'));
  assert.ok(u.warnings.some((w) => w.category === 'delete'));
  assert.ok(u.warnings.some((w) => w.category === 'preproc'));
  const m = parse('/ {\n\tPIN_SLP(a);\n};');
  assert.equal(m.warnings[0].category, 'macro-call');
  assert.ok(byCat);
});

test('数値の接尾辞 U/L/UL/LL/ULL は num として原文保持', () => {
  const src = fx('suffix-pathref.dts');
  const c = parse(src);
  assert.equal(c.ok, true);
  assert.deepEqual(c.warnings, []);
  const n = find(c.roots[0], 'n');
  assert.deepEqual(find(n, 'a').values[0].cells.map((x) => [x.kind, x.raw]), [['num', '1U'], ['num', '0xFFFFFFFFUL'], ['num', '0x10ull'], ['num', '5LL'], ['num', '7l'], ['num', '0x1u']]);
  assert.equal(find(n, 'd').opaque, false);
});

test('&{/path}: ノード・セル内・単独値', () => {
  const src = fx('suffix-pathref.dts');
  const c = parse(src);
  assert.equal(c.roots.length, 2);
  const pn = c.roots[1];
  assert.equal(pn.name, '&{/soc/uart@1000}');
  assert.equal(find(pn, 'status').values[0].decoded, 'okay');
  assert.equal(find(pn, 'child').kind, 'node');
  const n = find(c.roots[0], 'n');
  assert.deepEqual(find(n, 'b').values[0].cells.map((x) => x.kind), ['pathref', 'num']);
  assert.equal(find(n, 'c').values[0].type, 'pathref');
  const { pathOf } = computePaths(c);
  assert.equal(pathOf.get(pn), '&{/soc/uart@1000}');
});

test('編集: 接尾辞・&{/path} 付きの値・ノードも編集でき、他は不変', () => {
  const src = fx('suffix-pathref.dts');
  const c = parse(src);
  let r = tryApply(src, c, setValue(src, find(find(c.roots[0], 'n'), 'a'), '<2U 3UL>'));
  assert.ok(r.ok, r.message);
  r = tryApply(src, c, addProperty(src, c.roots[1], 'foo', '<1>'));
  assert.ok(r.ok, r.message);
});

test('条件分岐ファイルの編集: first 分岐側のノードに追加でき、#else 範囲は不変', () => {
  const src = fx('conditional.dts');
  const c = parse(src);
  const r = tryApply(src, c, addProperty(src, find(c.roots[0], 'third'), 'extra', '"v"'));
  assert.ok(r.ok, r.message);
  assert.ok(r.src.includes('#else\n\tsecond {\n#endif'));
});
