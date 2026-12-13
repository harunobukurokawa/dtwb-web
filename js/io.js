// 入出力: バイト列 ⇔ 文字列。BOM と改行を保ったまま往復できるようにする。
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();

/** @param {Uint8Array|ArrayBuffer} bytes  @returns {string} 不正な UTF-8 は例外 */
export function decodeBytes(bytes) {
  return decoder.decode(bytes);
}

/** @param {string} text @returns {Uint8Array} */
export function encodeText(text) {
  return encoder.encode(text);
}
