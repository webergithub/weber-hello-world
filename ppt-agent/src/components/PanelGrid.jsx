import React, { useCallback, useEffect, useRef, useState } from 'react';

// 四模块视图（v3.30，UI 规范“Four-panel slide views”）：像一页 PPT 一样排成 2 × 2（左列上下两个、右列上下两个）。
// 每个模块标题栏：图标 + 名称、模块自己的操作、“—”最小化到底部、“⤢”最大化（双击标题也切换；Esc 或“❐ 还原布局”还原）；
// 分隔条拖动调整大小（双击单个分隔条恢复默认）；把标题拖到另一个模块上交换位置；“↺ 重置布局”恢复默认；布局按视图记住。
const DEF = { col: 62, rowL: 62, rowR: 50 };
const keyOf = (id) => `ppta.panelgrid.${id}`;

function load(id, keys) {
  const def = { ...DEF, order: keys, min: [], max: null };
  try {
    const l = { ...def, ...JSON.parse(localStorage.getItem(keyOf(id)) || '{}') };
    if (!Array.isArray(l.order) || l.order.slice().sort().join() !== keys.slice().sort().join()) l.order = keys;
    l.min = Array.isArray(l.min) ? l.min.filter((k) => keys.includes(k)) : [];
    if (!keys.includes(l.max)) l.max = null;
    for (const k of Object.keys(DEF)) if (!(Number(l[k]) >= 12 && Number(l[k]) <= 88)) l[k] = DEF[k];
    return l;
  } catch { return def; }
}

/** 拖动分隔条：按容器尺寸换算为百分比（12%~88%） */
function drag(box, horizontal, onChange) {
  return (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = box.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const move = (ev) => {
      const pct = horizontal ? ((ev.clientX - rect.left) / rect.width) * 100 : ((ev.clientY - rect.top) / rect.height) * 100;
      onChange(Math.max(12, Math.min(88, Math.round(pct * 10) / 10)));
    };
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); document.body.classList.remove('dragging', 'drag-h', 'drag-v'); };
    document.body.classList.add('dragging', horizontal ? 'drag-h' : 'drag-v');
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
}

/**
 * panels = { key: { icon, title, actions?, body } }；keys = 默认顺序（左上、左下、右上、右下）
 */
export default function PanelGrid({ id, keys, panels }) {
  const [l, setL] = useState(() => load(id, keys));
  useEffect(() => { setL(load(id, keys)); }, [id, keys.join()]);
  const set = useCallback((fn) => setL((cur) => { const n = fn(cur); try { localStorage.setItem(keyOf(id), JSON.stringify(n)); } catch { /* ignore */ } return n; }), [id]);
  const outer = useRef(null), left = useRef(null), right = useRef(null);
  const [over, setOver] = useState(null);
  const minimized = new Set(l.min);
  const vis = (k) => !minimized.has(k);
  const maximize = (k) => set((c) => ({ ...c, max: c.max === k ? null : k, min: c.min.filter((x) => x !== k) }));
  const minimize = (k) => set((c) => ({ ...c, min: [...new Set([...c.min, k])], max: c.max === k ? null : c.max }));
  const restore = (k) => set((c) => ({ ...c, min: c.min.filter((x) => x !== k) }));
  const unmax = () => set((c) => ({ ...c, max: null }));
  const reset = () => set(() => ({ ...DEF, order: keys, min: [], max: null }));
  const swap = (a, b) => { if (!a || !b || a === b || !keys.includes(a)) return; set((c) => { const o = [...c.order]; const i = o.indexOf(a), j = o.indexOf(b); [o[i], o[j]] = [o[j], o[i]]; return { ...c, order: o }; }); };
  // Esc 还原：只在有模块最大化时监听
  useEffect(() => {
    if (!l.max) return undefined;
    const onKey = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); unmax(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [l.max]);

  const panel = (k, style) => {
    const p = panels[k];
    if (!p) return null;
    return (
      <div key={k} className={`vpanel pg-panel pg-${k}${over === k ? ' drop' : ''}`} style={style} data-panel={k}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('text/ppta-pg')) { e.preventDefault(); setOver(k); } }}
        onDragLeave={() => setOver((d) => (d === k ? null : d))}
        onDrop={(e) => { e.preventDefault(); setOver(null); swap(e.dataTransfer.getData('text/ppta-pg'), k); }}>
        <div className="vpanel-head pg-head" draggable={!l.max} onDragStart={(e) => { e.dataTransfer.setData('text/ppta-pg', k); e.dataTransfer.effectAllowed = 'move'; }}
          onDoubleClick={(e) => { if (!e.target.closest('button, input, select, .pg-actions')) maximize(k); }}>
          <span className="pg-icon">{p.icon}</span><span className="vph-title pg-title">{p.title}</span>
          <div className="spacer" />
          {p.actions ? <span className="pg-actions">{p.actions}</span> : null}
          <button className="icon-btn tiny pg-min" title="最小化" onClick={() => minimize(k)}>—</button>
          <button className="icon-btn tiny pg-max" title={l.max === k ? '还原' : '最大化'} onClick={() => maximize(k)}>{l.max === k ? '❐' : '⤢'}</button>
        </div>
        <div className="vpanel-body pg-body">{p.body}</div>
      </div>
    );
  };

  let grid;
  if (l.max) grid = <div className="pg-grid">{panel(l.max, { flex: '1 1 auto' })}</div>;
  else {
    const [a, b, c, d] = l.order;
    const column = (ref, top, bottom, ratio, keyName) => {
      const ks = [top, bottom].filter(vis);
      if (!ks.length) return null;
      return (
        <div ref={ref} className="pg-col">
          {ks.length === 2 ? <>
            {panel(top, { flex: `0 0 calc(${l[keyName]}% - 3px)` })}
            <div className="vsplit h" title="拖动调整大小，双击恢复" onMouseDown={drag(ref, false, (v) => set((x) => ({ ...x, [keyName]: v })))} onDoubleClick={() => set((x) => ({ ...x, [keyName]: DEF[keyName] }))} />
            {panel(bottom, { flex: '1 1 0' })}
          </> : panel(ks[0], { flex: '1 1 0' })}
        </div>
      );
    };
    const L = column(left, a, b, l.rowL, 'rowL');
    const R = column(right, c, d, l.rowR, 'rowR');
    grid = (
      <div ref={outer} className="pg-grid">
        {L && <div className="pg-colwrap" style={{ flex: R ? `0 0 calc(${l.col}% - 3px)` : '1 1 auto' }}>{L}</div>}
        {L && R && <div className="vsplit v" title="拖动调整大小，双击恢复" onMouseDown={drag(outer, true, (v) => set((x) => ({ ...x, col: v })))} onDoubleClick={() => set((x) => ({ ...x, col: DEF.col }))} />}
        {R && <div className="pg-colwrap" style={{ flex: '1 1 0' }}>{R}</div>}
        {!L && !R && <div className="pg-empty muted">—</div>}
      </div>
    );
  }
  const changed = l.max || l.min.length || l.order.join() !== keys.join() || Object.keys(DEF).some((k) => l[k] !== DEF[k]);
  return (
    <div className="pg-wrap">
      {grid}
      <div className="vdock pg-dock">
        {l.order.filter((k) => minimized.has(k)).map((k) => <button key={k} className="btn small pg-chip" onClick={() => restore(k)}>{panels[k].icon} {panels[k].title} ▴</button>)}
        <div className="spacer" />
        {l.max && <button className="btn small pg-unmax" onClick={unmax}>❐ 还原布局</button>}
        <button className="btn small ghost pg-reset" disabled={!changed} onClick={reset}>↺ 重置布局</button>
      </div>
    </div>
  );
}
