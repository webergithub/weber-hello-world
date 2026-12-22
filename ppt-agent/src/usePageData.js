import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, on, quietly } from './api';
import { memGet, cacheGet, cacheSet, cachePatch } from './pageCache';

// v3.34 每个页面的加载规则：① 框架与固定文字立即显示；② 清单与数字先显示上次保存的；
// ③ 上次读取很快（≤ LIGHT 毫秒）的在后台自动更新，读取较慢的只检查“有没有更新”，由用户点“↻ 刷新”重新读取；
// ④ 从没保存过的才等主进程。页面右上角的 RefreshBar 刷新当前页面登记的全部数据。
const LIGHT = 400;

// ---------- 当前页面登记的数据（RefreshBar 用） ----------
const regs = new Map(); // id → { at, stale, busy, refresh }
let seq = 0, snap = { n: 0, at: null, stale: false, busy: false };
const subs = new Set();
const emit = () => {
  const l = [...regs.values()];
  const ats = l.map((x) => x.at).filter(Boolean);
  const next = { n: l.length, at: ats.length ? Math.min(...ats) : null, stale: l.some((x) => x.stale), busy: l.some((x) => x.busy) };
  if (next.n === snap.n && next.at === snap.at && next.stale === snap.stale && next.busy === snap.busy) return;
  snap = next;
  for (const f of subs) f();
};
export const usePageStatus = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => snap);
export const refreshPage = () => Promise.allSettled([...regs.values()].map((x) => x.refresh()));

/** 把一份数据登记到当前页面的“↻ 刷新”；不用 usePageData 的数据（如导出篮）也可以单独登记 */
export function usePageRefresh(refresh, { at = null, stale = false, busy = false, on: enabled = true } = {}) {
  const id = useRef(0); if (!id.current) id.current = ++seq;
  const fn = useRef(refresh); fn.current = refresh;
  useEffect(() => { if (!enabled) { regs.delete(id.current); emit(); return; } regs.set(id.current, { at, stale, busy, refresh: () => fn.current() }); emit(); }, [at, stale, busy, enabled]);
  useEffect(() => () => { regs.delete(id.current); emit(); }, []);
}

/**
 * key：数据的名字（含参数）；loader({ part, force })：读取数据，part(部分结果) 可在第一次加载时逐步显示。
 * deps：变化时重新读取（用户操作、解析进度）；ver = 'lib' | 'wiki'：判断“有更新”用的数据版本；
 * persist = false：不保存（如带关键字的查询）；light：始终在后台自动更新；once：保存过就不自动读取（服务端快照用，自己检查）；keep(v)：保存前的整理（去掉正在进行的状态）；enabled = false 时不读取。
 */
export function usePageData(key, loader, { deps = [], ver = null, light = false, once = false, staleHint = false, atHint = null, persist = true, keep = null, enabled = true, onError = null } = {}) {
  const m0 = memGet(key);
  const [st, setSt] = useState(() => ({ key, v: m0 ? m0.v : null, at: m0 ? m0.at : null, saved: !!m0, stale: false }));
  const [busy, setBusy] = useState(false);
  const cur = useRef({}); Object.assign(cur.current, { key, loader, keep, ver, onError, persist });
  const run = useRef(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const load = useCallback(async ({ force = false, quiet = false } = {}) => {
    const { key: k, loader: ld } = cur.current;
    const my = ++run.current;
    const mine = () => alive.current && my === run.current && cur.current.key === k;
    const t0 = performance.now();
    if (!quiet) setBusy(true);
    try {
      const go = () => Promise.all([ld({ force, part: (v) => { if (mine() && !memGet(k)) setSt({ key: k, v, at: null, saved: false, partial: true, stale: false }); } }), cur.current.ver ? api.dataRev().catch(() => null) : null]);
      const [v, rev] = await (quiet || memGet(k) ? quietly(go) : go()); // 页面上已有数据时只在“↻ 刷新”按钮上显示进行中
      const at = Date.now();
      const kv = cur.current.keep && cur.current.key === k ? cur.current.keep(v) : v;
      if (v !== undefined && cur.current.persist) cacheSet(k, { v: kv, at, ver: rev ? rev[cur.current.ver] : '', ms: Math.round(performance.now() - t0) });
      if (mine()) setSt({ key: k, v, at, saved: false, stale: false });
      return v;
    } catch (e) {
      if (mine() && !quiet && cur.current.onError) cur.current.onError(e);
      return undefined;
    } finally { if (alive.current && my === run.current) setBusy(false); }
  }, []);

  const check = useCallback(() => {
    const { key: k, ver: w } = cur.current;
    const e = memGet(k);
    if (!w || !e) return;
    api.dataRev().then((r) => { if (alive.current && cur.current.key === k) setSt((s) => (s.key === k && s.stale !== (r[w] !== e.ver) ? { ...s, stale: r[w] !== e.ver } : s)); }).catch(() => {});
  }, []);

  // 打开页面 / 换了参数：先显示保存的，再按快慢决定自动更新还是只检查
  useEffect(() => {
    if (!enabled) return undefined;
    let off = false;
    (async () => {
      const e = memGet(key) || await cacheGet(key);
      if (off) return;
      if (!e) { setSt((s) => (s.key === key ? s : { key, v: null, at: null, saved: false, stale: false })); load(); return; }
      setSt((s) => (s.key === key && s.at === e.at ? s : { key, v: e.v, at: e.at, saved: true, stale: false }));
      if (once) return;
      if (light || !ver || !(e.ms > LIGHT)) load({ quiet: true }); else check();
    })();
    return () => { off = true; };
  }, [key, enabled]);
  // 用户操作或解析进度引起的变化：直接重新读取
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } if (enabled) load({ quiet: true }); }, deps);
  useEffect(() => (ver && enabled ? on('library', () => { const e = memGet(cur.current.key); if (e && e.ms > LIGHT) check(); else load({ quiet: true }); }) : undefined), [ver, enabled]);

  const setData = useCallback((f) => setSt((s) => { const v = typeof f === 'function' ? f(s.v) : f; cachePatch(s.key, cur.current.keep ? cur.current.keep(v) : v); return { ...s, v }; }), []);
  const same = st.key === key;
  const refresh = useCallback(() => load({ force: true }), []);
  usePageRefresh(refresh, { at: atHint || (same ? st.at : null), stale: (same && st.stale) || staleHint, busy, on: enabled });
  const hit = same ? st : memGet(key) ? { v: memGet(key).v, at: memGet(key).at, saved: true } : {};
  return { data: hit.v ?? null, at: hit.at || null, saved: !!hit.saved, partial: !!hit.partial, stale: !!hit.stale, busy, refresh, reload: () => load({ quiet: true }), setData };
}
