// 簡易 Undo: 編集前のソース全文を最大 limit 件まで保持する(Redo なし)。
export class History {
  constructor(limit = 10) {
    this.limit = limit;
    this.stack = [];
  }
  push(src) {
    this.stack.push(src);
    if (this.stack.length > this.limit) this.stack.shift();
  }
  pop() {
    return this.stack.pop();
  }
  canUndo() {
    return this.stack.length > 0;
  }
  clear() {
    this.stack = [];
  }
  get size() {
    return this.stack.length;
  }
}
