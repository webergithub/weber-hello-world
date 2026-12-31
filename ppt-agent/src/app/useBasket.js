import { useEffect, useMemo, useRef } from 'react';
import { fmtDate } from '../lib/format';
import { useJson } from '../lib/store';

/**
 * 导出篮：items = 页面 id（按导出顺序）；meta = { groups: [{ id, name, at, auto }], cur, items: { 页面 id: { at, g } } } 是归类（v3.24）。
 * 新加入的页面归到 meta.cur（“加入到”选的归类），没有选时按加入日期自动归类。都记在本机。
 */
export function useBasket(toast) {
  const [items, setItems] = useJson('ppta.basket', []);
  const [saved, setMeta] = useJson('ppta.basketMeta', null);
  const meta = saved && Array.isArray(saved.groups) && saved.items ? saved : EMPTY;
  const now = useRef({}); // 最新的值：连续加入几次时不依赖重新渲染
  now.current = { items, meta };
  const put = (n) => { if (n.items) { now.current.items = n.items; setItems(n.items); } if (n.meta) { now.current.meta = n.meta; setMeta(n.meta); } };

  // 移出导出篮的页面不再保留归类记录（空的自动日期归类一并去掉）
  useEffect(() => {
    const keep = new Set(items.map(String));
    const stale = Object.keys(meta.items).filter((k) => !keep.has(k));
    if (!stale.length) return;
    const left = { ...meta.items }; for (const k of stale) delete left[k];
    const used = new Set(Object.values(left).map((x) => x.g));
    put({ meta: { ...meta, items: left, groups: meta.groups.filter((g) => !g.auto || used.has(g.id) || g.id === meta.cur) } });
  }, [items]);

  return useMemo(() => {
    const M = (f) => put({ meta: { ...now.current.meta, ...f(now.current.meta) } });
    const L = (f) => put({ items: f(now.current.items) });
    const exchange = (l, i, j) => { if (i < 0 || j < 0 || i >= l.length || j >= l.length) return l; const n = [...l]; [n[i], n[j]] = [n[j], n[i]]; return n; };
    return {
      items, meta,
      add: (ids) => {
        const { items: old, meta: m } = now.current; const t = Date.now();
        const add = [...new Set(ids)].filter((x) => !old.includes(x));
        const fresh = ids.filter((x) => !old.includes(x) || !m.items[x]); // 已在导出篮但没有归类记录的页面也记入当前归类
        let { groups } = m; let gid = groups.some((g) => g.id === m.cur) ? m.cur : null; const cur = gid;
        if (!gid) { gid = `d-${fmtDate(t)}`; if (!groups.some((g) => g.id === gid)) groups = [...groups, { id: gid, name: fmtDate(t), at: t, auto: true }]; }
        put({ items: [...old, ...add], meta: { groups, cur, items: { ...m.items, ...Object.fromEntries(fresh.map((id) => [id, { at: t, g: gid }])) } } });
        toast(`已加入导出篮：${add.length} 页（共 ${old.length + add.length} 页）`);
      },
      remove: (id) => L((l) => l.filter((x) => x !== id)),
      move: (i, d) => L((l) => exchange(l, i, i + d)),
      swap: (a, b) => L((l) => exchange(l, l.indexOf(a), l.indexOf(b))),
      clear: () => L(() => []),
      setCur: (gid) => M(() => ({ cur: gid || null })),
      newGroup: (name) => { const id = `c-${Date.now().toString(36)}`; M((m) => ({ groups: [...m.groups, { id, name: String(name || '').trim() || fmtDate(Date.now()), at: Date.now() }] })); return id; },
      renameGroup: (gid, name) => M((m) => ({ groups: m.groups.map((g) => (g.id === gid ? { ...g, name: String(name || '').trim() || g.name, auto: false } : g)) })),
      dropGroup: (gid) => M((m) => ({ groups: m.groups.filter((g) => g.id !== gid), cur: m.cur === gid ? null : m.cur })),
      assign: (ids, gid) => M((m) => ({ items: { ...m.items, ...Object.fromEntries(ids.map((id) => [id, { at: (m.items[id] && m.items[id].at) || null, g: gid }])) } })),
    };
  }, [items, meta]);
}
const EMPTY = { groups: [], cur: null, items: {} };
