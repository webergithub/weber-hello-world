import React from 'react';

/** 分块加载进度条（v3.25）：加载中显示“已加载 n / 总数”，超过 5 秒显示批次与预计剩余时间；加载完不显示 */
export default function LoadLine({ p, what = '数据' }) {
  if (!p || !p.loading) return null;
  const pct = p.total ? Math.round((p.loaded / p.total) * 100) : 0;
  const s = (ms) => (ms >= 60000 ? `${Math.floor(ms / 60000)} 分 ${Math.round((ms % 60000) / 1000)} 秒` : `${Math.max(1, Math.round(ms / 1000))} 秒`);
  return (
    <div className="load-line" role="status">
      <span className="spin" />
      <span>正在加载{what}{p.total ? `：${p.loaded.toLocaleString()} / ${p.total.toLocaleString()}` : '…'}</span>
      {p.total > 0 && <span className="load-bar"><i style={{ width: `${pct}%` }} /></span>}
      {p.slow && <span className="muted small">分批加载第 {p.batches} 批 · 已用 {s(p.elapsed)}{p.eta ? ` · 剩余约 ${s(p.eta)}` : ''}</span>}
    </div>
  );
}
