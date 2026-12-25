'use strict';
// 公共小函数（v261224 合并：以前十几个模块里各写一份，写法还不完全一样）。写新代码先看这里和 ooxml.js 有没有，不要再写一份。
const fs = require('fs');
const path = require('path');

/** 解析 JSON；内容为空、是 null 或不是 JSON 时返回 d */
const J = (s, d) => { try { return (s ? JSON.parse(s) : null) ?? d; } catch { return d; } };

// ---------- 文字 ----------
/** 合并空白（含换行）为一行 */
const tidy = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
/** 截到 n 个字，保留原来的换行与空格 */
const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
/** 合并为一行后截到 n 个字 */
const oneLine = (s, n = 200) => clip(tidy(s), n);
/** 比较用：去掉空白、转小写 */
const flat = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
/** 比较用：去掉空白、标点、符号，转小写 */
const bare = (s) => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
const hasCjk = (s) => /[一-鿿]/.test(String(s || ''));
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------- 时间 ----------
const z2 = (n) => String(n).padStart(2, '0');
/** 2026-12-24 09:05（sec：带秒） */
const dateTime = (t, sec = false) => { const d = new Date(t || Date.now()); return `${d.getFullYear()}-${z2(d.getMonth() + 1)}-${z2(d.getDate())} ${z2(d.getHours())}:${z2(d.getMinutes())}${sec ? `:${z2(d.getSeconds())}` : ''}`; };
/** 文件名用的时间：20261224_090500 */
const fileStamp = (t) => { const d = new Date(t || Date.now()); return `${d.getFullYear()}${z2(d.getMonth() + 1)}${z2(d.getDate())}_${z2(d.getHours())}${z2(d.getMinutes())}${z2(d.getSeconds())}`; };

// ---------- 文件 ----------
/** 能当文件名用的文字：不能用的字符换成 sep，去掉首尾的点和空格，截到 max 个字 */
function safeName(s, max = 60, fallback = '未命名', sep = '_') {
  const t = String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, sep).replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '').trim();
  return (t.length > max ? t.slice(0, max).trim() : t) || fallback;
}
/** 不覆盖已有文件：同名时加序号，如“报告 (2).pptx”；avoid 中的路径也避开（如原文件） */
function uniquePath(p, avoid = []) {
  const taken = (x) => avoid.includes(x) || fs.existsSync(x);
  if (!taken(p)) return p;
  const ext = path.extname(p), stem = p.slice(0, p.length - ext.length);
  for (let i = 2; ; i++) { const q = `${stem} (${i})${ext}`; if (!taken(q)) return q; }
}
/** 字节数 → 1.5 GB / 20 MB / 300 KB */
const fmtBytes = (n) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${Math.round(n / 1048576)} MB` : `${Math.round((n || 0) / 1024)} KB`);
/** 双语内容（{ zh, en } 或一段文字）取指定语言，没有时用另一种 */
const tx = (v, lang) => (v == null ? '' : typeof v === 'string' ? v : v[lang] || v[lang === 'en' ? 'zh' : 'en'] || '');

module.exports = { J, tidy, clip, oneLine, flat, bare, hasCjk, escapeRe, dateTime, fileStamp, safeName, uniquePath, fmtBytes, tx };
