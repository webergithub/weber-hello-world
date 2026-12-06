// The one shared table used by every list: sort, column show/hide, Excel-style filters,
// keyword search, multi-select with Shift ranges, resizable columns, remembered settings,
// incremental rendering and context restore (filters / keyword / scroll) when coming back.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Popover, usePopover } from './ui';
import { ls } from '../lib/format';

export type ColType = 'text' | 'number' | 'date' | 'tags';
export type Col<T> = {
  key: string; title: string; width?: number; type?: ColType; hidden?: boolean; noFilter?: boolean; noSort?: boolean;
  value?: (r: T) => any; render?: (r: T) => React.ReactNode; className?: string;
  /** switch-type column: selecting rows shows batch “开 / 关” buttons for it */
  bulkToggle?: (rows: T[], on: boolean) => void | Promise<void>;
};
export type Filter = { values?: string[]; op?: string; a?: string; b?: string; type?: ColType };
type Persist = { sort?: { key: string; dir: 'asc' | 'desc' } | null; hidden?: string[]; widths?: Record<string, number> };
type Session = { filters: Record<string, Filter>; q: string; scroll: number; presetKey?: string };
const SESSION = new Map<string, Session>();
const BLANK = '（空白）';
const PAGE = 300;

const TEXT_OPS = ['包含', '不包含', '等于', '不等于', '开头是', '结尾是', '为空', '不为空'];
const NUM_OPS = ['=', '≠', '>', '≥', '<', '≤', '介于', '最大的前 N 项', '最小的前 N 项', '为空', '不为空'];
const DATE_OPS = ['今天', '最近 7 天', '最近 30 天', '最近一年', '早于', '晚于', '介于', '为空', '不为空'];
const NOARG = new Set(['为空', '不为空', '今天', '最近 7 天', '最近 30 天', '最近一年']);

function inferType<T>(col: Col<T>, rows: T[], get: (r: T) => any): ColType {
  if (col.type) return col.type;
  for (const r of rows.slice(0, 50)) {
    const v = get(r); if (v === null || v === undefined || v === '') continue;
    if (Array.isArray(v)) return 'tags'; if (typeof v === 'number') return 'number';
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return 'date'; return 'text';
  }
  return 'text';
}
const keysOf = (v: any, type: ColType): string[] => {
  if (type === 'tags') return Array.isArray(v) && v.length ? v.map(String) : [BLANK];
  if (v === null || v === undefined || v === '') return [BLANK];
  if (type === 'date') return [String(v).slice(0, 10)];
  return [String(v)];
};

export function DataTable<T>(p: {
  id: string; rows: T[]; columns: Col<T>[]; rowKey: (r: T) => string | number;
  onOpen?: (r: T, visible: T[]) => void; selectable?: boolean; bulk?: (sel: T[], clear: () => void) => React.ReactNode;
  toolbar?: React.ReactNode; toolbarRight?: React.ReactNode; lastKey?: string | number | null; rowClass?: (r: T) => string;
  empty?: React.ReactNode; searchPlaceholder?: string; defaultSort?: { key: string; dir: 'asc' | 'desc' };
  presetFilters?: Record<string, Filter>; presetKey?: string; onVisibleChange?: (rows: T[]) => void;
  /** user-curated order: rows can be dragged (only while no sort / filter / keyword is active) */
  reorder?: (keys: (string | number)[]) => void | Promise<void>;
}) {
  const { id, rows, columns, rowKey } = p;
  const [persist, setPersist] = useState<Persist>(() => ls.get<Persist>('dt.' + id, {}));
  const savePersist = (n: Persist) => { setPersist(n); ls.set('dt.' + id, n); };
  const sess0 = SESSION.get(id);
  const presetChanged = (p.presetKey ?? '') !== (sess0?.presetKey ?? '');
  const [filters, setFilters] = useState<Record<string, Filter>>(() => (!sess0 || presetChanged ? p.presetFilters || {} : sess0.filters));
  const [q, setQ] = useState(() => (!sess0 || presetChanged ? '' : sess0.q));
  const [limit, setLimit] = useState(PAGE);
  const [sel, setSel] = useState<Set<string | number>>(new Set());
  const lastIdx = useRef<number | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  const colMenu = usePopover();
  const [fpop, setFpop] = useState<{ key: string; anchor: HTMLElement } | null>(null);

  // preset filters coming from a drill-down replace the current ones
  useEffect(() => {
    const s = SESSION.get(id);
    if ((p.presetKey ?? '') !== (s?.presetKey ?? '')) { setFilters(p.presetFilters || {}); setQ(''); SESSION.set(id, { filters: p.presetFilters || {}, q: '', scroll: 0, presetKey: p.presetKey }); }
  }, [p.presetKey]); // eslint-disable-line

  useEffect(() => {
    const s = SESSION.get(id) || { filters: {}, q: '', scroll: 0 };
    SESSION.set(id, { ...s, filters, q, presetKey: p.presetKey });
  }, [filters, q, id, p.presetKey]);

  const getters = useMemo(() => Object.fromEntries(columns.map((c) => [c.key, c.value || ((r: any) => r[c.key])])), [columns]);
  const types = useMemo(() => Object.fromEntries(columns.map((c) => [c.key, filters[c.key]?.type || inferType(c, rows, getters[c.key])])), [columns, rows, getters, filters]);
  const hidden = new Set(persist.hidden ?? columns.filter((c) => c.hidden).map((c) => c.key));
  const visibleCols = columns.filter((c) => !hidden.has(c.key));
  const sort = persist.sort === undefined ? p.defaultSort || null : persist.sort;

  const filtered = useMemo(() => {
    let out = rows;
    const kw = q.trim().toLowerCase();
    if (kw) out = out.filter((r) => columns.some((c) => { const v = getters[c.key](r); return v != null && (Array.isArray(v) ? v.join(' ') : String(v)).toLowerCase().includes(kw); }));
    for (const [key, f] of Object.entries(filters)) {
      const g = getters[key]; const type = types[key]; if (!g) continue;
      if (f.values) { const set = new Set(f.values); out = out.filter((r) => keysOf(g(r), type).some((k) => set.has(k))); }
      if (f.op) out = applyCond(out, g, type, f);
    }
    if (sort && getters[sort.key]) {
      const g = getters[sort.key]; const type = types[sort.key]; const m = sort.dir === 'asc' ? 1 : -1;
      out = [...out].sort((a, b) => {
        const va = g(a); const vb = g(b);
        if (va == null || va === '') return 1; if (vb == null || vb === '') return -1;
        if (type === 'number') return (Number(va) - Number(vb)) * m;
        return String(Array.isArray(va) ? va.join(',') : va).localeCompare(String(Array.isArray(vb) ? vb.join(',') : vb), 'zh') * m;
      });
    }
    return out;
  }, [rows, q, filters, sort, columns, getters, types]);

  useEffect(() => { p.onVisibleChange?.(filtered); }, [filtered]); // eslint-disable-line

  // restore scroll / reveal the last viewed row once
  useLayoutEffect(() => {
    if (restored.current || !rows.length || !wrapRef.current) return;
    restored.current = true;
    const s = SESSION.get(id);
    if (p.lastKey != null) {
      const idx = filtered.findIndex((r) => rowKey(r) === p.lastKey);
      if (idx >= limit) setLimit(idx + 50);
      requestAnimationFrame(() => wrapRef.current?.querySelector('tr.last')?.scrollIntoView({ block: 'center' }));
    } else if (s?.scroll) wrapRef.current.scrollTop = s.scroll;
  }, [rows.length]); // eslint-disable-line

  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget; const s = SESSION.get(id); if (s) s.scroll = el.scrollTop;
    if (el.scrollTop + el.clientHeight > el.scrollHeight - 200 && limit < filtered.length) setLimit((l) => l + PAGE);
  };

  const cycleSort = (key: string) => {
    const next = !sort || sort.key !== key ? { key, dir: 'asc' as const } : sort.dir === 'asc' ? { key, dir: 'desc' as const } : null;
    savePersist({ ...persist, sort: next });
  };
  const setFilter = (key: string, f: Filter | null) => setFilters((fs) => { const n = { ...fs }; if (f && (f.values || f.op || f.type)) n[key] = f; else delete n[key]; return n; });
  const clearAll = () => { setFilters({}); setQ(''); };
  const activeCount = Object.values(filters).filter((f) => f.values || f.op).length + (q ? 1 : 0);
  // drag ordering
  const canDrag = !!p.reorder && !sort && activeCount === 0;
  const [drag, setDrag] = useState<{ key: string | number; over?: string | number; below?: boolean } | null>(null);
  const dropOn = (overKey: string | number, below: boolean) => {
    if (!drag || drag.key === overKey) { setDrag(null); return; }
    const keys = rows.map(rowKey).filter((k) => k !== drag.key);
    const i = keys.indexOf(overKey); keys.splice(below ? i + 1 : i, 0, drag.key);
    setDrag(null); p.reorder!(keys);
  };
  const toggleCols = columns.filter((c) => c.bulkToggle);

  // widths
  const widths = persist.widths || {};
  const startResize = (e: React.MouseEvent, key: string) => {
    e.preventDefault(); e.stopPropagation();
    const th = (e.currentTarget as HTMLElement).parentElement as HTMLElement; const x0 = e.clientX; const w0 = th.offsetWidth;
    const all: Record<string, number> = {};
    th.parentElement!.querySelectorAll('th[data-col]').forEach((h) => { all[(h as HTMLElement).dataset.col!] = (h as HTMLElement).offsetWidth; });
    let cur = { ...all, ...widths };
    const move = (ev: MouseEvent) => { cur = { ...cur, [key]: Math.max(50, w0 + ev.clientX - x0) }; setPersist((pp) => ({ ...pp, widths: cur })); };
    const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); savePersist({ ...persist, widths: cur }); };
    document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
  };
  const fitColumn = (key: string) => {
    const cells = wrapRef.current?.querySelectorAll(`[data-col="${key}"]`); if (!cells) return;
    let max = 60; cells.forEach((c) => { const el = c as HTMLElement; const inner = el.firstElementChild as HTMLElement | null; max = Math.max(max, (inner?.scrollWidth || el.scrollWidth) + 24); });
    savePersist({ ...persist, widths: { ...widths, [key]: Math.min(600, max) } });
  };

  // selection
  const keyList = filtered.map(rowKey);
  const selectedRows = filtered.filter((r) => sel.has(rowKey(r)));
  const toggleRow = (idx: number, e: React.MouseEvent) => {
    const k = keyList[idx]; const n = new Set(sel);
    if (e.shiftKey && lastIdx.current != null) { const [a, b] = [lastIdx.current, idx].sort((x, y) => x - y); for (let i = a; i <= b; i++) n.add(keyList[i]); }
    else if (n.has(k)) n.delete(k); else n.add(k);
    lastIdx.current = idx; setSel(n);
  };
  const allChecked = filtered.length > 0 && selectedRows.length === filtered.length;
  const clearSel = () => setSel(new Set());

  const sortLabel = sort ? `按“${columns.find((c) => c.key === sort.key)?.title}”${sort.dir === 'asc' ? '升序' : '降序'}` : '';
  const shown = filtered.slice(0, limit);

  return (
    <div className="dt">
      <div className="dt-toolbar">
        {p.toolbar}
        <input className="input sm" style={{ width: 200 }} placeholder={p.searchPlaceholder || '搜索关键词…'} value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="muted nowrap">{filtered.length === rows.length ? `${rows.length} 条` : `${filtered.length} / ${rows.length} 条`}</span>
        {sortLabel && <span className="muted nowrap small">{sortLabel} <button className="btn xs ghost" onClick={() => savePersist({ ...persist, sort: null })}>✕</button></span>}
        {activeCount > 0 && <button className="btn xs" onClick={clearAll}>✕ 清除筛选</button>}
        {p.selectable && selectedRows.length > 0 && (
          <span className="row" style={{ gap: 6 }}>
            <span className="badge soft">已选 {selectedRows.length}</span>
            {toggleCols.map((c) => (
              <span key={c.key} className="bulk-toggle" title={`批量设置“${c.title}”`}>{c.title}
                <button className="btn xs" onClick={async () => { await c.bulkToggle!(selectedRows, true); }}>开</button>
                <button className="btn xs" onClick={async () => { await c.bulkToggle!(selectedRows, false); }}>关</button>
              </span>
            ))}
            {p.bulk?.(selectedRows, clearSel)}
            <button className="btn xs ghost" onClick={clearSel}>取消选择</button>
          </span>
        )}
        <span className="grow" />
        {p.toolbarRight}
        <button className="btn sm" onClick={colMenu.open}>☰ 列设置（{visibleCols.length}/{columns.length}）</button>
        <Popover anchor={colMenu.anchor} onClose={colMenu.close} width={220}>
          {columns.map((c) => (
            <label key={c.key} className="menu-item check">
              <input type="checkbox" checked={!hidden.has(c.key)} onChange={(e) => { const h = new Set(hidden); if (e.target.checked) h.delete(c.key); else h.add(c.key); savePersist({ ...persist, hidden: [...h] }); }} />{c.title}
            </label>
          ))}
          <div className="menu-sep" />
          <div className="menu-item" onClick={() => savePersist({ ...persist, hidden: [] })}>全部显示</div>
          <div className="menu-item" onClick={() => savePersist({ ...persist, hidden: undefined })}>恢复默认</div>
          <div className="menu-item" onClick={() => savePersist({ ...persist, widths: {} })}>重置列宽</div>
        </Popover>
      </div>
      {activeCount > 0 && (
        <div className="dt-chips">
          {q && <span className="dt-chip">关键词：{q}<button onClick={() => setQ('')}>✕</button></span>}
          {Object.entries(filters).filter(([, f]) => f.values || f.op).map(([k, f]) => (
            <span key={k} className="dt-chip">{columns.find((c) => c.key === k)?.title}：{describe(f)}<button onClick={() => setFilter(k, f.type ? { type: f.type } : null)}>✕</button></span>
          ))}
        </div>
      )}
      <div className="dt-wrap" ref={wrapRef} onScroll={onScroll}>
        <table className="fixed" style={{ width: `max(100%, ${visibleCols.reduce((a, c) => a + (widths[c.key] || c.width || 140), (p.selectable ? 34 : 0) + (p.reorder ? 26 : 0))}px)` }}>
          <colgroup>{p.reorder && <col style={{ width: 26 }} />}{p.selectable && <col style={{ width: 34 }} />}{visibleCols.map((c) => <col key={c.key} style={{ width: widths[c.key] || c.width || 140 }} />)}</colgroup>
          <thead>
            <tr>
              {p.reorder && <th className="drag-h" title={canDrag ? '拖动 ⋮⋮ 调整顺序' : '清除排序和筛选后可拖动调整顺序'}>{canDrag ? '⇅' : ''}</th>}
              {p.selectable && <th className="cb"><input type="checkbox" checked={allChecked} onChange={() => setSel(allChecked ? new Set() : new Set(keyList))} title="全选（当前筛选结果）" /></th>}
              {visibleCols.map((c) => (
                <th key={c.key} data-col={c.key} style={{ position: 'sticky' }}>
                  <div className="th">
                    <span className="t" onClick={() => !c.noSort && cycleSort(c.key)} title={c.noSort ? '' : '点击排序'}>{c.title}{sort?.key === c.key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}</span>
                    {!c.noFilter && <button className={`fbtn ${filters[c.key]?.values || filters[c.key]?.op ? 'on' : ''}`} onClick={(e) => setFpop(fpop?.key === c.key ? null : { key: c.key, anchor: e.currentTarget })}>▾</button>}
                  </div>
                  <span className="rz" onMouseDown={(e) => startResize(e, c.key)} onDoubleClick={() => fitColumn(c.key)} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r, idx) => {
              const k = rowKey(r);
              return (
                <tr key={k} className={`${p.onOpen ? 'clickable' : ''} ${sel.has(k) ? 'sel' : ''} ${p.lastKey === k ? 'last' : ''} ${drag?.over === k ? (drag.below ? 'drop-below' : 'drop-above') : ''} ${drag?.key === k ? 'dragging' : ''} ${p.rowClass?.(r) || ''}`} onClick={() => p.onOpen?.(r, filtered)}
                  draggable={canDrag} onDragStart={(e) => { if (!canDrag) return; e.dataTransfer.effectAllowed = 'move'; setDrag({ key: k }); }} onDragEnd={() => setDrag(null)}
                  onDragOver={(e) => { if (!drag) return; e.preventDefault(); const rc = (e.currentTarget as HTMLElement).getBoundingClientRect(); const below = e.clientY > rc.top + rc.height / 2; if (drag.over !== k || drag.below !== below) setDrag({ ...drag, over: k, below }); }}
                  onDrop={(e) => { e.preventDefault(); dropOn(k, !!drag?.below); }}>
                  {p.reorder && <td className="drag-h" title={canDrag ? '按住拖动' : '清除排序和筛选后可拖动'} onClick={(e) => e.stopPropagation()}>{canDrag ? '⋮⋮' : ''}</td>}
                  {p.selectable && <td className="cb" onClick={(e) => { e.stopPropagation(); toggleRow(idx, e); }}><input type="checkbox" checked={sel.has(k)} readOnly /></td>}
                  {visibleCols.map((c) => <td key={c.key} data-col={c.key} className={c.className}>{c.render ? c.render(r) : fmtCell(getters[c.key](r))}</td>)}
                </tr>
              );
            })}
          </tbody>
        </table>
        {!filtered.length && (rows.length ? <div className="empty">没有符合条件的记录 <button className="btn sm" onClick={clearAll}>清除筛选</button></div> : p.empty || <div className="empty">暂无数据</div>)}
        {filtered.length > limit && (
          <div className="more">已显示 {limit} / {filtered.length} 条 <button className="btn xs" onClick={() => setLimit((l) => l + PAGE)}>显示更多</button> <button className="btn xs ghost" onClick={() => setLimit(filtered.length)}>全部显示</button></div>
        )}
      </div>
      {fpop && (
        <FilterPop key={fpop.key} anchor={fpop.anchor} col={columns.find((c) => c.key === fpop.key)!} rows={rows} get={getters[fpop.key]} type={types[fpop.key]}
          filter={filters[fpop.key]} onClose={() => setFpop(null)} onApply={(f) => setFilter(fpop.key, f)}
          onSort={(dir) => savePersist({ ...persist, sort: { key: fpop.key, dir } })} />
      )}
    </div>
  );
}

const fmtCell = (v: any) => (Array.isArray(v) ? v.join('、') : v == null ? '' : String(v));

function describe(f: Filter) {
  const parts: string[] = [];
  if (f.values) parts.push(f.values.length > 3 ? `${f.values.slice(0, 3).join('、')} 等 ${f.values.length} 项` : f.values.join('、'));
  if (f.op) parts.push(NOARG.has(f.op) ? f.op : f.op === '介于' ? `介于 ${f.a} ~ ${f.b}` : `${f.op} ${f.a}`);
  return parts.join('；');
}

function applyCond<T>(rows: T[], g: (r: T) => any, type: ColType, f: Filter): T[] {
  const op = f.op!; const a = f.a ?? ''; const b = f.b ?? '';
  const blank = (v: any) => v == null || v === '' || (Array.isArray(v) && !v.length);
  if (op === '为空') return rows.filter((r) => blank(g(r)));
  if (op === '不为空') return rows.filter((r) => !blank(g(r)));
  if (type === 'number') {
    const n = (r: T) => Number(g(r)); const A = Number(a); const B = Number(b);
    if (op.includes('前 N')) { const N = Math.max(1, A || 10); const sorted = rows.filter((r) => !blank(g(r))).sort((x, y) => (op.startsWith('最大') ? n(y) - n(x) : n(x) - n(y))); const keep = new Set(sorted.slice(0, N)); return rows.filter((r) => keep.has(r)); }
    const test: Record<string, (v: number) => boolean> = { '=': (v) => v === A, '≠': (v) => v !== A, '>': (v) => v > A, '≥': (v) => v >= A, '<': (v) => v < A, '≤': (v) => v <= A, 介于: (v) => v >= A && v <= B };
    return rows.filter((r) => !blank(g(r)) && test[op]?.(n(r)));
  }
  if (type === 'date') {
    const day = (v: any) => String(v).slice(0, 10); const today = new Date().toISOString().slice(0, 10);
    const since = (d: number) => new Date(Date.now() - d * 864e5).toISOString();
    return rows.filter((r) => {
      const v = g(r); if (blank(v)) return false; const s = String(v);
      switch (op) {
        case '今天': return day(new Date(s).toISOString()) === today || day(s) === today;
        case '最近 7 天': return s >= since(7); case '最近 30 天': return s >= since(30); case '最近一年': return s >= since(365);
        case '早于': return day(s) < a; case '晚于': return day(s) > a; case '介于': return day(s) >= a && day(s) <= b;
        default: return true;
      }
    });
  }
  const A = a.toLowerCase();
  return rows.filter((r) => {
    const v = g(r); const s = (Array.isArray(v) ? v.join(' ') : String(v ?? '')).toLowerCase();
    switch (op) {
      case '包含': return s.includes(A); case '不包含': return !s.includes(A); case '等于': return Array.isArray(v) ? v.some((x) => String(x).toLowerCase() === A) : s === A;
      case '不等于': return s !== A; case '开头是': return s.startsWith(A); case '结尾是': return s.endsWith(A); default: return true;
    }
  });
}

function FilterPop<T>({ anchor, col, rows, get, type, filter, onClose, onApply, onSort }: {
  anchor: HTMLElement; col: Col<T>; rows: T[]; get: (r: T) => any; type: ColType; filter?: Filter;
  onClose: () => void; onApply: (f: Filter | null) => void; onSort: (dir: 'asc' | 'desc') => void;
}) {
  const [t, setT] = useState<ColType>(filter?.type || type);
  const ops = t === 'number' ? NUM_OPS : t === 'date' ? DATE_OPS : TEXT_OPS;
  const [op, setOp] = useState(filter?.op || ''); const [a, setA] = useState(filter?.a || ''); const [b, setB] = useState(filter?.b || '');
  const [search, setSearch] = useState('');
  const counts = useMemo(() => { const m = new Map<string, number>(); for (const r of rows) for (const k of keysOf(get(r), t)) m.set(k, (m.get(k) || 0) + 1); return [...m.entries()].sort((x, y) => (x[0] === BLANK ? 1 : y[0] === BLANK ? -1 : t === 'date' ? y[0].localeCompare(x[0]) : y[1] - x[1])); }, [rows, get, t]);
  const [checked, setChecked] = useState<Set<string>>(() => new Set(filter?.values || counts.map(([k]) => k)));
  const vis = counts.filter(([k]) => k.toLowerCase().includes(search.toLowerCase()));
  const apply = () => {
    const all = checked.size === counts.length;
    onApply({ values: all ? undefined : [...checked], op: op || undefined, a, b, type: t !== type ? t : undefined }); onClose();
  };
  return (
    <Popover anchor={anchor} onClose={onClose} width={290}>
      <div className="row" style={{ gap: 6, marginBottom: 8 }}>
        <button className="btn xs" onClick={() => { onSort('asc'); onClose(); }}>▲ 升序</button>
        <button className="btn xs" onClick={() => { onSort('desc'); onClose(); }}>▼ 降序</button>
        <span className="grow" />
        <select className="input sm" style={{ height: 24, fontSize: 12 }} value={t} onChange={(e) => { setT(e.target.value as ColType); setOp(''); }} title="列类型">
          <option value="text">文本</option><option value="number">数字</option><option value="date">日期</option><option value="tags">多值</option>
        </select>
      </div>
      <div className="small muted" style={{ marginBottom: 4 }}>条件筛选</div>
      <div className="row" style={{ gap: 6 }}>
        <select className="input sm" style={{ flex: 1 }} value={op} onChange={(e) => setOp(e.target.value)}>
          <option value="">（无）</option>{ops.map((o) => <option key={o}>{o}</option>)}
        </select>
      </div>
      {op && !NOARG.has(op) && (
        <div className="row" style={{ gap: 6, marginTop: 6 }}>
          <input className="input sm grow" type={t === 'date' ? 'date' : t === 'number' ? 'number' : 'text'} value={a} onChange={(e) => setA(e.target.value)} placeholder={op.includes('前 N') ? 'N' : '值'} autoFocus />
          {op === '介于' && <input className="input sm grow" type={t === 'date' ? 'date' : 'number'} value={b} onChange={(e) => setB(e.target.value)} />}
        </div>
      )}
      <div className="menu-sep" />
      <input className="input sm" style={{ width: '100%' }} placeholder="搜索值…" value={search} onChange={(e) => setSearch(e.target.value)} />
      <div style={{ maxHeight: 220, overflow: 'auto', marginTop: 6 }}>
        <label className="menu-item check"><input type="checkbox" checked={checked.size === counts.length} onChange={(e) => setChecked(e.target.checked ? new Set(counts.map(([k]) => k)) : new Set())} />（全选）</label>
        {vis.slice(0, 500).map(([k, n]) => (
          <label key={k} className="menu-item check" style={{ whiteSpace: 'normal' }}>
            <input type="checkbox" checked={checked.has(k)} onChange={(e) => { const s = new Set(checked); if (e.target.checked) s.add(k); else s.delete(k); setChecked(s); }} />
            <span className="grow ellipsis" title={k}>{k}</span><span className="muted small">{n}</span>
          </label>
        ))}
        {vis.length > 500 && <div className="muted small" style={{ padding: 6 }}>仅显示前 500 个值，可用搜索缩小范围</div>}
      </div>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8, gap: 6 }}>
        <button className="btn xs" onClick={() => { onApply(null); onClose(); }}>清除</button>
        <button className="btn xs primary" onClick={apply}>确定</button>
      </div>
    </Popover>
  );
}
