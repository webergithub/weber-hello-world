'use strict';
// v3.42 工作模式（WorkAgent 的方法）：历史会话中用过的文件（模板与参考附件，供再次选择）；没有上传 PPT 时用的空白版式
const fs = require('fs');
const path = require('path');
const J = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const BLANK = path.join(__dirname, '..', '..', 'assets', 'blank-16x9.pptx');
const STAT_MS = 1500;
/** 断开的网络盘会让 stat 卡很久：限时，超时的盘这次不再访问 */
const stat = async (p, dead) => {
  const root = path.parse(p).root.toLowerCase();
  if (!p || dead.has(root)) return null;
  let t; const late = new Promise((r) => { t = setTimeout(() => { dead.add(root); r(null); }, STAT_MS); });
  try { return await Promise.race([fs.promises.stat(p).then((s) => (s.isFile() ? s : null), () => null), late]); } finally { clearTimeout(t); }
};

module.exports = {
  /** 空白版式（从安装包取出，放在数据目录 work/.空白版式/） */
  blankTemplate() {
    const out = path.join(this.root, '.空白版式', '空白版式.pptx');
    const buf = fs.readFileSync(BLANK);
    try { if (fs.statSync(out).size === buf.length) return out; } catch { /* 还没有 */ }
    fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, buf);
    return out;
  },
  /**
   * 历史会话里选择或上传过的文件，同名同大小的合并成一条，按最近使用排序。
   * path = 可以再次使用的文件：原文件还在且没有变化时用原文件，否则用会话中保存的副本；都没有时 gone = true。
   */
  async fileHistory() {
    this.init();
    const rows = this.db.prepare('SELECT id, project_id, title, template, template_name, upload, refs, created FROM work_runs ORDER BY created DESC, id DESC').all();
    let names = new Map(); try { names = new Map(this.svc.wiki.projects().map((p) => [p.id, p.name])); } catch { /* 只影响显示 */ }
    const dead = new Set(), map = new Map(), abs = (rel) => (rel ? path.join(this.svc.dataDir, rel) : '');
    const inWork = (p) => { const r = path.relative(this.root, p); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
    for (const r of rows) {
      const files = [r.template && { name: r.template_name || path.basename(r.template), src: r.template, copy: abs(r.upload), use: '模板' },
        ...J(r.refs, []).map((x) => ({ name: x.name, src: x.src, copy: abs(x.rel), use: x.use === 'case' ? '案例' : '资料' }))].filter(Boolean);
      for (const f of files) {
        const c = f.copy ? await stat(f.copy, dead) : null; const o = await stat(f.src, dead); // eslint-disable-line no-await-in-loop
        const same = o && (!c || o.size === c.size); // 原文件改过：会话里用的是当时的副本
        const size = c ? c.size : o ? o.size : 0; const p = same ? f.src : c ? f.copy : '';
        const k = p ? `${f.name.toLowerCase()}|${size}` : `gone|${f.src}`;
        let x = map.get(k);
        if (!x) map.set(k, x = { key: k, name: f.name, path: p, size, where: !p ? '已找不到' : same && !inWork(f.src) ? '原文件' : '会话副本', gone: !p, src: f.src, uses: [], count: 0, at: r.created, runId: r.id, run: r.title || '', project_id: r.project_id || 1, project: names.get(r.project_id || 1) || 'default' });
        else if (same && !inWork(f.src) && x.where !== '原文件') { x.path = p; x.where = '原文件'; x.src = f.src; }
        x.count++; if (!x.uses.includes(f.use)) x.uses.push(f.use);
      }
    }
    return [...map.values()];
  },
  /** 没有 PPT 时规划页面用：每份附件的标题清单（案例 = 参考结构，资料 = 知道有哪些内容） */
  async refOutline(r) {
    const out = [];
    for (const x of await this.openRefs(r)) {
      const ts = x.doc.units.map((u) => String(u.title || '').replace(/\s+/g, ' ').trim()).filter((t, i, a) => t && t !== a[i - 1]);
      out.push(`## 《${x.name}》〔${x.use === 'case' ? '案例：参考它的结构与写法，不用其中的事实' : '资料'}〕\n${(ts.length ? ts.slice(0, 50).map((t) => `- ${t.slice(0, 60)}`) : [x.doc.units.map((u) => u.text).join('\n').slice(0, 800)]).join('\n')}`);
    }
    return out.join('\n\n').slice(0, 8000);
  },
};
