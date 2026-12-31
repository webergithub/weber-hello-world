'use strict';
// 叠在一个打开的 zip 上的一层修改（v4.9）：读的时候先看这一层改过的部件，没有再往下找；不写文件，可以一层叠一层。
// PPT 处理用它逐页处理：每个步骤一层，一页做完一步只记下这一页改过的部件，不用每页都重写整个文件。
// openZip 遇到 Layer 直接返回它，saveEdited 的输出是 Layer 时把修改记到这一层；最后 saveEdited(层, 空, 文件) 一次写出。
const { Readable } = require('stream');

class Layer {
  constructor(under) { this.under = under; this.edits = new Map(); this.isLayer = true; }
  get root() { return this.under.isLayer ? this.under.root : this.under; }
  get entries() { return this.root.entries; }
  get file() { return this.root.file; }
  resolveName(n) { return this.root.resolveName(n); }
  has(n) { return this.root.has(n); }
  names() { return this.root.names(); }
  put(part, data) { this.edits.set(this.resolveName(part) || part, data); }
  find(name) { return this.edits.has(name) ? this.edits.get(name) : this.under.isLayer ? this.under.find(name) : null; }
  /** 从最下面到这一层的全部修改 */
  all() { return new Map([...(this.under.isLayer ? this.under.all() : []), ...this.edits]); }
  size(n) { const v = this.find(this.resolveName(n)); return v == null ? this.root.size(n) : Buffer.byteLength(v); }
  async buffer(n, max) { const v = this.find(this.resolveName(n)); return v == null ? this.root.buffer(n, max) : Buffer.from(v); }
  async text(n) { const v = this.find(this.resolveName(n)); return typeof v === 'string' ? v : v == null ? this.root.text(n) : Buffer.from(v).toString('utf8'); }
  async stream(n, o) { const v = this.find(this.resolveName(n)); return v == null ? this.root.stream(n, o) : Readable.from([Buffer.from(v)]); }
  rangeReader(n) { return this.root.rangeReader(n); }
  close() { /* 由打开最下面那个文件的人关闭 */ }
}

module.exports = { Layer };
