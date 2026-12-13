import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parse, decodeString } from '../js/parser.js';

const fx = (n) => fs.readFileSync(new URL('./fixtures/' + n, import.meta.url), 'utf8');
const slice = (src, r) => src.slice(r.start, r.end);
const find = (node, name) => node.items.find((i) => i.name === name);

test('基本構造と範囲', () => {
  const src = fx('basic.dts');
  const c = parse(src);
  assert.equal(c.ok, true);
  assert.equal(c.warnings.length, 0);
  assert.equal(c.directives.length, 2);
  assert.equal(c.roots.length, 2);
  const root = c.roots[0];
  assert.equal(root.name, '/');
  assert.ok(slice(src, root.range).startsWith('/ {') && slice(src, root.range).endsWith('};'));
  const uart = find(find(root, 'soc'), 'serial');
  assert.deepEqual(uart.labels, ['uart0', 'l1']);
  assert.equal(uart.unit, '1000');
  assert.equal(slice(src, uart.nameRange), 'serial@1000');
  assert.equal(src[uart.openBrace], '{');
  assert.equal(src[uart.closeBrace], '}');
  const reg = find(uart, 'reg');
  assert.equal(slice(src, reg.range), 'reg = <0x1000 0x100>, <0x2000 0x10>;');
  assert.equal(slice(src, reg.valueRange), '<0x1000 0x100>, <0x2000 0x10>');
  assert.equal(slice(src, reg.nameRange), 'reg');
});

test('値の種類と数値表記の保持', () => {
  const src = fx('basic.dts');
  const root = parse(src).roots[0];
  assert.deepEqual(find(root, '#address-cells').values[0].cells, [{ kind: 'num', raw: '0x1' }]);
  assert.deepEqual(find(root, '#size-cells').values[0].cells, [{ kind: 'num', raw: '1' }]);
  const mixed = find(find(find(root, 'soc'), 'serial'), 'mixed');
  assert.deepEqual(mixed.values.map((v) => v.type), ['cells', 'string', 'bytes']);
  assert.deepEqual(mixed.values[0].cells.map((c) => c.raw), ['1', '&cpu0', '0x20']);
  assert.deepEqual(mixed.values[2].bytes, ['de', 'ad', 'BE', 'ef']);
  const empty = find(find(root, 'cpu'), 'empty-prop');
  assert.equal(empty.valueRange, null);
  assert.deepEqual(empty.values, []);
});

test('文字列エスケープ', () => {
  const src = fx('basic.dts');
  const s = find(find(parse(src).roots[0], 'strings'), 'quote');
  assert.equal(s.values[0].raw, '"a \\"x\\""');
  assert.equal(s.values[0].decoded, 'a "x"');
  const semi = find(find(parse(src).roots[0], 'strings'), 'semi');
  assert.equal(semi.values[0].decoded, 'a;b{c}d');
  assert.equal(decodeString('"c:\\\\dir\\\\"'), 'c:\\dir\\');
  assert.equal(decodeString('"l\\n\\t\\0x\\x41\\101"'), 'l\n\t\0xAA');
});

test('&label ノードはノードとして扱う', () => {
  const c = parse(fx('basic.dts'));
  assert.equal(c.roots[1].name, '&uart0');
  assert.equal(c.roots[1].items[0].name, 'status');
});

test('非対応構文: 警告に行番号、原文は範囲で保持', () => {
  const src = fx('unsupported.dts');
  const c = parse(src);
  assert.equal(c.ok, true);
  const w = Object.fromEntries(c.warnings.map((x) => [x.line, x.message]));
  assert.match(w[2], /前処理構文 #include/);
  assert.match(w[3], /前処理構文 #define/);
  assert.match(w[4], /\/include\//);
  assert.equal(w[7], undefined); // /bits/ は対応済み
  assert.equal(w[8], undefined); // 式は対応済み
  assert.equal(w[9], undefined); // <&{/path}> は対応済み
  assert.equal(w[10], undefined); // マクロは対応済み
  assert.match(w[11], /プロパティラベル/);
  assert.match(w[12], /delete-property/);
  assert.match(w[13], /delete-node/);
  assert.match(w[14], /文字リテラル/);
  assert.equal(w[20], undefined); // &{/path} {…} ノードは対応済み
  assert.equal(c.warnings.length, 7);
  const root = c.roots[0];
  assert.equal(find(root, 'b').opaque, false);
  assert.equal(find(root, 'b').values[0].bits, 8);
  assert.equal(find(root, 'g').opaque, true);
  assert.equal(slice(src, find(root, 'g').range), "g = 'x';");
  assert.equal(find(root, 'keep').opaque, false); // 後続は正常に解釈される
  assert.equal(find(root, 'n').items[0].name, 'h');
  const opaque = root.items.filter((i) => i.kind === 'opaque');
  assert.equal(slice(src, opaque[0].range), 'lbl: f = <1>;');
  assert.equal(c.roots.length, 2); // &{/soc} {...} はノード
  assert.equal(c.roots[1].name, '&{/soc}');
  assert.equal(slice(src, c.items.at(-1).range), '&{/soc} {\n\tz;\n};');
});

test('致命エラーは行・列つき', () => {
  let c = parse('/ {\n\ta = <1>\n};\n');
  assert.equal(c.ok, false);
  assert.equal(c.error.line, 3);
  c = parse('/ {\n\tn {\n\t};\n');
  assert.equal(c.ok, false);
  assert.match(c.error.message, /閉じていない|'\}'/);
  c = parse('/ { a = ; };');
  assert.equal(c.ok, false);
  assert.match(c.error.message, /値がありません/);
  c = parse('/ { a = "x; };');
  assert.equal(c.ok, false);
  assert.equal(c.error.line, 1);
  c = parse('/ { };\n/* unterminated');
  assert.equal(c.ok, false);
  assert.equal(c.error.line, 2);
  c = parse('/ { a };');
  assert.equal(c.ok, false);
});

test('空・コメントだけの入力は成功', () => {
  assert.equal(parse('').ok, true);
  assert.equal(parse('/* c */\n').roots.length, 0);
});
