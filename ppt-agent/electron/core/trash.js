// 应用回收站（v3.24）：应用中的一切删除都先移到回收站，在回收站中还原或彻底删除。
//
// 文档（资料库中的 PPT / Word / PDF）沿用原来的文档回收站（recycle 表，service.recycleFiles）；其他内容
// （任务、搜索历史、问答会话、工作记录、技能、生成记录、转换记录、词条、标签、规则、运行日志、通知……）由这里统一处理：
//   put({ kind, title, detail, rows, files, data })
//     rows  = [{ table, rows: [行对象] }]：删除前的数据库行快照（还原时 INSERT OR REPLACE 原样写回，保留原 id）
//     files = [本机文件或文件夹路径]：移动到 数据目录/recycle-bin/<条目 id>/（还原时移回原位置；原位置已被占用时报错）
//     data  = 其他需要的信息（如配置中的条目），由 register(kind, { label, restore, purge }) 注册的处理函数还原
//   调用方先 put（快照 + 移走文件），再删除自己的数据库行。
// 彻底删除只在回收站里进行（purge）：删除移入回收站的文件与条目，并调用 kind 的 purge 处理函数。
const fs = require('fs');
const path = require('path');

const enc = (v) => (v instanceof Uint8Array ? { __b64: Buffer.from(v).toString('base64') } : v);
const dec = (v) => (v && typeof v === 'object' && typeof v.__b64 === 'string' ? Buffer.from(v.__b64, 'base64') : v);
const J = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

function sizeOf(p) {
  try {
    const st = fs.statSync(p);
    if (!st.isDirectory()) return st.size;
    let n = 0;
    for (const d of fs.readdirSync(p)) n += sizeOf(path.join(p, d));
    return n;
  } catch { return 0; }
}
function moveAny(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try { fs.renameSync(src, dst); } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.cpSync(src, dst, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

class Trash {
  constructor({ db, root, log }) {
    this.db = db; this.root = root; this.log = log; this.kinds = {};
    db.exec('CREATE TABLE IF NOT EXISTS trash_items (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, title TEXT, detail TEXT, rows TEXT, files TEXT, data TEXT, size INTEGER, at INTEGER)');
    this.onChange = null;
  }
  /** 注册一类内容：label 显示名；restore(data, entry) 还原后的处理（可 async）；purge(data, entry) 彻底删除时的处理 */
  register(kind, h) { this.kinds[kind] = h; }
  label(kind) { return (this.kinds[kind] && this.kinds[kind].label) || kind; }

  /** 快照某表中满足条件的行（给 put 的 rows 用） */
  snap(table, where, args = []) { return { table, rows: this.db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(...args) }; }

  put({ kind, title, detail = '', rows = [], files = [], data = null }) {
    const now = Date.now();
    const id = Number(this.db.prepare('INSERT INTO trash_items (kind, title, detail, rows, files, data, size, at) VALUES (?,?,?,?,?,?,?,?)')
      .run(kind, String(title || '').slice(0, 300), String(detail || '').slice(0, 1000), JSON.stringify(rows.filter((r) => r.rows.length).map((r) => ({ table: r.table, rows: r.rows.map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, enc(v)]))) }))), '[]', data == null ? null : JSON.stringify(data), 0, now).lastInsertRowid);
    const moved = []; let size = 0;
    try {
      files.filter((f) => f && fs.existsSync(f)).forEach((f, i) => {
        const stored = path.join(this.root, String(id), `${i}-${path.basename(f)}`);
        size += sizeOf(f);
        moveAny(f, stored);
        moved.push({ orig: f, stored });
      });
    } catch (e) {
      for (const m of moved) { try { moveAny(m.stored, m.orig); } catch { /* ignore */ } }
      this.db.prepare('DELETE FROM trash_items WHERE id = ?').run(id);
      throw new Error(`移到回收站失败：${e.message}`);
    }
    size += Buffer.byteLength(this.db.prepare('SELECT rows FROM trash_items WHERE id = ?').get(id).rows || '');
    this.db.prepare('UPDATE trash_items SET files = ?, size = ? WHERE id = ?').run(JSON.stringify(moved), size, id);
    if (this.log) this.log.info(`[回收站] 移入 ${this.label(kind)}：${title}${moved.length ? `（${moved.length} 个文件 / 文件夹）` : ''}`);
    if (this.onChange) this.onChange();
    return id;
  }

  list() {
    return this.db.prepare('SELECT id, kind, title, detail, files, size, at FROM trash_items ORDER BY id DESC').all()
      .map((r) => { const files = J(r.files, []); return { id: r.id, kind: r.kind, kindLabel: this.label(r.kind), title: r.title, detail: r.detail, files: files.length, paths: files.map((f) => f.orig), size: r.size, at: r.at }; });
  }
  count() { return this.db.prepare('SELECT COUNT(*) n FROM trash_items').get().n; }
  get(id) { const r = this.db.prepare('SELECT * FROM trash_items WHERE id = ?').get(id); return r ? { ...r, rows: J(r.rows, []), files: J(r.files, []), data: J(r.data, null) } : null; }

  /** 还原：先检查原位置，移回文件，写回数据库行，再调用处理函数 */
  async restore(ids) {
    let ok = 0; const errors = [];
    for (const id of ids || []) {
      const e = this.get(Number(id));
      if (!e) continue;
      try {
        for (const f of e.files) {
          if (!fs.existsSync(f.stored)) throw new Error(`回收站中的文件已不存在：${path.basename(f.orig)}`);
          if (fs.existsSync(f.orig)) throw new Error(`原位置已有同名的文件或文件夹：${f.orig}`);
        }
        const h = this.kinds[e.kind] || {};
        if (h.check) await h.check(e.data, e);
        for (const f of e.files) moveAny(f.stored, f.orig);
        for (const t of e.rows) {
          for (const row of t.rows) {
            const cols = Object.keys(row);
            this.db.prepare(`INSERT OR REPLACE INTO ${t.table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => dec(row[c])));
          }
        }
        if (h.restore) await h.restore(e.data, e);
        this.db.prepare('DELETE FROM trash_items WHERE id = ?').run(e.id);
        fs.rmSync(path.join(this.root, String(e.id)), { recursive: true, force: true });
        ok++;
        if (this.log) this.log.info(`[回收站] 还原 ${this.label(e.kind)}：${e.title}`);
      } catch (err) { errors.push(`${e.title}：${err.message}`); if (this.log) this.log.warn(`[回收站] 还原失败 ${e.title}：${err.message}`); }
    }
    if (ok && this.onChange) this.onChange();
    return { ok, errors };
  }

  /** 彻底删除（只在回收站中进行）：删除移入回收站的文件与记录，不可恢复 */
  async purge(ids) {
    let ok = 0; const errors = [];
    for (const id of ids || []) {
      const e = this.get(Number(id));
      if (!e) continue;
      try {
        const h = this.kinds[e.kind] || {};
        if (h.purge) await h.purge(e.data, e);
        fs.rmSync(path.join(this.root, String(e.id)), { recursive: true, force: true });
        this.db.prepare('DELETE FROM trash_items WHERE id = ?').run(e.id);
        ok++;
        if (this.log) this.log.info(`[回收站] 彻底删除 ${this.label(e.kind)}：${e.title}`);
      } catch (err) { errors.push(`${e.title}：${err.message}`); }
    }
    if (ok && this.onChange) this.onChange();
    return { ok, errors };
  }
}

module.exports = { Trash, moveAny };
