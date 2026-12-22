// v3.25 界面加载（UI 规范：0.5 秒内出框架、1 秒内出上次的数字、数据分块逐步加载、超过 5 秒分批显示进度）：
// “上次的数字”= 各页面 / 侧栏最近一次算出的小数字（统计卡片、计数、任务列表），存在 localStorage（ppta.lastNums），
// 打开页面时先显示它们（标记为“上次”），真实数据到达后替换并记住。只存小数据（数字、短列表），不存大列表。
import { useEffect, useRef, useState } from 'react';

const OLD_KEY = 'ppta.lastNums';
const KEY = `${OLD_KEY}${window.ppta && window.ppta.dataKey ? `.${window.ppta.dataKey}` : ''}`; // v3.34：按数据目录区分
let cache = null;
const load = () => { if (cache) return cache; try { cache = JSON.parse(localStorage.getItem(KEY) || localStorage.getItem(OLD_KEY) || '{}') || {}; } catch { cache = {}; } return cache; };
let timer = null;
const flush = () => { timer = null; try { localStorage.setItem(KEY, JSON.stringify(cache)); if (KEY !== OLD_KEY) localStorage.removeItem(OLD_KEY); } catch { /* 存不下时忽略 */ } };

export function recall(key, dflt = null) { const v = load()[key]; return v === undefined ? dflt : v.v; }
export function recallAt(key) { const v = load()[key]; return v ? v.at : null; }
export function remember(key, value) {
  load();
  const s = JSON.stringify(value);
  if (s && s.length > 200000) return; // 只存小数据
  if (cache[key] && JSON.stringify(cache[key].v) === s) return;
  cache[key] = { v: value, at: Date.now() };
  if (!timer) timer = setTimeout(flush, 400);
}

/**
 * 分块加载的进度：start() 开始计时；update({ loaded, total, done }) 每收到一块调用。
 * 返回 { loading, loaded, total, slow（超过 5 秒）, elapsed, eta }，供 LoadLine 显示。
 */
export function useLoadProgress() {
  const [st, setSt] = useState({ loading: false, loaded: 0, total: 0, t0: 0, batches: 0 });
  const [now, setNow] = useState(Date.now());
  const ref = useRef(st); ref.current = st;
  useEffect(() => { if (!st.loading) return undefined; const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t); }, [st.loading]);
  const start = () => setSt({ loading: true, loaded: 0, total: 0, t0: Date.now(), batches: 0 });
  const update = ({ loaded, total, done }) => setSt((s) => ({ ...s, loaded, total, batches: s.batches + 1, loading: !done }));
  const stop = () => setSt((s) => ({ ...s, loading: false }));
  const elapsed = st.loading ? now - st.t0 : 0;
  const eta = st.loading && st.loaded && st.total > st.loaded ? Math.round(elapsed / st.loaded * (st.total - st.loaded)) : null;
  return { ...st, elapsed, slow: elapsed > 5000, eta, start, update, stop };
}
