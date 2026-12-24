// 记在本机的界面偏好（localStorage）：读不到按默认值，存不下就算了，都不影响使用。
// 三种内容各有读 / 存 / 像 useState 一样用的写法：Json（对象、数组、数字）、Flag（开关，存 '1' / '0'）、Text（原样文字）
import { useCallback, useState } from 'react';

const get = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const put = (k, v) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* 忽略 */ } };
const none = (v) => v === null || v === undefined;

export const readJson = (k, d = null) => { try { return JSON.parse(get(k)) ?? d; } catch { return d; } };
export const saveJson = (k, v) => put(k, none(v) ? null : JSON.stringify(v));
export const readFlag = (k, d = false) => { const v = get(k); return v === null ? d : v === '1'; };
export const saveFlag = (k, v) => put(k, v ? '1' : '0');
export const readText = (k, d = '') => get(k) || d;
export const saveText = (k, v) => put(k, none(v) ? null : String(v));

const hook = (read, save) => (k, d) => {
  const [v, set] = useState(() => read(k, d));
  const change = useCallback((n) => set((cur) => { const x = typeof n === 'function' ? n(cur) : n; save(k, x); return x; }), [k]);
  return [v, change];
};
export const useJson = hook(readJson, saveJson);
export const useFlag = hook(readFlag, saveFlag);
export const useText = hook(readText, saveText);
