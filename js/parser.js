// 構文解析: ソースの位置(範囲)を持つ CST を作る。内容の複製・再生成はしない。
import { tokenize, makeLocator } from './lexer.js';

const IF_RE = /^#\s*(if|ifdef|ifndef)\b/;
const ELSE_RE = /^#\s*(else|elif|elifdef|elifndef)\b/;
const ENDIF_RE = /^#\s*endif\b/;

/** #else/#elif から対応する #endif の直前までを、1 つの 'skipped' トークンに畳む(最初の分岐だけを解析する)。 */
function foldConditionals(tokens, src) {
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'preproc' && ELSE_RE.test(t.text)) {
      let depth = 1;
      let j = i + 1;
      for (; j < tokens.length; j++) {
        const x = tokens[j];
        if (x.type !== 'preproc') continue;
        if (IF_RE.test(x.text)) depth++;
        else if (ENDIF_RE.test(x.text) && --depth === 0) break;
      }
      if (j < tokens.length) {
        const end = tokens[j - 1].end;
        out.push({ type: 'skipped', start: t.start, end, text: src.slice(t.start, end) });
        i = j - 1; // 次の反復で #endif から再開
        continue;
      }
    }
    out.push(t);
  }
  return out;
}

class Fatal extends Error {
  constructor(message, offset) {
    super(message);
    this.offset = offset;
  }
}

const NUM_RE = /^(0[xX][0-9a-fA-F]+|[0-9]+)(?:[uU]|[lL]{1,2}|[uU][lL]{1,2})?$/;
const BYTE_RE = /^([0-9a-fA-F]{2})+$/;
const MACRO_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 文字列トークンの原文(引用符つき)を表示用にデコードする。編集には使わない。 */
export function decodeString(raw) {
  const s = raw.slice(1, -1);
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== '\\') { out += c; continue; }
    const d = s[++i];
    if (d === undefined) { out += '\\'; break; }
    const simple = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v' };
    if (simple[d] !== undefined) out += simple[d];
    else if (d === 'x') {
      const m = /^[0-9a-fA-F]{1,2}/.exec(s.slice(i + 1));
      if (m) { out += String.fromCharCode(parseInt(m[0], 16)); i += m[0].length; } else out += 'x';
    } else if (/[0-7]/.test(d)) {
      const m = /^[0-7]{1,3}/.exec(s.slice(i));
      out += String.fromCharCode(parseInt(m[0], 8));
      i += m[0].length - 1;
    } else out += d;
  }
  return out;
}

/**
 * @param {string} src
 * @returns {{ok: boolean, error: (object|null), warnings: object[], items: object[], roots: object[], directives: object[]}}
 */
export function parse(src) {
  const locate = makeLocator(src);
  const warnings = [];
  const result = { ok: true, error: null, warnings, items: [], roots: [], directives: [] };
  const fatal = (e) => {
    result.ok = false;
    result.items = result.roots = result.directives = [];
    result.error = { message: e.message, offset: e.offset, ...locate(e.offset) };
    return result;
  };

  const lx = tokenize(src);
  if (lx.error) return fatal(new Fatal(lx.error.message, lx.error.offset));
  const toks = foldConditionals(lx.tokens, src);
  let p = 0;
  const peek = (k = 0) => toks[p + k];
  const next = () => toks[p++];
  const warn = (start, end, message, category = 'other') => warnings.push({ ...locate(start), message, category, start, end });

  function skipStatement() {
    // 現在位置から、深さ 0 の ';' までを読み飛ばし、その ';' トークンを返す
    let depth = 0;
    for (;;) {
      const t = next();
      if (!t) throw new Fatal("文が閉じていません(';' がありません)", src.length);
      if (t.type === 'lbrace' || t.type === 'lparen' || t.type === 'lbracket') depth++;
      else if (t.type === 'rbrace' || t.type === 'rparen' || t.type === 'rbracket') {
        depth--;
        if (depth < 0) throw new Fatal("予期しない '" + t.text + "'", t.start);
      } else if (t.type === 'semi' && depth === 0) return t;
    }
  }

  function opaqueStatement(first, reason, category = 'other') {
    const semi = skipStatement();
    warn(first.start, semi.end, reason, category);
    return { kind: 'opaque', range: { start: first.start, end: semi.end }, reason };
  }

  function parseDirective() {
    const t = peek();
    const name = t.text;
    if (name === '/dts-v1/' || name === '/memreserve/') {
      next();
      const semi = skipStatement();
      return { kind: 'directive', name, range: { start: t.start, end: semi.end } };
    }
    if (name === '/include/') {
      next();
      let end = t.end;
      if (peek() && peek().type === 'string') end = next().end;
      const reason = '/include/ は未対応です(原文のまま保持します)';
      warn(t.start, end, reason, 'preproc');
      return { kind: 'opaque', range: { start: t.start, end }, reason };
    }
    const cat = name === '/delete-node/' || name === '/delete-property/' ? 'delete' : 'other';
    return opaqueStatement(t, name + ' は未対応です(原文のまま保持します)', cat);
  }

  /** '<' 読み取り直後から '>' までを読む。start は値の先頭トークン(/bits/ または '<')。 */
  function parseCells(start, open, bits, reasonOut) {
    const cells = [];
    for (;;) {
      const c = next();
      if (!c) { reasonOut.reason = "'<' が閉じていません"; return null; }
      if (c.type === 'rangle') {
        const v = { type: 'cells', range: { start: start.start, end: c.end }, raw: src.slice(start.start, c.end), cells };
        if (bits !== null) v.bits = bits;
        return v;
      }
      if (c.type === 'word' && NUM_RE.test(c.text)) cells.push({ kind: 'num', raw: c.text });
      else if (c.type === 'ref') cells.push({ kind: 'ref', label: c.text.slice(1), raw: c.text });
      else if (c.type === 'pathref') cells.push({ kind: 'pathref', raw: c.text });
      else if (c.type === 'preproc' || c.type === 'skipped') { reasonOut.reason = '値の途中に前処理指示があります'; return null; }
      else if (c.type === 'lparen' || (c.type === 'word' && MACRO_RE.test(c.text))) {
        const call = c.type === 'word' && peek() && peek().type === 'lparen' && peek().start === c.end; // FOO(...)
        if (c.type === 'word' && !call) { cells.push({ kind: 'macro', raw: c.text }); continue; }
        if (call) next();
        let depth = 1;
        let last = call ? toks[p - 1] : c;
        while (depth > 0) {
          const x = next();
          if (!x) { reasonOut.reason = "式の '(' が閉じていません"; return null; }
          if (x.type === 'lparen') depth++;
          else if (x.type === 'rparen') depth--;
          last = x;
        }
        cells.push({ kind: 'expr', raw: src.slice(c.start, last.end) });
      } else {
        reasonOut.reason = c.type === 'char' ? '文字リテラルは未対応です'
          : "セル内の '" + c.text + "' は未対応です";
        return null;
      }
    }
  }

  function parseValue(reasonOut) {
    const t = peek();
    if (!t) { reasonOut.reason = '値が閉じていません'; return null; }
    if (t.type === 'preproc' || t.type === 'skipped') { reasonOut.reason = '値の途中に前処理指示があります'; return null; }
    if (t.type === 'pathref') {
      next();
      return { type: 'pathref', range: { start: t.start, end: t.end }, raw: t.text };
    }
    if (t.type === 'string') {
      next();
      return { type: 'string', range: { start: t.start, end: t.end }, raw: t.text, decoded: decodeString(t.text) };
    }
    if (t.type === 'ref') {
      next();
      return { type: 'ref', range: { start: t.start, end: t.end }, raw: t.text, label: t.text.slice(1) };
    }
    if (t.type === 'directive' && t.text === '/bits/') {
      next();
      const n = next();
      if (!n || n.type !== 'word' || !['8', '16', '32', '64'].includes(n.text)) { reasonOut.reason = '/bits/ の後に 8/16/32/64 が必要です'; return null; }
      const open = peek();
      if (!open || open.type !== 'langle') { reasonOut.reason = '/bits/ N の後に < > が必要です'; return null; }
      next();
      return parseCells(t, open, Number(n.text), reasonOut);
    }
    if (t.type === 'langle') {
      next();
      return parseCells(t, t, null, reasonOut);
    }
    if (t.type === 'lbracket') {
      next();
      const bytes = [];
      for (;;) {
        const c = next();
        if (!c) { reasonOut.reason = "'[' が閉じていません"; return null; }
        if (c.type === 'rbracket') return { type: 'bytes', range: { start: t.start, end: c.end }, raw: src.slice(t.start, c.end), bytes };
        if (c.type === 'word' && BYTE_RE.test(c.text)) bytes.push(c.text);
        else { reasonOut.reason = "バイト列内の '" + c.text + "' は解釈できません"; return null; }
      }
    }
    reasonOut.reason = t.type === 'directive' ? t.text + ' は未対応です'
      : t.type === 'lparen' ? '式 ( ) は未対応です'
      : t.type === 'pathref' ? '&{/path} は未対応です'
      : t.type === 'char' ? '文字リテラルは未対応です'
      : "値 '" + t.text + "' は未対応です(マクロの可能性)";
    return null;
  }

  function parseProperty(parent, startTok) {
    const nameTok = next();
    const prop = {
      kind: 'prop', name: nameTok.text, range: { start: startTok.start, end: nameTok.end },
      nameRange: { start: nameTok.start, end: nameTok.end }, valueRange: null, values: [], opaque: false, reason: null, parent,
    };
    if (peek() && peek().type === 'semi') {
      prop.range.end = next().end;
      return prop;
    }
    const eq = next();
    if (!eq || eq.type !== 'equal') throw new Fatal("プロパティ '" + nameTok.text + "' の後に '=' または ';' が必要です", eq ? eq.start : src.length);
    if (!peek() || peek().type === 'semi') throw new Fatal("プロパティ '" + nameTok.text + "' の '=' の後に値がありません", eq.end);
    const valueStart = p;
    const reasonOut = { reason: null };
    const values = [];
    let ok = true;
    for (;;) {
      const v = parseValue(reasonOut);
      if (!v) { ok = false; break; }
      values.push(v);
      const t = peek();
      if (t && t.type === 'comma') { next(); continue; }
      if (t && t.type === 'semi') break;
      ok = false;
      reasonOut.reason = "値の後に予期しないトークン '" + (t ? t.text : 'EOF') + "'";
      break;
    }
    let semi;
    if (ok) {
      semi = next();
      prop.values = values;
    } else {
      p = valueStart;
      semi = skipStatement();
      prop.opaque = true;
      prop.reason = reasonOut.reason;
      warn(nameTok.start, semi.end, "プロパティ '" + nameTok.text + "': " + reasonOut.reason + '(原文のまま保持します)', 'value');
    }
    prop.valueRange = { start: toks[valueStart].start, end: toks[p - 2].end };
    prop.range.end = semi.end;
    return prop;
  }

  function parseNode(parent, firstTok, prefixTokens) {
    const labels = [];
    const modifiers = [];
    const end = p + prefixTokens;
    while (p < end) {
      const x = next();
      if (x.type === 'directive') modifiers.push(x.text);
      else { labels.push(x.text); next(); } // ラベルと ':'
    }
    const nameTok = next();
    const open = next();
    const at = nameTok.type === 'word' ? nameTok.text.indexOf('@') : -1;
    const node = {
      kind: 'node', name: at < 0 ? nameTok.text : nameTok.text.slice(0, at), unit: at < 0 ? null : nameTok.text.slice(at + 1),
      labels, modifiers, range: { start: firstTok.start, end: nameTok.end }, nameRange: { start: nameTok.start, end: nameTok.end },
      openBrace: open.start, closeBrace: -1, bodyRange: null, items: [], parent,
    };
    while (peek() && peek().type !== 'rbrace') node.items.push(parseItem(node));
    const close = next();
    if (!close) throw new Fatal("ノード '" + nameTok.text + "' が閉じていません('}' がありません)", open.start);
    node.closeBrace = close.start;
    node.bodyRange = { start: open.end, end: close.start };
    const semi = peek();
    if (!semi || semi.type !== 'semi') throw new Fatal("ノード '" + nameTok.text + "' の '}' の後に ';' が必要です", close.end);
    next();
    node.range.end = semi.end;
    return node;
  }

  function parseItem(parent) {
    const t = peek();
    if (t.type === 'preproc') {
      next();
      const reason = '前処理構文 ' + t.text.split(/\s+/).slice(0, 2).join(' ') + ' は未対応です(原文のまま保持します)';
      warn(t.start, t.end, reason, 'preproc');
      return { kind: 'opaque', range: { start: t.start, end: t.end }, reason };
    }
    if (t.type === 'skipped') {
      next();
      const reason = '#else / #elif 以降の分岐は解析しません(原文のまま保持します)';
      warn(t.start, t.end, reason, 'conditional');
      return { kind: 'opaque', range: { start: t.start, end: t.end }, reason };
    }
    if (t.type === 'directive' && t.text !== '/omit-if-no-ref/') return parseDirective();
    // 前置き: ラベル(`lbl:`)と /omit-if-no-ref/ は、どちらの順でも何個でも並べられる
    let k = 0;
    let hasMod = false;
    let labelCount = 0;
    for (;;) {
      const x = peek(k);
      if (x && x.type === 'directive' && x.text === '/omit-if-no-ref/') { hasMod = true; k += 1; }
      else if (x && x.type === 'word' && peek(k + 1) && peek(k + 1).type === 'colon') { labelCount++; k += 2; }
      else break;
    }
    const nameTok = peek(k);
    const after = peek(k + 1);
    if (!nameTok) throw new Fatal('予期しない入力の終わり', src.length);
    const isNode = after && after.type === 'lbrace';
    if (!parent) {
      if (isNode && (nameTok.type === 'word' || nameTok.type === 'ref' || nameTok.type === 'pathref')) return parseNode(parent, t, k);
      return opaqueStatement(t, "解釈できないトップレベル構文 '" + t.text + "'(原文のまま保持します)");
    }
    if (nameTok.type === 'word' && isNode) return parseNode(parent, t, k);
    if (hasMod) throw new Fatal('/omit-if-no-ref/ はノードにだけ付けられます', t.start);
    if (labelCount === 0 && nameTok.type === 'word' && after && after.type === 'lparen' && after.start === nameTok.end) {
      return opaqueStatement(t, "マクロ呼び出し '" + nameTok.text + "(…)' は未対応です(原文のまま保持します)", 'macro-call');
    }
    if (nameTok.type === 'word' && after && (after.type === 'semi' || after.type === 'equal')) {
      if (labelCount > 0) return opaqueStatement(t, 'プロパティラベルは未対応です(原文のまま保持します)');
      return parseProperty(parent, t);
    }
    throw new Fatal("予期しないトークン '" + t.text + "'", t.start);
  }

  try {
    while (p < toks.length) {
      const item = parseItem(null);
      result.items.push(item);
      if (item.kind === 'node') result.roots.push(item);
      else if (item.kind === 'directive') result.directives.push(item);
    }
  } catch (e) {
    if (e instanceof Fatal) return fatal(e);
    throw e;
  }
  return result;
}
