// A 2 × 2 panel workspace (UI conventions: detail views with several panels): drag the splitters to resize, drag a
// title bar onto another panel to swap them, ⤢ or double-click a title to maximise, — to minimise into the bottom
// dock; the layout is remembered per page.
import React, { useEffect, useRef, useState } from 'react';
import { ls } from '../lib/format';

export type Panel = { key: string; title: React.ReactNode; icon?: string; actions?: React.ReactNode; body: React.ReactNode };
type Layout = { order: string[]; col: number; rowL: number; rowR: number; max: string | null; min: string[] };

export function PanelGrid({ id, panels, initial }: { id: string; panels: Panel[]; initial?: Partial<Layout> }) {
  const keys = panels.map((p) => p.key);
  const def: Layout = { order: keys, col: 58, rowL: 66, rowR: 50, max: null, min: [], ...initial };
  const [lay, setLay] = useState<Layout>(() => { const v = ls.get(`panels.${id}`, def) as Layout; return v.order?.length === keys.length && v.order.every((k) => keys.includes(k)) ? { ...def, ...v } : def; });
  useEffect(() => { ls.set(`panels.${id}`, lay); }, [id, lay]);
  const box = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const byKey = Object.fromEntries(panels.map((p) => [p.key, p]));
  const set = (p: Partial<Layout>) => setLay((l) => ({ ...l, ...p }));
  useEffect(() => { const h = (e: KeyboardEvent) => { if (e.key === 'Escape' && lay.max) set({ max: null }); }; document.addEventListener('keydown', h); return () => document.removeEventListener('keydown', h); });

  const startSplit = (kind: 'col' | 'rowL' | 'rowR') => (e: React.MouseEvent) => {
    e.preventDefault(); const r = box.current!.getBoundingClientRect();
    const move = (ev: MouseEvent) => {
      const v = kind === 'col' ? ((ev.clientX - r.left) / r.width) * 100 : ((ev.clientY - r.top) / r.height) * 100;
      set({ [kind]: Math.max(20, Math.min(80, v)) } as any);
    };
    const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); };
    document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
  };
  const swap = (a: string, b: string) => { if (a === b) return; const o = [...lay.order]; const i = o.indexOf(a); const j = o.indexOf(b); [o[i], o[j]] = [o[j], o[i]]; set({ order: o }); };
  const toggleMin = (k: string) => set({ min: lay.min.includes(k) ? lay.min.filter((x) => x !== k) : [...lay.min, k], max: lay.max === k ? null : lay.max });

  const frame = (k: string) => {
    const p = byKey[k]; const isMax = lay.max === k;
    return (
      <section key={k} className={`pg-panel ${drag && drag !== k ? 'drop-ok' : ''}`}
        onDragOver={(e) => { if (drag && drag !== k) e.preventDefault(); }} onDrop={(e) => { e.preventDefault(); if (drag) swap(drag, k); setDrag(null); }}>
        <header className="pg-head" draggable onDragStart={(e) => { setDrag(k); e.dataTransfer.effectAllowed = 'move'; }} onDragEnd={() => setDrag(null)}
          onDoubleClick={() => set({ max: isMax ? null : k })} title="拖动标题可与其他面板交换位置；双击最大化 / 还原">
          <span className="pg-title">{p.icon} {p.title}</span><span className="grow" />{p.actions}
          <button className="pg-btn" title="最小化到下方" onClick={() => toggleMin(k)}>—</button>
          <button className="pg-btn" title={isMax ? '还原（Esc）' : '最大化'} onClick={() => set({ max: isMax ? null : k })}>{isMax ? '❐' : '⤢'}</button>
        </header>
        <div className="pg-body">{p.body}</div>
      </section>
    );
  };
  const open = (ks: string[]) => ks.filter((k) => !lay.min.includes(k));
  const [a, b, c, d] = lay.order; const left = open([a, b]); const right = open([c, d]);
  const column = (ks: string[], row: number, kind: 'rowL' | 'rowR') => (
    ks.length === 2 ? <>
      <div style={{ height: `${row}%`, minHeight: 0, display: 'flex' }}>{frame(ks[0])}</div>
      <div className="pg-split h" onMouseDown={startSplit(kind)} onDoubleClick={() => set({ [kind]: 50 } as any)} />
      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>{frame(ks[1])}</div>
    </> : ks.length === 1 ? <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>{frame(ks[0])}</div> : null
  );
  return (
    <div className="pg-wrap">
      <div className="pg-grid" ref={box}>
        {lay.max && !lay.min.includes(lay.max) ? <div className="pg-col" style={{ width: '100%' }}>{frame(lay.max)}</div> : <>
          {left.length > 0 && <div className="pg-col" style={{ width: right.length ? `${lay.col}%` : '100%' }}>{column(left, lay.rowL, 'rowL')}</div>}
          {left.length > 0 && right.length > 0 && <div className="pg-split v" onMouseDown={startSplit('col')} onDoubleClick={() => set({ col: 58 })} />}
          {right.length > 0 && <div className="pg-col" style={{ flex: 1 }}>{column(right, lay.rowR, 'rowR')}</div>}
          {!left.length && !right.length && <div className="muted" style={{ margin: 'auto' }}>所有面板都已最小化，点下方停靠栏恢复</div>}
        </>}
      </div>
      {(lay.min.length > 0 || lay.max) && (
        <div className="pg-dock">
          {lay.min.map((k) => <button key={k} className="pg-chip" onClick={() => toggleMin(k)} title="恢复">{byKey[k].icon} {byKey[k].title}</button>)}
          <span className="grow" />
          {lay.max && <button className="btn xs" onClick={() => set({ max: null })}>❐ 还原布局</button>}
          <button className="btn xs ghost" onClick={() => setLay(def)} title="恢复默认的面板位置与大小">重置布局</button>
        </div>
      )}
    </div>
  );
}
