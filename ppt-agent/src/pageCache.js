// v3.34 页面数据的本机缓存：打开页面时先显示上次保存的清单与数字，不等主进程。
// 内存（回到页面时立即有）→ IndexedDB（重新启动后几十毫秒内有）→ 都没有时才等主进程。
// 按数据目录区分（换数据目录不会显示另一个目录的数据）；最多保留 KEEP 份，超过 60 天没用的清掉。
const DB = 'ppta-pages', STORE = 'p';
const KEEP = 120, MAX_AGE = 60 * 864e5;
const prefix = `${(window.ppta && window.ppta.dataKey) || ''}|`;
const mem = new Map(); // key → { v, at, ver, ms }

let dbp = null;
const open = () => {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => { const s = r.result.createObjectStore(STORE, { keyPath: 'k' }); s.createIndex('at', 'at'); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    dbp.then((db) => { setTimeout(() => prune(db), 20000); }).catch(() => {});
  }
  return dbp;
};
const prune = (db) => {
  try {
    const st = db.transaction(STORE, 'readwrite').objectStore(STORE);
    let n = 0;
    st.index('at').openKeyCursor(null, 'prev').onsuccess = (e) => { const c = e.target.result; if (!c) return; n++; if (n > KEEP || Date.now() - c.key > MAX_AGE) st.delete(c.primaryKey); c.continue(); };
  } catch { /* 清理失败不影响使用 */ }
};

export const memGet = (key) => mem.get(key) || null;
export async function cacheGet(key) {
  if (mem.has(key)) return mem.get(key);
  try {
    const db = await open();
    const e = await new Promise((res, rej) => { const r = db.transaction(STORE).objectStore(STORE).get(prefix + key); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    if (e && !mem.has(key)) mem.set(key, { v: e.v, at: e.at, ver: e.ver, ms: e.ms });
    return mem.get(key) || null;
  } catch { return null; }
}
const pending = new Map();
let timer = null;
const flush = async () => {
  timer = null;
  const list = [...pending]; pending.clear();
  let db; try { db = await open(); } catch { return; }
  for (const [k, e] of list) { try { db.transaction(STORE, 'readwrite').objectStore(STORE).put({ k: prefix + k, ...e }); } catch { /* 不能保存的数据（含函数等）只留在内存 */ } }
};
const idle = (f) => (window.requestIdleCallback ? window.requestIdleCallback(f, { timeout: 3000 }) : setTimeout(f, 200));
export function cacheSet(key, entry) {
  mem.set(key, entry);
  pending.set(key, entry);
  if (!timer) timer = idle(flush); // 空闲时再写盘，不影响操作
}
/** 界面上改动了数据（如删掉一行）：只改内容，不改保存时间 */
export function cachePatch(key, v) { const e = mem.get(key); if (e) cacheSet(key, { ...e, v }); }
