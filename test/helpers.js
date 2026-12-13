import assert from 'node:assert/strict';
import { tokenize } from '../js/lexer.js';

// トークン間の隙間は空白とコメントだけであること(位置の欠落・重複がないこと)
export function gapsAreTrivia(src) {
  const { tokens, error } = tokenize(src);
  assert.equal(error, null);
  let pos = 0;
  for (const t of tokens) {
    assert.ok(t.start >= pos, 'トークンが重なっている');
    const gap = src.slice(pos, t.start);
    assert.equal(gap.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|[\s\uFEFF]+/g, ''), '', `隙間に未知の文字: ${JSON.stringify(gap)}`);
    pos = t.end;
  }
  const tail = src.slice(pos);
  assert.equal(tail.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|[\s\uFEFF]+/g, ''), '');
}
