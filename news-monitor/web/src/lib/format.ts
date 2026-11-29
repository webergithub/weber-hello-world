const pad = (n: number) => String(n).padStart(2, '0');
export function fmtTime(s?: string | null, withYear = true) {
  if (!s) return '';
  const d = new Date(s); if (isNaN(+d)) return s;
  const date = `${withYear ? d.getFullYear() + '-' : ''}${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return `${date} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export const fmtDate = (s?: string | null) => (s ? fmtTime(s).slice(0, 10) : '');
export function fmtSize(n: number) {
  if (!n) return '';
  if (n < 1024) return `${n} B`; if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`; return `${(n / 1048576).toFixed(1)} MB`;
}
export function fmtDuration(a?: string | null, b?: string | null) {
  if (!a) return ''; const ms = (b ? +new Date(b) : Date.now()) - +new Date(a);
  if (ms < 60000) return `${Math.round(ms / 1000)} 秒`; if (ms < 3600000) return `${Math.round(ms / 60000)} 分钟`; return `${(ms / 3600000).toFixed(1)} 小时`;
}
export function ago(s?: string | null) {
  if (!s) return '从未'; const ms = Date.now() - +new Date(s);
  if (ms < 60000) return '刚刚'; if (ms < 3600000) return `${Math.floor(ms / 60000)} 分钟前`; if (ms < 86400000) return `${Math.floor(ms / 3600000)} 小时前`; return `${Math.floor(ms / 86400000)} 天前`;
}

export const SOURCE_TYPES: Record<string, string> = {
  official: '官网', newsroom: '官方新闻/IR', website: '网站', linkedin: 'LinkedIn', facebook: 'Facebook', x: 'X / Twitter', youtube: 'YouTube',
  instagram: 'Instagram', weibo: '微博', wechat: '微信公众号', news: '行业媒体', vendor: 'ICT 供应商', regulator: '监管机构', rss: 'RSS 订阅', news_search: '新闻搜索', other: '其他',
};
export const SOURCE_STATUS: Record<string, { label: string; cls: string }> = {
  new: { label: '待建基线', cls: 'st-wait' }, baselining: { label: '建立中', cls: 'st-run' }, ready: { label: '监测中', cls: 'st-ok' },
  restricted: { label: '受限', cls: 'st-muted' }, error: { label: '出错', cls: 'st-err' },
};
export const RUN_STATUS: Record<string, { label: string; cls: string }> = {
  queued: { label: '排队中', cls: 'st-wait' }, running: { label: '运行中', cls: 'st-run' }, pausing: { label: '暂停中…', cls: 'st-run' }, paused: { label: '已暂停', cls: 'st-wait' },
  cancelling: { label: '正在中止…', cls: 'st-run' }, cancelled: { label: '已中止', cls: 'st-muted' }, done: { label: '完成', cls: 'st-ok' }, failed: { label: '失败', cls: 'st-err' },
};
export const KIND_LABEL: Record<string, string> = { page: '页面', article: '文章', doc: '文档', change: '页面更新' };
export const RUN_TYPE: Record<string, string> = { baseline: '建立基线', check: '检查更新' };

export function downloadCsv(name: string, header: string[], rows: (string | number)[][]) {
  const esc = (v: string | number) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const blob = new Blob(['﻿' + [header, ...rows].map((r) => r.map(esc).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export const ls = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem('nm.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem('nm.' + k, JSON.stringify(v)); } catch { /* ignore */ } },
};
