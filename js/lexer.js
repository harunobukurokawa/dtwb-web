// 字句解析。空白・コメントはトークンにせず、トークン間の「隙間」として残す。
// トークン: { type, start, end, text }  (end は排他的)

const WORD_CHAR = /[A-Za-z0-9_,.+\-#?@*]/;
const PREPROC_RE = /#[ \t]*(include|define|if|ifdef|ifndef|else|elif|endif|undef|pragma|error|warning|line)\b/y;
const DIRECTIVE_RE = /\/[A-Za-z][A-Za-z0-9-]*\//y;
const REF_RE = /&[A-Za-z0-9_]+/y;

const PUNCT = {
  '{': 'lbrace', '}': 'rbrace', '<': 'langle', '>': 'rangle',
  '[': 'lbracket', ']': 'rbracket', '(': 'lparen', ')': 'rparen',
  ';': 'semi', '=': 'equal', ',': 'comma', ':': 'colon',
};

/**
 * @param {string} src
 * @returns {{tokens: object[], error: ({message: string, offset: number}|null)}}
 */
export function tokenize(src) {
  const tokens = [];
  const n = src.length;
  let i = 0;
  const push = (type, start, end) => tokens.push({ type, start, end, text: src.slice(start, end) });
  const fail = (message, offset) => ({ tokens, error: { message, offset } });

  while (i < n) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v' || (c === '﻿' && i === 0)) {
      i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      const e = src.indexOf('\n', i);
      i = e < 0 ? n : e;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2);
      if (e < 0) return fail('閉じていないコメント(/* に対応する */ がありません)', i);
      i = e + 2;
      continue;
    }
    if (c === '/') {
      DIRECTIVE_RE.lastIndex = i;
      const m = DIRECTIVE_RE.exec(src);
      if (m) {
        push('directive', i, i + m[0].length);
        i += m[0].length;
      } else {
        push('word', i, i + 1); // ルートノード名 '/'
        i++;
      }
      continue;
    }
    if (c === '#' && /^[ \t]*$/.test(src.slice(src.lastIndexOf('\n', i - 1) + 1, i))) {
      PREPROC_RE.lastIndex = i;
      if (PREPROC_RE.test(src)) {
        let j = i;
        let end;
        for (;;) {
          const e = src.indexOf('\n', j);
          let k = e < 0 ? n : e;
          if (src[k - 1] === '\r') k--;
          if (e >= 0 && src[k - 1] === '\\') { j = e + 1; continue; } // 行継続
          end = k;
          break;
        }
        push('preproc', i, end);
        i = end;
        continue;
      }
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c) {
        if (src[j] === '\n') return fail('閉じていない文字列(行末に達しました)', i);
        j += src[j] === '\\' ? 2 : 1;
      }
      if (j >= n) return fail('閉じていない文字列', i);
      push(c === '"' ? 'string' : 'char', i, j + 1);
      i = j + 1;
      continue;
    }
    if (c === '&') {
      if (src[i + 1] === '{') {
        const e = src.indexOf('}', i);
        if (e < 0) return fail('閉じていないパス参照 &{', i);
        push('pathref', i, e + 1);
        i = e + 1;
        continue;
      }
      REF_RE.lastIndex = i;
      const m = REF_RE.exec(src);
      if (m) {
        push('ref', i, i + m[0].length);
        i += m[0].length;
        continue;
      }
    }
    if (PUNCT[c]) {
      push(PUNCT[c], i, i + 1);
      i++;
      continue;
    }
    if (WORD_CHAR.test(c)) {
      let j = i + 1;
      while (j < n && WORD_CHAR.test(src[j])) j++;
      push('word', i, j);
      i = j;
      continue;
    }
    push('other', i, i + 1);
    i++;
  }
  return { tokens, error: null };
}

/** 行頭オフセット表から (offset → 行・列) を引く関数を返す。行・列は 1 始まり。 */
export function makeLocator(src) {
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid; else hi = mid - 1;
    }
    return { line: lo + 1, col: offset - starts[lo] + 1 };
  };
}
