import React, { useSyncExternalStore } from 'react';
import { api, on } from '../lib/api';
import { useApp } from '../app/ctx';

// 下一步按钮等待异步动作（v3.39）：按钮依赖的动作没做完时不能点，旁边显示正在等什么（进度、查看），做完自动恢复。
// 等待项 = null | { text, done, total, paused, view }；一个按钮可以给多个，显示第一个没完成的。

const store = (init) => {
  let v = init; const subs = new Set();
  return { get: () => v, set: (x) => { v = x; for (const f of subs) f(); }, sub: (f) => { subs.add(f); return () => subs.delete(f); } };
};

// ---------- 界面发起的动作：按 scope 登记，离开页面再回来仍然知道没做完 ----------
const pend = store([]);
let seq = 0;
/** 登记一个正在进行的动作：pending('mdexport.add', '正在读取文件', promise 或 () => promise)，返回同一个 promise */
export function pending(scope, text, p) {
  const id = ++seq;
  pend.set([...pend.get(), { id, scope, text }]);
  return Promise.resolve().then(() => (typeof p === 'function' ? p() : p)).finally(() => pend.set(pend.get().filter((x) => x.id !== id)));
}
/** 某个 scope 中没做完的动作（等待项）；没有时为 null */
export function usePending(...scopes) { return useSyncExternalStore(pend.sub, pend.get).find((x) => scopes.includes(x.scope)) || null; }

// ---------- 主进程任务中心的任务 ----------
const jobs = store([]);
let wired = false;
const wire = () => {
  if (wired) return; wired = true;
  on('jobs', (d) => { if (d.live) jobs.set(d.live); });
  api.jobsList().then((r) => { if (!jobs.get().length) jobs.set(r.rows.filter((x) => ['running', 'queued', 'pausing', 'paused', 'stopping'].includes(x.status) && x.kind !== 'parse' && x.kind !== 'summary')); }).catch(() => {});
};
export const JOBS_VIEW = { type: 'logs', tab: 'jobs' };
export const jobWait = (j, text) => j && { text: text || `正在进行：${j.kindLabel}`, done: j.done, total: j.total, paused: j.status === 'paused', view: JOBS_VIEW };
/** 正在进行的后台任务（不含解析任务与总结队列，它们有自己的状态） */
export function useJobs() { wire(); return useSyncExternalStore(jobs.sub, jobs.get); }

export const firstWait = (list) => (Array.isArray(list) ? list : [list]).find(Boolean) || null;

/** 按钮旁的提示：⏳ 正在…（n / m） 查看 */
export function WaitTip({ w: list }) {
  const app = useApp();
  const w = firstWait(list);
  if (!w) return null;
  const n = w.total > 0 ? `${Math.floor(w.done || 0)} / ${w.total}` : '';
  const t = `${w.paused ? '已暂停：' : ''}${w.text}${n ? ` ${n}` : ''}`;
  return (
    <span className={`wait-tip ${w.paused ? 'paused' : ''}`} role="status" title={t}>
      {w.paused ? <span>⏸</span> : <span className="spin" />}<span className="wait-tip-t">{t}</span>
      {w.view && <span className="link" onClick={() => app.go(w.view)}>查看</span>}
    </span>
  );
}

/** 依赖异步动作的按钮：没做完时禁用并在旁边提示；before = 提示放在按钮左侧（按钮靠右时用） */
export function WaitBtn({ waits, disabled, before = false, children, ...rest }) {
  const w = firstWait(waits);
  const tip = w && <WaitTip w={w} />;
  return <span className="wait-btn">{before && tip}<button {...rest} disabled={!!w || !!disabled}>{children}</button>{!before && tip}</span>;
}
