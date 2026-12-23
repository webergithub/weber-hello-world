import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, THEME_LABEL } from '../api';
import { useApp } from '../ctx';
import { WaitTip, usePending } from '../waits';
import SlidePreview from './SlidePreview';
import RefreshBar from './RefreshBar';
import { usePageData } from '../usePageData';

const dayOf = (t) => { if (!t) return ''; const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const NONE = '_none';
const DIMS = [['group', '归类'], ['date', '加入日期'], ['task', '来源任务']];
// 模块级缓存：返回导出篮时保持归类方式、所选分组与关键字
const MEM = { dim: 'group', key: '', q: '' };

// 导出篮：跨文件、跨任务收集页面，按归类 / 加入日期 / 来源任务归类与查询，调整顺序后导出为新的 PPT / Markdown
export default function BasketView() {
  const app = useApp();
  const exporting = usePending('export');
  const { items, meta, remove, clear } = app.basket;
  const pd = usePageData('basket.slides', () => Promise.all(items.map((id) => api.slideDetail(id).catch(() => null))).then((l) => l.filter(Boolean)), { light: true, deps: [items] });
  const slides = useMemo(() => (pd.data || []).filter((s) => items.includes(s.id)), [pd.data, items]);
  const [dim, setDimS] = useState(MEM.dim);
  const [gkey, setGkeyS] = useState(MEM.key);
  const [q, setQS] = useState(MEM.q);
  const setDim = (v) => { MEM.dim = v; MEM.key = ''; setDimS(v); setGkeyS(''); };
  const setGkey = (v) => { MEM.key = v; setGkeyS(v); };
  const setQ = (v) => { MEM.q = v; setQS(v); };
  const [naming, setNaming] = useState(null); // { id | null（新建）, name }
  const taskName = useMemo(() => { const m = new Map(); for (const t of app.allTasks || []) m.set(t.id, t.name); return m; }, [app.allTasks]);
  const groupName = useMemo(() => new Map(meta.groups.map((g) => [g.id, g.name])), [meta.groups]);

  // 每页所属的分组键（随归类方式变化）
  const keyOf = (s) => {
    const m = meta.items[s.id];
    if (dim === 'date') return (m && m.at && dayOf(m.at)) || NONE;
    if (dim === 'task') return s.file && s.file.task_id ? String(s.file.task_id) : NONE;
    return (m && groupName.has(m.g) && m.g) || NONE;
  };
  const labelOf = (k) => {
    if (k === NONE) return dim === 'task' ? '（无来源任务）' : '更早加入（未记录）';
    if (dim === 'task') return taskName.get(Number(k)) || `任务 #${k}`;
    if (dim === 'group') return groupName.get(k) || k;
    return k;
  };
  const buckets = useMemo(() => {
    const m = new Map();
    if (dim === 'group') for (const g of [...meta.groups].sort((a, b) => b.at - a.at)) m.set(g.id, 0);
    for (const s of slides) { const k = keyOf(s); m.set(k, (m.get(k) || 0) + 1); }
    const list = [...m.entries()].map(([k, n]) => ({ k, n }));
    if (dim === 'date') list.sort((a, b) => (a.k === NONE ? 1 : b.k === NONE ? -1 : b.k.localeCompare(a.k)));
    return list;
  }, [slides, dim, meta, taskName]); // eslint-disable-line react-hooks/exhaustive-deps

  const ql = q.trim().toLowerCase();
  const shown = slides.filter((s) => (!gkey || keyOf(s) === gkey) && (!ql || [s.title, s.file && s.file.name, labelOf(keyOf(s)), `第 ${s.idx} 页`].some((x) => String(x || '').toLowerCase().includes(ql))));
  const shownIds = shown.map((s) => s.id);

  // 多选：勾选页面（Shift 连选）后只导出所选页面，顺序与导出篮一致
  const [sel, setSel] = useState(() => new Set());
  const last = useRef(null);
  useEffect(() => { setSel((cur) => new Set([...cur].filter((id) => items.includes(id)))); }, [items]);
  const pick = (id, e) => {
    const n = new Set(sel);
    if (e && e.shiftKey && last.current !== null) {
      const a = shownIds.indexOf(last.current), b = shownIds.indexOf(id);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      for (let k = Math.max(lo, 0); k <= hi; k++) n.add(shownIds[k]);
    } else if (n.has(id)) n.delete(id); else n.add(id);
    last.current = id; setSel(n);
  };
  const picked = items.filter((id) => sel.has(id));
  const allOn = shownIds.length > 0 && shownIds.every((id) => sel.has(id));
  const filtered = !!(gkey || ql);
  const scopeIds = picked.length ? picked : filtered ? items.filter((id) => shownIds.includes(id)) : items;
  const scopeTip = picked.length ? `（所选 ${picked.length} 页）` : filtered ? `（当前 ${scopeIds.length} 页）` : '（全部）';

  const saveName = () => {
    if (!naming) return;
    const name = naming.name.trim();
    if (naming.id) app.basket.renameGroup(naming.id, name);
    else { const id = app.basket.newGroup(name); app.basket.setCur(id); if (dim === 'group') setGkey(id); }
    setNaming(null);
  };
  const curGroup = meta.cur && groupName.has(meta.cur) ? meta.cur : '';

  return (
    <div className="view">
      <div className="view-head">
        <div className="vh-title">🧺 导出篮 <span className="muted small">{items.length} 页</span></div>
        <div className="spacer" />
        <RefreshBar compact />
        <label className="muted small" htmlFor="bk-cur">加入到</label>
        <select id="bk-cur" className="input bk-cur" value={curGroup} onChange={(e) => app.basket.setCur(e.target.value)}>
          <option value="">📅 按加入日期自动归类</option>
          {[...meta.groups].sort((a, b) => b.at - a.at).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
        <button className="btn" onClick={() => setNaming({ id: null, name: dayOf(Date.now()) })}>＋ 新建归类</button>
        <button className="btn ghost" disabled={!items.length} onClick={() => confirm('清空导出篮？') && clear()}>清空</button>
        <WaitTip w={exporting} />
        <button className="btn" disabled={!scopeIds.length || !!exporting} onClick={() => app.exportSlides(scopeIds, 'md')}>⇩ 导出 Markdown{scopeTip}</button>
        <button className="btn" disabled={!scopeIds.length} onClick={() => app.go({ type: 'mdexport', slideIds: scopeIds, at: Date.now() })}>📝 按页导出 Markdown…</button>
        <button className="btn" disabled={!scopeIds.length} onClick={() => app.go({ type: 'pptproc', slideIds: scopeIds, at: Date.now() })}>🎛 PPT 处理…</button>
        <button className="btn primary" disabled={!scopeIds.length || !!exporting} onClick={() => app.exportSlides(scopeIds, 'pptx')}>⇩ 导出为新 PPT{scopeTip}</button>
      </div>
      {naming && (
        <div className="row bk-naming">
          <span className="muted small">{naming.id ? '重命名归类' : '新建归类（之后加入的页面放到这里）'}</span>
          <input className="input" autoFocus value={naming.name} maxLength={40} onChange={(e) => setNaming({ ...naming, name: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') saveName(); if (e.key === 'Escape') setNaming(null); }} />
          <button className="btn primary small" onClick={saveName}>确定</button>
          <button className="btn ghost small" onClick={() => setNaming(null)}>取消</button>
        </div>
      )}
      <div className="bk-body">
        <div className="bk-side">
          <div className="seg small">{DIMS.map(([k, v]) => <button key={k} className={dim === k ? 'on' : ''} onClick={() => setDim(k)}>{v}</button>)}</div>
          <div className={`bk-g ${!gkey ? 'on' : ''}`} onClick={() => setGkey('')}><span className="bk-gname">全部</span><span className="sb-count">{slides.length}</span></div>
          {buckets.map(({ k, n }) => (
            <div key={k} className={`bk-g ${gkey === k ? 'on' : ''}`} data-bk-group={k} onClick={() => setGkey(gkey === k ? '' : k)} title={labelOf(k)}>
              <span className="bk-gname">{dim === 'group' && k === curGroup ? '★ ' : ''}{labelOf(k)}</span>
              {dim === 'group' && k !== NONE && <button className="icon-btn tiny" title="重命名" onClick={(e) => { e.stopPropagation(); setNaming({ id: k, name: labelOf(k) }); }}>✎</button>}
              {dim === 'group' && k !== NONE && !n && <button className="icon-btn tiny" title="移除空归类" onClick={(e) => { e.stopPropagation(); app.basket.dropGroup(k); if (gkey === k) setGkey(''); }}>✕</button>}
              <span className="sb-count">{n}</span>
            </div>
          ))}
        </div>
        <div className="bk-main">
          <div className="row bk-tools">
            <input className="input bk-q" placeholder="查询标题 / 文件名 / 归类" value={q} onChange={(e) => setQ(e.target.value)} />
            {q && <button className="btn ghost small" onClick={() => setQ('')}>✕</button>}
            <span className="spacer" />
            <label className="chk"><input type="checkbox" checked={allOn} disabled={!shownIds.length} onChange={() => setSel((cur) => { const n = new Set(cur); for (const id of shownIds) { if (allOn) n.delete(id); else n.add(id); } return n; })} /> 全选{filtered ? '当前' : ''}</label>
            <span className="badge">已选 {picked.length}</span>
            <select className="input bk-move" value="" disabled={!picked.length || !meta.groups.length} onChange={(e) => { if (e.target.value) app.basket.assign(picked, e.target.value); }}>
              <option value="">移到归类…</option>
              {[...meta.groups].sort((a, b) => b.at - a.at).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
            <button className="btn ghost small" disabled={!picked.length} onClick={() => { for (const id of picked) remove(id); setSel(new Set()); }}>移除所选</button>
          </div>
          <div className="tab-body scroll pad">
            {!items.length && <div className="empty-tip">导出篮为空。在页面视图或搜索结果中多选页面后点击“加入导出篮”。</div>}
            {!!items.length && !shown.length && <div className="empty-tip">没有符合条件的页面 <button className="btn small" onClick={() => { setGkey(''); setQ(''); }}>清除筛选</button></div>}
            <div className="basket-list">
              {shown.map((s, i) => {
                const m = meta.items[s.id];
                return (
                  <div key={s.id} className={`basket-item ${sel.has(s.id) ? 'sel' : ''}`}>
                    <input type="checkbox" className="bi-check" checked={sel.has(s.id)} onClick={(e) => pick(s.id, e)} readOnly />
                    <div className="bi-no">{items.indexOf(s.id) + 1}</div>
                    <div className="bi-thumb" data-noopen onClick={() => app.openSlide(s.id)}><SlidePreview slide={s} file={s.file} /></div>
                    <div className="bi-info">
                      <div className="si-title">{s.title || `第 ${s.idx} 页`}</div>
                      <div className="muted small">{s.file && s.file.name} · 第 {s.idx} 页 · <span className={`tag theme-${s.theme}`}>{THEME_LABEL[s.theme]}</span>{s.notes ? ' · 含讲解词' : ''}</div>
                      <div className="muted small">{m && groupName.has(m.g) ? `🗂 ${groupName.get(m.g)}` : ''}{m && m.at ? ` · 加入于 ${new Date(m.at).toLocaleString()}` : ''}{s.file && s.file.task_id && taskName.has(s.file.task_id) ? ` · 任务：${taskName.get(s.file.task_id)}` : ''}</div>
                    </div>
                    <div className="bi-ops">
                      <button className="btn tiny" disabled={i === 0} onClick={() => app.basket.swap(s.id, shown[i - 1].id)}>↑</button>
                      <button className="btn tiny" disabled={i === shown.length - 1} onClick={() => app.basket.swap(s.id, shown[i + 1].id)}>↓</button>
                      <button className="btn tiny" onClick={() => remove(s.id)}>移除</button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
