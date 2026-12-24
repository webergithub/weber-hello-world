import { useEffect, useState } from 'react';

// 定位（v3.39 全局搜索）：打开页面 → 依次点开页签 → 高亮目标。目标 = { view, click?: [按钮文字], find?: 页面文字, row?: { table, key }, hit?: 高亮首个命中的关键词 }
// 列表行由 DataTable 自己处理（清除筛选、分批显示到那一行、滚动、高亮）：见 useRowTarget。

let row = null;
const subs = new Set();
/** DataTable 用：当前要定位的行（table 与自己的 id 相同时处理）；处理完调用 done() */
export function useRowTarget(table) {
  const [, bump] = useState(0);
  useEffect(() => { const f = () => bump((n) => n + 1); subs.add(f); return () => subs.delete(f); }, []);
  return row && row.table === table ? row : null;
}
export const rowDone = (r) => { if (row === r) { row = null; r.ok = true; } };
const setRow = (r) => { row = r; for (const f of subs) f(); };

const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 目标可能在页面中，也可能在点开的弹窗里（最上层优先）
const roots = () => [...[...document.querySelectorAll('.overlay')].reverse(), document.querySelector('main.main')].filter(Boolean);

/** 高亮：用属性而不是 class（重新渲染时 class 会被覆盖） */
export function flash(el) {
  if (!el) return;
  document.querySelectorAll('[data-flash]').forEach((x) => x.removeAttribute('data-flash'));
  el.setAttribute('data-flash', '1');
  setTimeout(() => el.removeAttribute('data-flash'), 3200);
}

/** 含有文字的最小可见元素：正文、占位文字、提示、下拉选项；标题 / 按钮 / 标签整体高亮 */
function findText(text, box) {
  const t = norm(text);
  if (!t) return null;
  for (const root of box ? [box] : roots()) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let part = null;
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const el = n.parentElement;
      if (!el || el.closest('.page-help-pop, script, style')) continue;
      const own = norm(n.nodeValue);
      if (own.includes(t) && visible(el)) return el.closest('button, label, h2, h3, h4, th, option') || el;
      if (!part && own && t.includes(own) && own.length > 1 && visible(el) && norm(el.parentElement.textContent).includes(t) && norm(el.parentElement.textContent).length < t.length + 40) part = el.parentElement;
    }
    if (part) return part;
    const at = [...root.querySelectorAll('[placeholder], [title]')].find((el) => (norm(el.placeholder).includes(t) || norm(el.title).includes(t)) && visible(el));
    if (at) return at;
  }
  return null;
}
const clickable = (text) => { const t = norm(text); for (const root of roots()) { const el = [...root.querySelectorAll('button')].find((b) => norm(b.textContent).includes(t) && visible(b)); if (el) return el; } return null; };

let run = 0;
/** 定位到目标；返回是否找到；被新的定位取代时返回 null（不高亮、不提示）。q = 搜索的关键词（target.hit 时高亮正文中的第一处） */
export async function locate(target, app, q = '') {
  const no = ++run;
  const live = () => no === run;
  const until = async (fn, ms) => { for (const end = Date.now() + ms; live() && Date.now() < end; await sleep(60)) { const v = fn(); if (v) return v; } return null; };
  if (target.view) app.go({ ...target.view, at: Date.now() });
  if (target.flash) { const el = await until(() => { const x = document.querySelector(target.flash); return x && visible(x) ? x : null; }, 2000); if (!live()) return null; flash(el); return !!el; }
  await sleep(80);
  const rt = target.row ? { ...target.row } : null;
  if (rt) setRow(rt); // 列表出现时自己定位
  for (const c of target.click || []) {
    const b = await until(() => clickable(c), 6000);
    if (!b) break;
    if (!b.disabled && !/(^| )(on|primary)( |$)/.test(b.className)) b.click();
    await sleep(60);
  }
  if (!live()) return null;
  const inSec = () => (target.view && target.view.type === 'settings' ? document.querySelector(`[data-sec="${target.view.focus}"]`) : null);
  if (rt) { const ok = await until(() => rt.ok, 9000); if (!ok && row === rt) row = null; return live() ? !!ok : null; }
  const text = target.hit ? q.trim().split(/\s+/)[0] : target.find;
  if (!text) return true;
  const el = await until(() => findText(text, inSec() || (target.view && target.view.type === 'settings' ? document.createElement('i') : null)), target.hit ? 4000 : 6000);
  if (!live()) return null;
  if (!el && target.hit) return true;
  // 要有数据才出现的设置（如还没加入文件时的处理选项）：高亮所在页面的标题
  if (!el) { flash(document.querySelector('main.main .vh-title')); return false; }
  flash(el);
  // 上方内容读取完后位置会变：用户没有滚动、点击之前保持在可见区域中间
  let moved = false;
  const off = () => { moved = true; };
  window.addEventListener('wheel', off, { once: true, capture: true }); window.addEventListener('mousedown', off, { once: true, capture: true });
  for (const ms of [0, 250, 500, 900]) { await sleep(ms); if (moved || !live()) break; if (el.isConnected) el.scrollIntoView({ block: 'center' }); }
  window.removeEventListener('wheel', off, true); window.removeEventListener('mousedown', off, true);
  return true;
}
