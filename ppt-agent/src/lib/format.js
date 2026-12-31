// 显示用的文字：各种状态的中文名、大小 / 时间 / 数量的写法（各页面统一用这里的，不要另写）
export const THEME_LABEL = { dark: '黑底', light: '白底', mixed: '黑白混合' };
export const ACTION_LABEL = { pending: '待处理', parsed: '已解析', skipped: '已解析过·跳过', duplicate: '重复文件', failed: '失败', removed: '原文件已删除·移出', running: '解析中' };
export const STATUS_LABEL = { draft: '待解析', pending: '排队中', paused: '已暂停', pausing: '暂停中…', running: '解析中', done: '已完成', failed: '失败', cancelled: '已取消', interrupted: '已中断' };
export const KIND_LABEL = { ppt: 'PPT', word: 'Word', pdf: 'PDF' };
export const KIND_ICON = { ppt: '🖼', word: '📄', pdf: '📕' };
export const unitOf = (f) => (f && f.kind === 'word' ? '节' : '页');

/** 任务是否仍在执行（解析中或正在暂停）：进度条、解析动态等按此显示；暂停 / 继续按钮仍按具体状态判断 */
export const isActive = (t) => !!t && (t.status === 'running' || t.status === 'pausing');
/** 任务已处理的文件数（解析 + 跳过 + 重复 + 失败） */
export const doneOf = (t) => (t.parsed || 0) + (t.skipped || 0) + (t.duplicate || 0) + (t.failed || 0);
/** 页面宽高比：版式 → 文档页面尺寸（PDF 等）→ 16:9 */
export const slideRatio = (s, f) => (s && s.layout ? s.layout.w / s.layout.h : f && f.meta && f.meta.slideSize && f.meta.slideSize.cy ? f.meta.slideSize.cx / f.meta.slideSize.cy : 16 / 9);

export const fileName = (p) => String(p || '').split(/[\\/]/).pop();
export const fmtSize = (n) => {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
};

// 时间：2026/12/24 09:05:00、2026-12-24、09:05:00、今天 / 昨天 / 12 月 3 日、1 分 5 秒
const two = (n) => String(n).padStart(2, '0');
export const fmtTime = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '');
export const fmtDate = (t) => { if (!t) return ''; const d = new Date(t); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
export const fmtClock = (t) => new Date(t).toLocaleTimeString('zh-CN', { hour12: false });
export const dayLabel = (t) => {
  const d = new Date(t), n = new Date(), y = new Date(n);
  y.setDate(n.getDate() - 1);
  if (fmtDate(d) === fmtDate(n)) return '今天';
  if (fmtDate(d) === fmtDate(y)) return '昨天';
  return `${d.getFullYear() === n.getFullYear() ? '' : `${d.getFullYear()} 年 `}${d.getMonth() + 1} 月 ${d.getDate()} 日`;
};
export const fmtSecs = (ms) => (ms >= 60000 ? `${Math.floor(ms / 60000)} 分 ${Math.round((ms % 60000) / 1000)} 秒` : `${((ms || 0) / 1000).toFixed(1)} 秒`);

/** 放进 HTML 之前转义（配合 md.js 的 highlight / renderMarkdown） */
export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** 双语内容取当前语言，没有时用另一种 */
export const inLang = (v, lang) => (v == null ? '' : typeof v === 'string' ? v : v[lang] || v[lang === 'en' ? 'zh' : 'en'] || '');
