// PanelGrid —— 可复用的 2 × 2 面板工作区（desktop-app-ui-conventions 技能 reference/panorama；复制到项目中原样使用）。
// 拖动分隔线调整大小（双击复位）、拖动标题与其他面板交换、⤢ 或双击标题最大化（Esc 还原）、— 最小化到下方停靠栏，
// 布局按 id 记在 localStorage。只依赖 React；样式见 panorama.css（.pg-*）。
import React, { useEffect, useRef, useState } from 'react';

const ls = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v == null ? d : (JSON.parse(v) as T); } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

export type Panel = { key: string; title: React.ReactNode; icon?: string; actions?: React.ReactNode; body: React.ReactNode };
type Layout = { order: string[]; col: number; rowL: number; rowR: number; max: string | null; min: string[] };

export const PANEL_GRID_LABELS = {
  zh: { min: '最小化到下方', max: '最大化', restore: '还原（Esc）', dragHint: '拖动标题可与其他面板交换位置；双击最大化 / 还原', allMin: '所有面板都已最小化，点下方停靠栏恢复', chip: '恢复', restoreLayout: '❐ 还原布局', reset: '重置布局', resetHint: '恢复默认的面板位置与大小' },
  en: { min: 'Minimize to dock', max: 'Maximize', restore: 'Restore (Esc)', dragHint: 'Drag the title to swap panels; double-click to maximize / restore', allMin: 'All panels are minimized — click one in the dock below', chip: 'Restore', restoreLayout: '❐ Restore layout', reset: 'Reset layout', resetHint: 'Restore the default panel positions and sizes' },
  tr: { min: 'Alta küçült', max: 'Büyüt', restore: 'Geri yükle (Esc)', dragHint: 'Panelleri değiştirmek için başlığı sürükleyin; büyütmek / geri yüklemek için çift tıklayın', allMin: 'Tüm paneller küçültüldü — alttaki çubuktan birine tıklayın', chip: 'Geri yükle', restoreLayout: '❐ Düzeni geri yükle', reset: 'Düzeni sıfırla', resetHint: 'Varsayılan panel konumlarını ve boyutlarını geri yükle' },
  de: { min: 'Ins Dock minimieren', max: 'Maximieren', restore: 'Wiederherstellen (Esc)', dragHint: 'Titel ziehen, um Bereiche zu tauschen; Doppelklick maximiert / stellt wieder her', allMin: 'Alle Bereiche sind minimiert – unten im Dock anklicken', chip: 'Wiederherstellen', restoreLayout: '❐ Layout wiederherstellen', reset: 'Layout zurücksetzen', resetHint: 'Standardpositionen und -größen wiederherstellen' },
  fr: { min: 'Réduire dans le dock', max: 'Agrandir', restore: 'Restaurer (Échap)', dragHint: 'Glissez le titre pour échanger les panneaux ; double-clic pour agrandir / restaurer', allMin: 'Tous les panneaux sont réduits — cliquez sur l’un d’eux dans le dock', chip: 'Restaurer', restoreLayout: '❐ Restaurer la disposition', reset: 'Réinitialiser la disposition', resetHint: 'Rétablir les positions et tailles par défaut' },
  es: { min: 'Minimizar al dock', max: 'Maximizar', restore: 'Restaurar (Esc)', dragHint: 'Arrastra el título para intercambiar paneles; doble clic para maximizar / restaurar', allMin: 'Todos los paneles están minimizados: pulsa uno en el dock', chip: 'Restaurar', restoreLayout: '❐ Restaurar diseño', reset: 'Restablecer diseño', resetHint: 'Restablecer posiciones y tamaños predeterminados' },
};
export type PanelGridLabels = typeof PANEL_GRID_LABELS.zh;
export const panelGridLabels = (lang?: string): PanelGridLabels => (PANEL_GRID_LABELS as Record<string, PanelGridLabels>)[lang || 'zh'] || PANEL_GRID_LABELS.en;

export function PanelGrid({ id, panels, initial, labels = PANEL_GRID_LABELS.zh }: { id: string; panels: Panel[]; initial?: Partial<Layout>; labels?: PanelGridLabels }) {
  const L = labels;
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
          onDoubleClick={() => set({ max: isMax ? null : k })} title={L.dragHint}>
          <span className="pg-title">{p.icon} {p.title}</span><span className="pg-grow" />{p.actions}
          <button className="pg-btn" title={L.min} onClick={() => toggleMin(k)}>—</button>
          <button className="pg-btn" title={isMax ? L.restore : L.max} onClick={() => set({ max: isMax ? null : k })}>{isMax ? '❐' : '⤢'}</button>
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
          {!left.length && !right.length && <div className="pg-empty">{L.allMin}</div>}
        </>}
      </div>
      {(lay.min.length > 0 || lay.max) && (
        <div className="pg-dock">
          {lay.min.map((k) => <button key={k} className="pg-chip" onClick={() => toggleMin(k)} title={L.chip}>{byKey[k].icon} {byKey[k].title}</button>)}
          <span className="pg-grow" />
          {lay.max && <button className="pg-dbtn" onClick={() => set({ max: null })}>{L.restoreLayout}</button>}
          <button className="pg-dbtn ghost" onClick={() => setLay(def)} title={L.resetHint}>{L.reset}</button>
        </div>
      )}
    </div>
  );
}
