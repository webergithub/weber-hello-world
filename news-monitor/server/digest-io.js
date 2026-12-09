// 每日要闻 export / import: HTML, Word (.docx), PowerPoint (.pptx), Markdown (.md), Excel (.xlsx).
// Every exported file carries the full data so that importing it again loses nothing:
//   md   <!-- nm-digest {...} -->           html <script type="application/json" class="nm-digest">[...]</script>
//   pptx the notes of each digest's first slide ("nm-digest {...}")
//   xlsx two sheets (每日要闻 / 要闻条目) with fixed headers
//   docx headings + numbered list with hyperlinks, read back through its structure
// Files made elsewhere are read on a best-effort basis (headings with a date, numbered lists with links).
import { createRequire } from 'node:module';
import * as cheerio from 'cheerio';
import { toMarkdown, portable } from './digest.js';

const require = createRequire(import.meta.url);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const WEEK = '日一二三四五六';
const weekday = (day) => `周${WEEK[new Date(`${day}T00:00:00`).getDay()]}`;
const DAY_RE = /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/;
const normDay = (s) => { const m = String(s || '').match(DAY_RE); return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : ''; };
export const FORMATS = {
  html: { ext: 'html', mime: 'text/html; charset=utf-8', label: 'HTML 网页' },
  docx: { ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', label: 'Word' },
  pptx: { ext: 'pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', label: 'PowerPoint' },
  md: { ext: 'md', mime: 'text/markdown; charset=utf-8', label: 'Markdown' },
  xlsx: { ext: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', label: 'Excel' },
};

// ---------------------------------------------------------------- export
export async function exportDigests(list, format) {
  const data = list.map(portable);
  if (!FORMATS[format]) throw Object.assign(new Error('不支持的格式'), { status: 400 });
  if (format === 'md') return Buffer.from('\ufeff' + toMarkdown(list), 'utf8');
  if (format === 'html') return Buffer.from(toHtml(data), 'utf8');
  if (format === 'docx') return toDocx(data);
  if (format === 'pptx') return toPptx(data);
  return toXlsx(data);
}

function toHtml(data) {
  const card = (d) => `<section class="card">
  <div class="band"><span class="tag">每日要闻</span><span class="date">${esc(d.day)} ${weekday(d.day)}</span><span class="scope">${esc(d.scope)}</span></div>
  ${d.headline ? `<h2>${esc(d.headline)}</h2>` : ''}
  <p class="summary">${esc(d.summary)}</p>
  <ol>${d.items.map((x) => `<li><a href="${esc(x.url)}" target="_blank" rel="noreferrer">${esc(x.title)}</a><div class="meta">${esc([x.source, x.category, x.score != null ? `评分 ${x.score}` : ''].filter(Boolean).join(' · '))}</div>${x.brief ? `<div class="brief">${esc(x.brief)}</div>` : ''}</li>`).join('')}</ol>
  <div class="foot">当日新动态 ${d.total} 条 · 精选 ${d.items.length} 条</div>
</section>`;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>每日要闻 ${esc(data.map((d) => d.day).join(' / '))}</title>
<style>
:root{--bg:#f4f6f9;--card:#fff;--text:#1f2633;--muted:#6b7384;--brand:#2f6bff;--line:#e3e7ee}
@media (prefers-color-scheme:dark){:root{--bg:#14171c;--card:#1d2129;--text:#e6e9ef;--muted:#99a1b2;--brand:#6c9bff;--line:#2c323d}}
body{margin:0;background:var(--bg);color:var(--text);font:14px/1.7 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;padding:24px 16px}
.card{max-width:860px;margin:0 auto 24px;background:var(--card);border:1px solid var(--line);border-radius:14px;overflow:hidden}
.band{display:flex;gap:12px;align-items:center;padding:12px 20px;background:linear-gradient(90deg,#2f6bff,#5b8cff);color:#fff}
.band .tag{font-weight:700;letter-spacing:2px}.band .scope{margin-left:auto;opacity:.9}
h2{margin:16px 20px 4px;font-size:19px}.summary{margin:6px 20px 12px;color:var(--text)}
ol{margin:0 20px 12px;padding-left:22px}li{padding:8px 0;border-top:1px solid var(--line)}li a{color:var(--brand);font-weight:600;text-decoration:none}
.meta{color:var(--muted);font-size:12px}.brief{font-size:13px}.foot{padding:10px 20px;color:var(--muted);font-size:12px;border-top:1px solid var(--line)}
</style></head><body>
${data.map(card).join('\n')}
<script type="application/json" class="nm-digest">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>
</body></html>`;
}

async function toDocx(data) {
  const { Document, Packer, Paragraph, TextRun, HeadingLevel, ExternalHyperlink, LevelFormat, AlignmentType } = require('docx');
  const children = [];
  data.forEach((d, k) => {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore: k > 0, children: [new TextRun(`每日要闻 · ${d.day} · ${d.scope}`)] }));
    if (d.headline) children.push(new Paragraph({ children: [new TextRun({ text: d.headline, bold: true, size: 28 })] }));
    children.push(new Paragraph({ children: [new TextRun(d.summary)] }));
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(`要闻（${d.items.length} 条）`)] }));
    for (const x of d.items) {
      children.push(new Paragraph({ numbering: { reference: `nm-list-${k}`, level: 0 }, children: [
        new ExternalHyperlink({ link: x.url || 'about:blank', children: [new TextRun({ text: x.title, style: 'Hyperlink' })] }),
        new TextRun(` — ${[x.source, x.category, x.score != null ? `评分 ${x.score}` : ''].filter(Boolean).join('｜')}`),
      ] }));
      if (x.brief) children.push(new Paragraph({ indent: { left: 720 }, children: [new TextRun({ text: x.brief, color: '666666' })] }));
    }
    children.push(new Paragraph({ children: [new TextRun({ text: `当日新动态 ${d.total} 条 · 精选 ${d.items.length} 条`, color: '888888', size: 18 })] }));
  });
  const doc = new Document({
    creator: '业界动态监测', title: '每日要闻', description: 'nm-digest',
    styles: { default: { document: { run: { font: 'Microsoft YaHei', size: 22 } } } },
    numbering: { config: data.map((_, k) => ({ reference: `nm-list-${k}`, levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 420, hanging: 420 } } } }] })) },
    sections: [{ children }],
  });
  return Packer.toBuffer(doc);
}

async function toPptx(data) {
  const PptxGenJS = require('pptxgenjs');
  const p = new PptxGenJS(); p.layout = 'LAYOUT_WIDE'; p.title = '每日要闻';
  const font = 'Microsoft YaHei';
  for (const d of data) {
    const s = p.addSlide();
    s.background = { color: 'FFFFFF' };
    s.addShape(p.ShapeType.rect, { x: 0, y: 0, w: 13.33, h: 0.9, fill: { color: '2F6BFF' } });
    s.addText(`每日要闻 · ${d.day} ${weekday(d.day)}`, { x: 0.5, y: 0.12, w: 8, h: 0.66, fontFace: font, fontSize: 24, bold: true, color: 'FFFFFF' });
    s.addText(d.scope, { x: 8.5, y: 0.12, w: 4.3, h: 0.66, fontFace: font, fontSize: 16, color: 'FFFFFF', align: 'right' });
    if (d.headline) s.addText(d.headline, { x: 0.5, y: 1.15, w: 12.3, h: 0.7, fontFace: font, fontSize: 22, bold: true, color: '1F2633' });
    s.addText(d.summary, { x: 0.5, y: 1.95, w: 12.3, h: 2.2, fontFace: font, fontSize: 16, color: '333333', valign: 'top' });
    s.addText(d.items.slice(0, 5).map((x) => ({ text: x.title, options: { bullet: { type: 'number' }, hyperlink: x.url ? { url: x.url } : undefined, breakLine: true } })), { x: 0.5, y: 4.3, w: 12.3, h: 2.8, fontFace: font, fontSize: 14, color: '2F6BFF', valign: 'top' });
    s.addNotes(`nm-digest ${JSON.stringify(d)}`);
    for (let i = 0; i < d.items.length; i += 8) {
      const t = p.addSlide();
      t.addText(`${d.day} · 要闻（${i + 1}–${Math.min(i + 8, d.items.length)} / ${d.items.length}）`, { x: 0.5, y: 0.3, w: 12.3, h: 0.6, fontFace: font, fontSize: 20, bold: true, color: '1F2633' });
      t.addText(d.items.slice(i, i + 8).flatMap((x) => [
        { text: `${x.n}. ${x.title}`, options: { hyperlink: x.url ? { url: x.url } : undefined, bold: true, color: '2F6BFF', breakLine: true } },
        { text: `${[x.source, x.category, x.score != null ? `评分 ${x.score}` : ''].filter(Boolean).join(' · ')}${x.brief ? `　${x.brief}` : ''}`, options: { color: '666666', fontSize: 12, breakLine: true } },
      ]), { x: 0.5, y: 1.0, w: 12.3, h: 6.2, fontFace: font, fontSize: 14, valign: 'top' });
    }
  }
  return p.write({ outputType: 'nodebuffer' });
}

async function toXlsx(data) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook(); wb.creator = '业界动态监测';
  const a = wb.addWorksheet('每日要闻');
  a.columns = [{ header: '日期', key: 'day', width: 12 }, { header: '范围', key: 'scope', width: 20 }, { header: '标题', key: 'headline', width: 30 }, { header: '总结', key: 'summary', width: 80 }, { header: '当日新动态', key: 'total', width: 10 }, { header: '生成方式', key: 'engine', width: 16 }];
  for (const d of data) a.addRow({ day: d.day, scope: d.scope, headline: d.headline, summary: d.summary, total: d.total, engine: d.engine });
  const b = wb.addWorksheet('要闻条目');
  b.columns = [{ header: '日期', key: 'day', width: 12 }, { header: '范围', key: 'scope', width: 20 }, { header: '序号', key: 'n', width: 6 }, { header: '标题', key: 'title', width: 50 }, { header: '来源', key: 'source', width: 20 }, { header: '分类', key: 'category', width: 14 }, { header: '评分', key: 'score', width: 8 }, { header: '要点', key: 'brief', width: 60 }, { header: '原文链接', key: 'url', width: 50 }, { header: '发布 / 发现时间', key: 'published', width: 20 }];
  for (const d of data) for (const x of d.items) { const r = b.addRow({ day: d.day, scope: d.scope, ...x }); if (x.url) r.getCell('url').value = { text: x.url, hyperlink: x.url }; }
  for (const ws of [a, b]) { ws.getRow(1).font = { bold: true }; ws.views = [{ state: 'frozen', ySplit: 1 }]; }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ---------------------------------------------------------------- import
const clean = (d) => ({
  day: normDay(d.day), scope: String(d.scope || ''), headline: String(d.headline || ''), summary: String(d.summary || ''), total: Number(d.total) || 0,
  items: (d.items || []).filter((x) => x && (x.title || x.url)).map((x, n) => ({ n: n + 1, title: String(x.title || x.url), url: String(x.url || ''), source: String(x.source || ''), brief: String(x.brief || ''), category: String(x.category || ''), score: x.score === '' || x.score == null ? null : Number(x.score), published: String(x.published || '') })),
});
export const detectFormat = (name) => { const e = String(name || '').toLowerCase().split('.').pop(); return e === 'htm' ? 'html' : e === 'markdown' ? 'md' : e; };

/** Read digests out of a file; returns [{day, scope, headline, summary, items}] (days without a date are dropped). */
export async function parseDigests(buf, name) {
  const fmt = detectFormat(name);
  let out = [];
  if (fmt === 'md') out = parseMd(buf.toString('utf8'));
  else if (fmt === 'html') out = parseHtml(buf.toString('utf8'));
  else if (fmt === 'docx') { const { value } = await require('mammoth').convertToHtml({ buffer: buf }); out = parseHtml(value); }
  else if (fmt === 'pptx') out = await parsePptx(buf);
  else if (fmt === 'xlsx') out = await parseXlsx(buf);
  else throw Object.assign(new Error('不支持的文件类型：请选择 .html / .docx / .pptx / .md / .xlsx'), { status: 400 });
  return out.map(clean).filter((d) => d.day && (d.summary || d.items.length));
}

function parseMd(text) {
  const tagged = [...text.matchAll(/<!--\s*nm-digest\s+([\s\S]*?)\s*-->/g)].map((m) => { try { return JSON.parse(m[1]); } catch { return null; } }).filter(Boolean);
  if (tagged.length) return tagged;
  // best effort: "# … 2026-12-09 …" sections, a summary paragraph, "1. [title](url) — source" lines
  const out = []; let cur = null;
  for (const line of text.replace(/^\ufeff/, '').split(/\r?\n/)) {
    const h = line.match(/^#\s+(.*)$/);
    if (h && normDay(h[1])) { cur = { day: normDay(h[1]), scope: h[1].split(/[·|｜]/).pop().trim(), headline: '', summary: '', items: [] }; out.push(cur); continue; }
    if (!cur) continue;
    const it = line.match(/^\s*\d+[.)]\s+\[([^\]]+)\]\(([^)]+)\)\s*(?:[—-]\s*(.*))?$/);
    if (it) { cur.items.push({ title: it[1], url: it[2], source: (it[3] || '').split('｜')[0] }); continue; }
    const brief = line.match(/^\s{2,}(\S.*)$/); if (brief && cur.items.length) { cur.items.at(-1).brief = brief[1]; continue; }
    const b = line.match(/^\*\*(.+)\*\*$/); if (b) { cur.headline = b[1]; continue; }
    if (line.trim() && !/^#/.test(line) && !cur.items.length && !/^---/.test(line)) cur.summary += (cur.summary ? '\n' : '') + line.trim();
  }
  return out;
}

function parseHtml(html) {
  const $ = cheerio.load(html);
  const tagged = $('script.nm-digest, script[type="application/json"]').map((_, e) => { try { return JSON.parse($(e).text()); } catch { return null; } }).get().flat().filter((x) => x && x.day);
  if (tagged.length) return tagged;
  // best effort (also Word files read through mammoth): a heading with a date starts a digest
  const out = []; let cur = null;
  $('body').find('h1, h2, h3, p, li, section').each((_, e) => {
    const el = $(e); const tag = e.tagName.toLowerCase(); const txt = el.text().trim();
    if (/^h[1-3]$/.test(tag) && normDay(txt)) { cur = { day: normDay(txt), scope: txt.split(/[·|｜]/).pop().trim(), headline: '', summary: '', items: [] }; out.push(cur); return; }
    if (!cur) return;
    if (tag === 'li') { const a = el.find('a').first(); const rest = txt.replace(a.text(), '').replace(/^[\s—-]+/, ''); cur.items.push({ title: a.text().trim() || txt, url: a.attr('href') || '', source: rest.split(/[｜·]/)[0].trim(), brief: '' }); return; }
    if (tag === 'h2' && /要闻/.test(txt)) return;
    if (tag === 'p' && txt) {
      if (cur.items.length) { cur.items.at(-1).brief = cur.items.at(-1).brief || txt; return; }
      if (!cur.headline && el.find('strong, b').text().trim() === txt) cur.headline = txt; else cur.summary += (cur.summary ? '\n' : '') + txt;
    }
  });
  return out;
}

async function parsePptx(buf) {
  const JSZip = require('jszip');
  const zip = await JSZip.loadAsync(buf);
  const texts = async (re) => Promise.all(Object.keys(zip.files).filter((f) => re.test(f)).sort((a, b) => Number(a.match(/(\d+)\.xml$/)?.[1]) - Number(b.match(/(\d+)\.xml$/)?.[1])).map(async (f) => ({ f, xml: await zip.file(f).async('string') })));
  const runs = (xml) => [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&'));
  const tagged = [];
  for (const { xml } of await texts(/^ppt\/notesSlides\/notesSlide\d+\.xml$/)) {
    const t = runs(xml).join(''); const i = t.indexOf('nm-digest ');
    if (i >= 0) { try { tagged.push(JSON.parse(t.slice(i + 10, t.lastIndexOf('}') + 1))); } catch { /* not ours */ } }   // other note text (slide number) follows
  }
  if (tagged.length) return tagged;
  // best effort: a slide whose text has a date starts a digest; hyperlinked runs are its items
  const out = []; let cur = null;
  for (const { f, xml } of await texts(/^ppt\/slides\/slide\d+\.xml$/)) {
    const relsFile = f.replace('slides/', 'slides/_rels/') + '.rels';
    const rels = zip.file(relsFile) ? await zip.file(relsFile).async('string') : '';
    const target = (id) => rels.match(new RegExp(`Id="${id}"[^>]*Target="([^"]+)"`))?.[1] || '';
    const all = runs(xml);
    const day = normDay(all.join(' '));
    if (day && (!cur || cur.day !== day)) { cur = { day, scope: '', headline: '', summary: all.slice(1).join('\n').slice(0, 600), items: [] }; out.push(cur); }
    if (!cur) continue;
    for (const m of xml.matchAll(/<a:r>(?:(?!<\/a:r>)[\s\S])*?<a:hlinkClick r:id="([^"]+)"[\s\S]*?<a:t>([\s\S]*?)<\/a:t>/g)) cur.items.push({ title: m[2].replace(/^\d+\.\s*/, ''), url: target(m[1]) });
  }
  for (const d of out) d.items = [...new Map(d.items.map((x) => [x.url || x.title, x])).values()];
  return out;
}

async function parseXlsx(buf) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
  const val = (c) => { const v = c?.value; if (v == null) return ''; if (typeof v === 'object') return v.text ?? v.hyperlink ?? (v.richText ? v.richText.map((r) => r.text).join('') : v.result ?? String(v)); return v instanceof Date ? v.toISOString().slice(0, 10) : String(v); };
  const rows = (ws) => { if (!ws) return []; const head = []; ws.getRow(1).eachCell((c, i) => { head[i] = val(c).trim(); }); const out = []; ws.eachRow((r, n) => { if (n === 1) return; const o = {}; head.forEach((h, i) => { if (h) o[h] = val(r.getCell(i)); }); out.push(o); }); return out; };
  const sum = rows(wb.getWorksheet('每日要闻') || wb.worksheets[0]);
  const its = rows(wb.getWorksheet('要闻条目') || wb.worksheets[1]);
  const m = new Map();
  for (const r of sum) { const day = normDay(r['日期']); if (!day) continue; m.set(`${day}|${r['范围'] || ''}`, { day, scope: r['范围'] || '', headline: r['标题'] || '', summary: r['总结'] || '', total: r['当日新动态'], items: [] }); }
  for (const r of its) {
    const day = normDay(r['日期']); if (!day) continue; const k = `${day}|${r['范围'] || ''}`;
    if (!m.has(k)) m.set(k, { day, scope: r['范围'] || '', headline: '', summary: '', items: [] });
    m.get(k).items.push({ title: r['标题'], url: r['原文链接'], source: r['来源'], category: r['分类'], score: r['评分'], brief: r['要点'], published: r['发布 / 发现时间'] });
  }
  return [...m.values()];
}
