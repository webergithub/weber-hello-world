// 频繁更新的数据（v3.23）：运行日志（每 400ms 一批）、解析进度（每 120ms 一批）、任务实时状态。
// 不放进 App 的上下文（否则每一批更新都会让所有页面重新渲染），只有用到它们的组件订阅。
import { useSyncExternalStore } from 'react';
import { api } from './api';

const makeStore = (init) => {
  let value = init;
  const subs = new Set();
  return {
    get: () => value,
    set: (v) => { value = typeof v === 'function' ? v(value) : v; for (const f of subs) f(); },
    subscribe: (f) => { subs.add(f); return () => subs.delete(f); },
  };
};

// 运行日志：最多保留 20000 行（超过后只留最近 15000 行）
export const logStore = makeStore([]);
let logPending = [];
let logTimer = null;
export const appendLog = (lines) => {
  logPending = logPending.concat(lines);
  if (logTimer) return;
  // 合并到下一帧再更新（日志多时不逐批渲染）
  logTimer = setTimeout(() => { logTimer = null; const add = logPending; logPending = []; logStore.set((l) => (l.length > 20000 ? l.slice(-15000) : l).concat(add)); }, 300);
};
export const reloadLogs = () => api.logTail(5000).then((l) => logStore.set(l));
export const useLogLines = () => useSyncExternalStore(logStore.subscribe, logStore.get);

// 解析进度与任务实时状态（解析动态、任务概览、解析历史用）
export const liveStore = makeStore({ progress: {}, liveTasks: {} });
export const useLive = () => useSyncExternalStore(liveStore.subscribe, liveStore.get);
