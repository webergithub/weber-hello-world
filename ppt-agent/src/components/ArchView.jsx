import React, { useMemo, useState } from 'react';
import { api } from '../api';
import { useApp } from '../ctx';
import DataTable from './DataTable';
import PanelGrid from './PanelGrid';

// 全景图的业务 / 技术架构（v3.30）：四模块视图——🏗 架构图（分层方块，点击驱动详情与来源）、💬 架构解读、📋 详情、📚 来源。
// 只显示资料中有依据的组件（每个都有来源编号）；没有资料的层显示虚线“待补充（留白）”；增量补充的组件带红色“新”。
const tx = (v, lang) => (v == null ? '' : typeof v === 'string' ? v : v[lang] || v[lang === 'en' ? 'zh' : 'en'] || '');
const PRE = { biz: 'b', tech: 't' };
const NAME = { biz: '业务架构图', tech: '技术架构图' };
const BLANK = { zh: '待补充（留白）', en: 'To be filled (no material yet)' };
const SEL = new Map(); // 会话内记住每个全景图 / 架构的选中项
const KEYS = ['diagram', 'detail', 'notes', 'sources'];

export default function ArchView({ p, kind, lang, onRead }) {
  const app = useApp();
  const a = (p.arch && p.arch[kind]) || { layers: [], notes: [] };
  const pre = PRE[kind];
  const memKey = `${p.id}:${kind}`;
  const [sel, setSelS] = useState(() => SEL.get(memKey) || null);
  const setSel = (s) => { SEL.set(memKey, s); setSelS(s); };
  React.useEffect(() => { setSelS(SEL.get(memKey) || null); }, [memKey]);
  const srcByRef = useMemo(() => new Map((p.sources || []).map((x) => [x.ref, x])), [p]);
  const layers = a.layers || [];
  const notes = a.notes || [];
  const blank = BLANK[lang] || BLANK.zh;
  // 选中项（失效时视为未选）
  const item = sel && sel.type === 'item' && layers[sel.l] && (layers[sel.l].items || [])[sel.j] ? layers[sel.l].items[sel.j] : null;
  const layer = sel && (sel.type === 'layer' || sel.type === 'item') && layers[sel.l] ? layers[sel.l] : null;
  const note = sel && sel.type === 'note' && notes[sel.k] ? notes[sel.k] : null;
  const pickItem = (l, j) => { const it = layers[l].items[j]; setSel({ type: 'item', l, j }); if (it.unread) onRead([`${pre}${l}i${j}`]); };
  const pickNote = (k) => { setSel({ type: 'note', k }); if (notes[k].unread) onRead([`${pre}n${k}`]); };
  const openRef = (r) => { const x = srcByRef.get(r); if (x && x.slideId) app.openSlide(x.slideId); };
  const refBadges = (refs) => (refs || []).map((r) => { const x = srcByRef.get(r); return <span key={r} className={`pano-ref${x && x.unread ? ' fresh' : ''}`} title={x ? `${x.fileName} · 第 ${x.idx} 页 · ${x.title || ''}` : r} onClick={(e) => { e.stopPropagation(); openRef(r); }}>{r}</span>; });
  const unreadIds = [];
  layers.forEach((l, i) => (l.items || []).forEach((it, j) => { if (it.unread) unreadIds.push(`${pre}${i}i${j}`); }));
  notes.forEach((n, k) => { if (n.unread) unreadIds.push(`${pre}n${k}`); });

  // 🏗 架构图
  const diagram = (
    <div className={`arch-diagram arch-${kind}`}>
      {layers.map((l, i) => {
        const items = l.items || [];
        const nNew = items.filter((it) => it.unread).length;
        return (
          <div key={l.key || i} className={`arch-layer${layer && sel.l === i ? ' on' : ''}`}>
            <div className="arch-lname" onClick={() => setSel({ type: 'layer', l: i })} title={tx(l.name, lang)}>
              <span>{tx(l.name, lang)}</span><span className="arch-ln">{items.length}</span>
              {nNew > 0 && <span className="pano-corner" title="增量补充的未读组件">{nNew}</span>}
            </div>
            <div className="arch-boxes">
              {items.length ? items.map((it, j) => (
                <div key={j} className={`arch-box${it.unread ? ' unread' : ''}${item && sel.l === i && sel.j === j ? ' on' : ''}`} onClick={() => pickItem(i, j)} title={tx(it.desc, lang)}>
                  {it.unread ? <span className="pano-new" title="增量补充（点击标为已读）">新</span> : null}
                  <b>{tx(it.name, lang)}</b>
                  <span className="arch-refs">{(it.refs || []).slice(0, 3).join(' ')}</span>
                </div>
              )) : <div className="arch-box empty" onClick={() => setSel({ type: 'layer', l: i })}>{blank}</div>}
            </div>
          </div>
        );
      })}
    </div>
  );

  // 💬 架构解读
  const notesBody = notes.length ? (
    <ul className="arch-notes">
      {notes.map((n, k) => (
        <li key={k} className={`${n.unread ? 'unread' : ''}${note && sel.k === k ? ' on' : ''}`} onClick={() => pickNote(k)}>
          {n.unread ? <span className="pano-new" title="增量补充（点击标为已读）">新</span> : null}{tx(n.text, lang)}{refBadges(n.refs)}
        </li>
      ))}
    </ul>
  ) : <div className="pano-blank arch-blank">{blank}</div>;

  // 📋 详情：组件 / 层 / 解读；什么都没选时为各层概况
  const related = (refs) => {
    const want = new Set(refs || []);
    const out = [];
    (p.dims || []).forEach((d) => (d.items || []).forEach((it) => { if ((it.refs || []).some((r) => want.has(r))) out.push({ dim: tx(d.name, lang), text: tx(it.text, lang), refs: it.refs }); }));
    return out.slice(0, 12);
  };
  let detail;
  if (item) {
    const rel = related(item.refs);
    detail = (
      <div className="arch-detail">
        <div className="arch-dk">{tx(layer.name, lang)}</div>
        <h3>{item.unread ? <span className="pano-new">新</span> : null}{tx(item.name, lang)}</h3>
        {tx(item.desc, lang) ? <p>{tx(item.desc, lang)}</p> : <p className="muted">—</p>}
        <div className="arch-dk">来源</div>
        <div>{refBadges(item.refs)}</div>
        {rel.length > 0 && <>
          <div className="arch-dk">全景图中的相关条目</div>
          <ul className="arch-rel">{rel.map((r, k) => <li key={k}><span className="muted small">{r.dim} · </span>{r.text}{refBadges(r.refs)}</li>)}</ul>
        </>}
      </div>
    );
  } else if (note) {
    detail = (
      <div className="arch-detail">
        <div className="arch-dk">架构解读</div>
        <p>{tx(note.text, lang)}</p>
        <div className="arch-dk">来源</div>
        <div>{refBadges(note.refs)}</div>
      </div>
    );
  } else if (layer) {
    const items = layer.items || [];
    detail = (
      <div className="arch-detail">
        <h3>{tx(layer.name, lang)} <span className="muted small">{items.length}</span></h3>
        {items.length ? <ul className="arch-rel">{items.map((it, j) => <li key={j} className="link-row" onClick={() => pickItem(sel.l, j)}><b>{tx(it.name, lang)}</b>{tx(it.desc, lang) ? <span className="muted">：{tx(it.desc, lang)}</span> : null}{refBadges(it.refs)}</li>)}</ul> : <div className="pano-blank">{blank}</div>}
      </div>
    );
  } else {
    detail = (
      <div className="arch-detail">
        <ul className="arch-rel">
          {layers.map((l, i) => <li key={i} className="link-row" onClick={() => setSel({ type: 'layer', l: i })}><b>{tx(l.name, lang)}</b> <span className={(l.items || []).length ? 'muted' : 'muted pano-blank-inline'}>{(l.items || []).length ? `${l.items.length}` : blank}</span></li>)}
        </ul>
      </div>
    );
  }

  // 📚 来源：选中项的来源；没选时为整个架构引用的来源
  const selRefs = item ? item.refs : note ? note.refs : layer ? (layer.items || []).flatMap((it) => it.refs || []) : null;
  const allRefs = useMemo(() => { const s = new Set(); for (const l of layers) for (const it of l.items || []) for (const r of it.refs || []) s.add(r); for (const n of notes) for (const r of n.refs || []) s.add(r); return s; }, [p, kind]);
  const want = new Set(selRefs || [...allRefs]);
  const rows = (p.sources || []).filter((x) => want.has(x.ref));
  const cols = [
    { key: 'ref', label: '编号', className: 'nowrap', sort: (x) => Number(String(x.ref).slice(1)), render: (x) => <>{x.ref}{x.unread ? <span className="pano-new">新</span> : null}</> },
    { key: 'title', label: '页标题', render: (x) => <span className="link" onClick={() => app.openSlide(x.slideId)}>{x.title || '（无标题）'}</span> },
    { key: 'fileName', label: '文件', hidden: true, render: (x) => <span title={x.filePath}>{x.fileName}</span> },
    { key: 'idx', label: '页', type: 'number' },
    { key: 'ops', label: '', nosort: true, nofilter: true, className: 'nowrap', render: (x) => <><button className="btn tiny ghost" title="在资源管理器中显示" onClick={(e) => { e.stopPropagation(); api.showItem(x.filePath); }}>📂</button><button className="btn tiny ghost" title="查看" onClick={(e) => { e.stopPropagation(); app.openSlide(x.slideId); }}>👁</button></> },
  ];
  const sources = <DataTable id="panoArchSrc" sessionKey={`panoArchSrc-${p.id}-${kind}`} key={`${p.id}-${kind}`} columns={cols} rows={rows} rowKey={(x) => x.ref} rowClass={(x) => (x.unread ? 'pano-row-new' : '')} onRowClick={(x) => app.openSlide(x.slideId)} empty="没有来源" />;

  const nItems = layers.reduce((n, l) => n + (l.items || []).length, 0);
  const nBlank = layers.filter((l) => !(l.items || []).length).length;
  const panels = {
    diagram: { icon: '🏗', title: NAME[kind], body: diagram, actions: <>
      <span className="muted small">{layers.length} 层 · {nItems} 个组件{nBlank ? ` · ${nBlank} 层待补充` : ''}</span>
      {unreadIds.length > 0 && <button className="btn tiny ghost arch-readall" onClick={() => onRead(unreadIds)}>✓ 全部已读</button>}
    </> },
    notes: { icon: '💬', title: '架构解读', body: notesBody, actions: notes.length ? <span className="muted small">{notes.length}</span> : null },
    detail: { icon: '📋', title: '详情', body: detail, actions: sel ? <button className="btn tiny ghost arch-clear" onClick={() => setSel(null)}>✕</button> : null },
    sources: { icon: '📚', title: `来源（${rows.length}）`, body: sources, actions: selRefs ? <button className="btn tiny ghost" onClick={() => setSel(null)}>全部</button> : null },
  };
  return <PanelGrid id={`arch-${kind}`} keys={KEYS} panels={panels} />;
}
