import React from 'react';
import { fmtTime } from '../api';

/** 统计时间 + “有更新”标记 + “↻ 刷新”（v3.24 统计快照） */
export default function SnapBar({ info, busy, onRefresh, compact = false }) {
  const stale = info && info.has !== false && info.fresh === false;
  return (
    <span className={`snap-bar${compact ? ' compact' : ''}`}>
      {!compact && info && info.at ? <span className="muted small" title={info.ms != null ? `上次统计用时 ${(info.ms / 1000).toFixed(1)} 秒` : ''}>统计于 {fmtTime(info.at)}</span> : null}
      {stale && <span className="snap-new" title="数据有变化，点“刷新”重新统计">有更新</span>}
      <button className={`btn ${compact ? 'tiny ghost' : 'small'}${stale ? ' primary' : ''}`} disabled={busy} onClick={onRefresh} title={compact && info && info.at ? `统计于 ${fmtTime(info.at)}` : ''}>{busy ? '统计中…' : compact ? '↻' : '↻ 刷新'}</button>
    </span>
  );
}
