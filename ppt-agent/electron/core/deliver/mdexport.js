'use strict';
// 导出 Markdown（v3.26）：把所选文件（整份）或所选页面导出为 Markdown。
// 方式：one = 合并为一份 .md；file = 每个文件一份；page = 每页一份。按文件 / 按页时另写“目录.md”。
// 页面内容取数据库中的 md（用户编辑过的 md_user 优先），只读，不改原文件。
const fs = require('fs');
const path = require('path');
const { ticker } = require('../base/yieldy');

const NOTES_RE = /\n*###\s*(🗣\s*备注（讲解词）|💬\s*批注)[\s\S]*$/;

/** 文件名中不能用的字符替换为 _，并限制长度 */
function safeName(s, max = 60) {
  const t = String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '').trim();
  return (t.length > max ? t.slice(0, max).trim() : t) || '未命名';
}

/** 去掉页面 Markdown 末尾的讲解词 / 批注段 */
function stripNotes(md) { return String(md || '').replace(NOTES_RE, '').trimEnd() + '\n'; }

function pageMd(s, { notes = true } = {}) {
  const md = String(s.md || '').trim() ? s.md : `## 第 ${s.idx} 页${s.title ? '：' + s.title : ''}\n`;
  return notes ? String(md).trimEnd() + '\n' : stripNotes(md);
}

function uniquePath(p) {
  if (!fs.existsSync(p)) return p;
  const ext = path.extname(p), base = p.slice(0, p.length - ext.length);
  for (let i = 2; ; i++) { const q = `${base}(${i})${ext}`; if (!fs.existsSync(q)) return q; }
}

function writeAtomic(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, p);
}

const stamp = (d = new Date()) => {
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
};
const fileLabel = (f) => f.title && f.title !== f.name ? `${f.name}（${f.title}）` : f.name;
const unit = (f) => (f.kind === 'word' ? '节' : '页');

/**
 * groups: [{ file: {id, name, title, path, kind}, slides: [{id, idx, title, md}] }]
 * opts: { mode: 'one'|'file'|'page', out, notes, source, title, onProgress(done, total) }
 * one → out 为 .md 文件路径；file / page → out 为目录，在其中新建“<标题>_<时间>”文件夹
 */
async function exportMd(groups, opts = {}) {
  const mode = ['one', 'file', 'page'].includes(opts.mode) ? opts.mode : 'one';
  const notes = opts.notes !== false, source = opts.source !== false;
  const title = String(opts.title || '导出 Markdown').trim() || '导出 Markdown';
  const total = groups.reduce((n, g) => n + g.slides.length, 0);
  if (!total) throw new Error('没有可导出的页面');
  if (!opts.out) throw new Error('请选择保存位置');
  const tk = ticker(20);
  let done = 0;
  const step = async () => { done++; if (opts.onProgress && (done % 50 === 0 || done === total)) opts.onProgress(done, total); const p = tk(); if (p) await p; };
  const head = (extra = '') => `# ${title}\n\n> 由 PPT智能体 导出：${groups.length} 个文件，共 ${total} 页${extra}\n`;
  const srcLine = (f) => (source ? `> 来源：${f.path}\n\n` : '');

  if (mode === 'one') {
    const out = /\.md$/i.test(opts.out) ? opts.out : `${opts.out}.md`;
    const parts = [head()];
    if (groups.length > 1) parts.push('## 目录\n\n' + groups.map((g, i) => `${i + 1}. ${fileLabel(g.file)}（${g.slides.length} ${unit(g.file)}）`).join('\n') + '\n');
    for (const g of groups) {
      const body = [];
      for (const s of g.slides) { body.push((source ? `<!-- 来源：${g.file.path} 第 ${s.idx} ${unit(g.file)} -->\n` : '') + pageMd(s, { notes })); await step(); }
      parts.push(`# ${fileLabel(g.file)}\n\n${srcLine(g.file)}${body.join('\n---\n\n')}`);
    }
    writeAtomic(out, parts.join('\n'));
    return { mode, path: out, files: [out], pages: total };
  }

  const dir = uniquePath(path.join(opts.out, safeName(`${title}_${stamp()}`, 80)));
  fs.mkdirSync(dir, { recursive: true });
  const written = [], toc = [];
  const used = new Set();
  const name = (s) => { let n = s, i = 2; while (used.has(n.toLowerCase())) n = s.replace(/\.md$/, `(${i++}).md`); used.add(n.toLowerCase()); return n; };
  const w = String(groups.length).length;
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi], f = g.file;
    const no = String(gi + 1).padStart(Math.max(2, w), '0');
    if (mode === 'file') {
      const fn = name(`${no}_${safeName(f.name.replace(/\.[^.]+$/, ''))}.md`);
      const body = [];
      for (const s of g.slides) { body.push(pageMd(s, { notes })); await step(); }
      writeAtomic(path.join(dir, fn), `# ${fileLabel(f)}\n\n${srcLine(f)}${body.join('\n---\n\n')}`);
      written.push(path.join(dir, fn));
      toc.push(`${gi + 1}. [${fileLabel(f)}](${encodeURI(fn)})（${g.slides.length} ${unit(f)}）`);
    } else {
      toc.push(`## ${gi + 1}. ${fileLabel(f)}\n`);
      if (source) toc.push(`> 来源：${f.path}\n`);
      for (const s of g.slides) {
        const fn = name(`${no}_${safeName(f.name.replace(/\.[^.]+$/, ''), 40)}_第${s.idx}${unit(f)}${s.title ? '_' + safeName(s.title, 30) : ''}.md`);
        writeAtomic(path.join(dir, fn), (source ? `<!-- 来源：${f.path} 第 ${s.idx} ${unit(f)} -->\n` : '') + pageMd(s, { notes }));
        written.push(path.join(dir, fn));
        toc.push(`- [第 ${s.idx} ${unit(f)}${s.title ? '：' + String(s.title).replace(/\n/g, ' ') : ''}](${encodeURI(fn)})`);
        await step();
      }
      toc.push('');
    }
  }
  const index = path.join(dir, '目录.md');
  writeAtomic(index, `${head()}\n${toc.join('\n')}\n`);
  return { mode, path: dir, index, files: written, pages: total };
}

module.exports = { exportMd, stripNotes, safeName, pageMd };
