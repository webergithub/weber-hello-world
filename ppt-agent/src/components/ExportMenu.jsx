import React, { useEffect, useRef, useState } from 'react';
import { WaitTip } from '../waits';

// 共用导出菜单（全景图、架构图）：items = [[格式, 名称, 扩展名], …]
/** 导出菜单：按视口定位（不会被容器裁掉），点外面 / 滚动 / 改变窗口大小时关闭 */
export default function ExportMenu({ disabled, waits = null, onExport, items, label = '⇩ 导出 ▾', className = '' }) {
  const [pos, setPos] = useState(null);
  const btn = useRef(null);
  const pop = useRef(null);
  useEffect(() => {
    if (!pos) return undefined;
    const close = (e) => { if (e && e.type === 'mousedown' && ((pop.current && pop.current.contains(e.target)) || (btn.current && btn.current.contains(e.target)))) return; setPos(null); };
    window.addEventListener('mousedown', close); window.addEventListener('resize', close); window.addEventListener('scroll', close, true);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('resize', close); window.removeEventListener('scroll', close, true); };
  }, [pos]);
  const toggle = () => {
    if (pos) { setPos(null); return; }
    const r = btn.current.getBoundingClientRect();
    const h = items.length * 34 + 12, w = 160;
    const top = r.bottom + 4 + h > window.innerHeight ? Math.max(8, r.top - 4 - h) : r.bottom + 4;
    setPos({ top, left: Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)) });
  };
  return (
    <>
      <WaitTip w={waits} />
      <button ref={btn} className={`btn pano-exp-btn ${className} ${pos ? 'on' : ''}`} disabled={disabled} onClick={toggle}>{label}</button>
      {pos && (
        <div ref={pop} className="pano-exp-pop" style={{ top: pos.top, left: pos.left }}>
          {items.map(([f, name, ext]) => <button key={f} className="pano-exp-item" onClick={() => { setPos(null); onExport(f, name, ext); }}>{name}<span className="muted small">.{ext}</span></button>)}
        </div>
      )}
    </>
  );
}

