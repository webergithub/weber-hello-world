import React, { useState } from 'react';
import { readJson, saveJson } from '../lib/store';

// 已关闭的提示栏（v3.9.1）：按 id 记在本机，id 中带上数量 / 状态，情况变化（如重新解析后数量不同）时会重新显示
const KEY = 'ppta.dismissed';
const read = () => readJson(KEY, {});
export const isDismissed = (id) => !!(id && read()[id]);
const dismissNotice = (id) => { const m = read(); m[id] = Date.now(); const keys = Object.keys(m); if (keys.length > 2000) for (const k of keys.sort((a, b) => m[a] - m[b]).slice(0, keys.length - 2000)) delete m[k]; saveJson(KEY, m); };
export const restoreNotices = () => saveJson(KEY, null);
export const dismissedCount = () => Object.keys(read()).length;

/** 可关闭的提示栏：右侧 ✕ 关闭；id 为空时不可关闭 */
export default function Notice({ id, kind = '', className = '', style, children }) {
  const [hidden, setHidden] = useState(() => isDismissed(id));
  if (hidden) return null;
  return (
    <div className={`notice ${kind} ${id ? 'closable' : ''} ${className}`} style={style}>
      {children}
      {id && <button className="notice-x" title="关闭此提示" onClick={() => { dismissNotice(id); setHidden(true); }}>✕</button>}
    </div>
  );
}
