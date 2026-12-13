// 文字列入力の補助: 平文 → DTS 文字列の原文(自動エスケープ)、およびその逆。
import { tokenize } from './lexer.js';
import { decodeString } from './parser.js';

const SIMPLE = { '\\': '\\\\', '"': '\\"', '\n': '\\n', '\t': '\\t', '\r': '\\r' };

/** 平文を、引用符つきの DTS 文字列(原文)にする。decodeString(escapeString(x)) === x */
export function escapeString(plain) {
  let out = '"';
  for (const ch of plain) {
    if (SIMPLE[ch]) out += SIMPLE[ch];
    else {
      const c = ch.codePointAt(0);
      out += c < 0x20 || c === 0x7f ? '\\x' + c.toString(16).padStart(2, '0') : ch;
    }
  }
  return out + '"';
}

/** 原文が「単一の文字列」ならデコード結果を返す。そうでなければ null。 */
export function plainFromRaw(raw) {
  const { tokens, error } = tokenize(raw.trim());
  if (error || tokens.length !== 1 || tokens[0].type !== 'string') return null;
  return decodeString(tokens[0].text);
}
