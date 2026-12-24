import React, { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../app/ctx';

// 复制与文字选择（v3.37）：复制走主进程剪贴板；正在选文字时不滚动、不折叠、不替换选中的那段内容

/** 当前是否在 el 内选中了文字 */
export function selIn(el) {
  const s = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null;
  return !!(el && s && !s.isCollapsed && s.rangeCount && s.getRangeAt(0).intersectsNode(el) && String(s).trim());
}
/** 点标题展开 / 折叠：刚用鼠标选中了其中的文字时不算点击 */
export const toggleUnlessSelecting = (fn) => (e) => { if (!selIn(e.currentTarget)) fn(e); };

/** 正在选 ref 内的文字时保持原值（流式输出不冲掉选区），取消选择后再更新；key 变化时立即更新 */
export function useSelHold(value, ref, key) {
  const held = useRef(value); const heldKey = useRef(key); const latest = useRef(value); const [, tick] = useState(0);
  latest.current = value;
  if (heldKey.current !== key || !selIn(ref.current)) { held.current = value; heldKey.current = key; }
  useEffect(() => {
    const f = () => { if (held.current !== latest.current && !selIn(ref.current)) tick((n) => n + 1); };
    document.addEventListener('selectionchange', f);
    return () => document.removeEventListener('selectionchange', f);
  }, []);
  return held.current;
}

/** 复制按钮：text 可以是文字或返回文字（可异步）的函数 */
export function CopyBtn({ text, title = '复制', label = '', className = 'icon-btn', cat = 'LLMWiki' }) {
  const app = useApp();
  const [ok, setOk] = useState(false);
  const go = async (e) => {
    e.stopPropagation();
    try { const t = await (typeof text === 'function' ? text() : text); await api.clipWrite(t || ''); setOk(true); setTimeout(() => setOk(false), 1500); } catch (err) { app.toast(`复制失败：${err.message}`, 'error', { cat }); }
  };
  return <button className={`${className} copy-btn`} title={title} onClick={go}>{ok ? '✔' : '📋'}{label ? ` ${label}` : ''}</button>;
}

/** 运行中的用时（不算暂停的时间） */
export const activeMs = (j, now = Date.now()) => Math.max(0, (j.pausedAt || now) - j.started - (j.pausedMs || 0));

/** ⏸ 暂停 / ▶ 继续 + ⏹ 中止：问答与工作模式共用 */
export function RunCtl({ job, onPause, onResume, onStop }) {
  return (
    <span className="run-ctl">
      {job.paused ? <button className="btn small primary" disabled={job.cancelling} onClick={onResume}>▶ 继续</button> : <button className="btn small" disabled={job.cancelling} onClick={onPause}>⏸ 暂停</button>}
      <button className="btn small danger" disabled={job.cancelling} onClick={onStop}>{job.cancelling ? '正在中止…' : '⏹ 中止'}</button>
    </span>
  );
}
