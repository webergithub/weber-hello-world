import React from 'react';
import { fmtTime } from '../lib/format';
import { usePageStatus, refreshPage } from '../lib/usePageData';

/** 每个页面右上角统一的“更新于 …　有更新　↻ 刷新”（v3.34）：重新读取这个页面的全部清单与数字 */
export default function RefreshBar({ onRefresh = null, label = '更新于', compact = false }) {
  const s = usePageStatus();
  const [wait, setWait] = React.useState(false);
  const go = async () => { setWait(true); try { await Promise.all([refreshPage(), onRefresh && onRefresh()]); } finally { setWait(false); } };
  const busy = wait || s.busy;
  return (
    <span className="snap-bar page-refresh">
      {s.at && !compact ? <span className="muted small">{label} {fmtTime(s.at)}</span> : null}
      {s.stale && !busy && <span className="snap-new">有更新</span>}
      <button className={`btn small${s.stale && !busy ? ' primary' : ''}`} data-refresh title={compact && s.at ? `${label} ${fmtTime(s.at)}` : undefined} disabled={busy} onClick={go}>{busy ? <><span className="spin" /> 刷新中</> : '↻ 刷新'}</button>
    </span>
  );
}
