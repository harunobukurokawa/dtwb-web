import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, makeLocator } from '../js/lexer.js';
import { gapsAreTrivia } from './helpers.js';

const types = (s) => tokenize(s).tokens.map((t) => t.type);
const texts = (s) => tokenize(s).tokens.map((t) => t.text);

test('基本トークン', () => {
  assert.deepEqual(types('a = <1 &x>;'), ['word', 'equal', 'langle', 'word', 'ref', 'rangle', 'semi']);
  assert.deepEqual(texts('uart0: serial@1000 {'), ['uart0', ':', 'serial@1000', '{']);
});

test('ディレクティブとルート名', () => {
  assert.deepEqual(types('/dts-v1/; / {'), ['directive', 'semi', 'word', 'lbrace']);
  assert.deepEqual(texts('/delete-node/ x;'), ['/delete-node/', 'x', ';']);
});

test('コメントはトークンにならない', () => {
  assert.deepEqual(texts('a /* x */ b // c\n d'), ['a', 'b', 'd']);
});

test('文字列: エスケープされた引用符で終端しない', () => {
  assert.deepEqual(texts('"a \\"x\\"" ;'), ['"a \\"x\\""', ';']);
  assert.deepEqual(texts('"c:\\\\" ;'), ['"c:\\\\"', ';']);
});

test('# で始まる名前と前処理行の区別', () => {
  assert.deepEqual(types('#address-cells = <1>;'), ['word', 'equal', 'langle', 'word', 'rangle', 'semi']);
  assert.deepEqual(types('#include <a.h>\nx'), ['preproc', 'word']);
  assert.equal(tokenize('  #define A 1\n').tokens[0].text, '#define A 1');
  assert.equal(tokenize('#define A \\\n 1\nx').tokens[0].text, '#define A \\\n 1');
});

test('参照・パス参照・文字リテラル', () => {
  assert.deepEqual(types('&lbl &{/a/b} \'x\''), ['ref', 'pathref', 'char']);
});

test('字句エラー', () => {
  assert.match(tokenize('/* open').error.message, /コメント/);
  assert.match(tokenize('a = "open;\n').error.message, /文字列/);
  assert.equal(tokenize('a = "open').error.offset, 4);
});

test('位置→行・列', () => {
  const loc = makeLocator('ab\ncd\r\nef');
  assert.deepEqual(loc(0), { line: 1, col: 1 });
  assert.deepEqual(loc(4), { line: 2, col: 2 });
  assert.deepEqual(loc(8), { line: 3, col: 2 });
});

test('隙間検査(簡単な入力)', () => gapsAreTrivia('/dts-v1/;\n/* c */ / { a = <1>; // x\n};\n'));
