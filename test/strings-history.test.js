import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeString, plainFromRaw } from '../js/strings.js';
import { decodeString, parse } from '../js/parser.js';
import { History } from '../js/history.js';
import { addProperty, setValue, tryApply, toggleStatus } from '../js/edit.js';

test('自動エスケープ: 代表例', () => {
  assert.equal(escapeString('a "x"'), '"a \\"x\\""');
  assert.equal(escapeString('c:\\dir'), '"c:\\\\dir"');
  assert.equal(escapeString('l1\nl2\tT'), '"l1\\nl2\\tT"');
  assert.equal(escapeString('\x01\x7f'), '"\\x01\\x7f"');
  assert.equal(escapeString('日本語 ; { }'), '"日本語 ; { }"');
  assert.equal(escapeString(''), '""');
});

test('自動エスケープ: decode(escape(x)) === x(全 ASCII+特殊+日本語+絵文字)', () => {
  let all = '';
  for (let i = 0; i < 128; i++) all += String.fromCharCode(i);
  for (const x of ['', 'a', '"', '\\', '\\"', '"\\', all, '日本語', '\x001', '\x00a', 'end\\']) {
    const raw = escapeString(x);
    assert.equal(decodeString(raw), x.replace(/[\u{10000}-\u{10ffff}]/gu, (m) => m));
  }
});

test('自動エスケープした値をそのまま編集に使える(\\x00 の直後が 16 進文字でも壊れない)', () => {
  const src = '/ {\n\ta = "old";\n};\n';
  for (const plain of ['a "x"', 'p\\q', 'x\x00ab', 'multi\nline', '; } {']) {
    const c = parse(src);
    const r = tryApply(src, c, setValue(src, c.roots[0].items[0], escapeString(plain)));
    assert.ok(r.ok, plain);
    assert.equal(r.cst.roots[0].items[0].values[0].decoded, plain);
  }
});

test('plainFromRaw: 単一文字列のみ平文に戻せる', () => {
  assert.equal(plainFromRaw('"a \\"x\\""'), 'a "x"');
  assert.equal(plainFromRaw('  "x"  '), 'x');
  assert.equal(plainFromRaw('"a", "b"'), null);
  assert.equal(plainFromRaw('<1>'), null);
  assert.equal(plainFromRaw(''), null);
});

test('履歴: 10 件で古いものから捨てる', () => {
  const h = new History(10);
  assert.equal(h.canUndo(), false);
  for (let i = 0; i < 12; i++) h.push('s' + i);
  assert.equal(h.size, 10);
  assert.equal(h.pop(), 's11');
  for (let i = 0; i < 8; i++) h.pop();
  assert.equal(h.pop(), 's2'); // s0, s1 は捨てられた
  assert.equal(h.canUndo(), false);
  assert.equal(h.pop(), undefined);
  h.push('a');
  h.clear();
  assert.equal(h.canUndo(), false);
});

test('Undo で編集前とバイト一致に戻る(複数段)', () => {
  const orig = '/* c */\r\n/ {\r\n\ta = <0x1>;\r\n\tn { status = "okay"; };\r\n};\r\n';
  let src = orig;
  const h = new History(10);
  const ops = [
    (c) => setValue(src, c.roots[0].items[0], '<2>'),
    (c) => addProperty(src, c.roots[0], 'b', '"v"'),
    (c) => toggleStatus(src, c.roots[0].items.find((i) => i.name === 'n')),
  ];
  const states = [orig];
  for (const mk of ops) {
    const c = parse(src);
    const r = tryApply(src, c, mk(c));
    assert.ok(r.ok, r.message);
    h.push(src);
    src = r.src;
    states.push(src);
  }
  for (let i = 2; i >= 0; i--) {
    src = h.pop();
    assert.equal(src, states[i]);
  }
  assert.equal(src, orig);
});
