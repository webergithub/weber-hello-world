import React from 'react';
import { api } from '../lib/api';
import { fmtTime } from '../lib/format';
import { WaitTip, firstWait } from './waits';

// 相同内容的任务默认显示上次的结果（v3.39）：执行前先 findLast(类型, 输入)，有就直接显示，并在结果上方放 <LastBar />；
// 只有点“↻ 重新执行”才真正再做一遍。类型与“相同内容”的判断见 electron/core/lastrun.js。
/** → { at, changed, data } 或 null */
export const findLast = (kind, input) => api.lastRun(kind, input).catch(() => null);

export function LastBar({ r, onRerun, waits, disabled, children }) {
  if (!r) return null;
  const w = firstWait(waits);
  return (
    <div className="last-bar" role="status">
      <span className="last-t">🕘 上次结果 · {fmtTime(r.at)}</span>
      {r.changed && <span className="tag warn">资料已更新</span>}
      {children}
      <span className="spacer" />
      <WaitTip w={w} />
      <button className="btn small" data-rerun disabled={!!w || !!disabled} onClick={onRerun}>↻ 重新执行</button>
    </div>
  );
}
