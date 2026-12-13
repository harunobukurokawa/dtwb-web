import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parse } from '../js/parser.js';
import { decodeBytes, encodeText } from '../js/io.js';
import { gapsAreTrivia } from './helpers.js';

const dir = new URL('./fixtures/', import.meta.url);
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.dts'));
const sample = new URL('../data/sample.dts', import.meta.url);

function checkRanges(src, items, outer) {
  let pos = outer.start;
  for (const it of items) {
    assert.ok(it.range.start >= pos, '項目の範囲が重なっている/順序が違う');
    assert.ok(it.range.end <= outer.end);
    pos = it.range.end;
    if (it.kind === 'node' || it.kind === 'prop') assert.equal(src[it.range.end - 1], ';');
    if (it.kind === 'node') checkRanges(src, it.items, it.bodyRange);
  }
}

for (const f of [...files.map((n) => new URL(n, dir)), sample]) {
  const name = f.pathname.split('/').pop();
  test(`往復(バイト一致): ${name}`, () => {
    const bytes = new Uint8Array(fs.readFileSync(f));
    const src = decodeBytes(bytes);
    const c = parse(src);
    assert.equal(c.ok, true);
    assert.deepEqual(encodeText(src), bytes); // 無編集の出力 = 入力
  });
  test(`トークンと隙間が入力を覆う / 範囲が整合: ${name}`, () => {
    const src = decodeBytes(fs.readFileSync(f));
    gapsAreTrivia(src);
    const c = parse(src);
    checkRanges(src, c.items, { start: 0, end: src.length });
  });
}

test('BOM と CRLF と日本語を保持して往復', () => {
  const text = '\uFEFF/* 日本語コメント */\r\n/ {\r\n\tmodel = "ボード";\r\n};\r\n';
  const bytes = encodeText(text);
  assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
  const src = decodeBytes(bytes);
  assert.equal(parse(src).ok, true);
  assert.deepEqual(encodeText(src), bytes);
});

test('不正な UTF-8 は読み込みエラー', () => {
  assert.throws(() => decodeBytes(new Uint8Array([0x2f, 0xff, 0xfe])));
});
