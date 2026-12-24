import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useApp } from '../../app/ctx';
import { useKeymap, comboOf, isTyping } from '../../lib/keymap';
import DataTable from '../../ui/DataTable';
import PanelGrid from '../../ui/PanelGrid';
import ZoomStage, { FIT, zoomBy } from '../../ui/ZoomStage';
import ExportMenu from '../../ui/ExportMenu';
import { firstWait, pending } from '../../ui/waits';
import { inLang } from '../../lib/format';

// 全景图的业务 / 技术架构（v3.30）：四模块视图——🏗 架构图（分层方块，点击驱动详情与来源）、💬 架构解读、📋 详情、📚 来源。
// 只显示资料中有依据的组件（每个都有来源编号）；没有资料的层显示虚线“待补充（留白）”；增量补充的组件带红色“新”。
const PRE = { biz: 'b', tech: 't' };
const NAME = { biz: '业务架构图', tech: '技术架构图' };
const BLANK = { zh: '待补充（留白）', en: 'To be filled (no material yet)' };
const SEL = new Map(); // 会话内记住每个全景图 / 架构的选中项
const KEYS = ['diagram', 'detail', 'notes', 'sources'];
const IMG_EXPORTS = [['svg', 'SVG 矢量图', 'svg'], ['png', 'PNG 图片', 'png']];
const VIEWS = new Map(); // 会话内记住每张架构图的缩放

/** SVG 文本画成 PNG（2 倍清晰度，白底），返回 dataURL */
function svgToPng(svg, w, h, scale = 2) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = Math.round(w * scale); c.height = Math.round(h * scale);
        const g = c.getContext('2d');
        g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height);
        g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/png'));
      } catch (e) { URL.revokeObjectURL(url); reject(e); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('架构图无法转换为图片')); };
    img.src = url;
  });
}

export default function ArchView({ p, kind, lang, waits = null, onRead }) {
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

  // 🏗 架构图：与导出共用同一份 SVG（archsvg.js），放在缩放舞台中（Ctrl + 滚轮 / 拖动 / 缩放条 / 快捷键）
  const [svg, setSvg] = useState(null);
  const [svgErr, setSvgErr] = useState('');
  const svgBox = useRef(null);
  const downAt = useRef(null);
  const vKey = `${memKey}:${lang}`;
  const [view, setViewS] = useState(() => VIEWS.get(vKey) || FIT);
  const setView = React.useCallback((f) => setViewS((cur) => { const v = typeof f === 'function' ? f(cur) : f; VIEWS.set(vKey, v); return v; }), [vKey]);
  useEffect(() => { setViewS(VIEWS.get(vKey) || FIT); }, [vKey]);
  // 按面板大小挑画布宽度（窄面板多折行、字更大）；尺寸按 40px 取整并防抖
  const graphRef = useRef(null);
  const [fit, setFit] = useState(null);
  const f0 = useRef(false);
  useEffect(() => {
    const el = graphRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    let t = null;
    const ro = new ResizeObserver(() => {
      clearTimeout(t);
      t = setTimeout(() => { const r = el.getBoundingClientRect(); if (r.width > 40 && r.height > 40) setFit((f) => { const n = { w: Math.round(r.width / 40) * 40, h: Math.round(r.height / 40) * 40 }; return f && f.w === n.w && f.h === n.h ? f : n; }); }, f0.current ? 180 : 0);
      f0.current = true;
    });
    ro.observe(el);
    return () => { clearTimeout(t); ro.disconnect(); };
  }, []);
  const ver = `${p.id}|${p.updated || ''}|${kind}|${lang}|${unreadIds.join(',')}|${layers.length}|${fit ? `${fit.w}x${fit.h}` : ''}`;
  useEffect(() => {
    if (!fit) return undefined;
    let live = true;
    setSvgErr('');
    api.panoArchSvg(p.id, kind, lang, { fit }).then((r) => { if (live) setSvg(r); }).catch((e) => { if (live) { setSvg(null); setSvgErr(e.message || String(e)); } });
    return () => { live = false; };
  }, [ver]); // eslint-disable-line react-hooks/exhaustive-deps
  // 选中高亮：直接切换 SVG 元素的 class
  useEffect(() => {
    const el = svgBox.current;
    if (!el) return;
    el.querySelectorAll('.sel').forEach((n) => n.classList.remove('sel'));
    if (item) { const n = el.querySelector(`[data-node="${pre}${sel.l}i${sel.j}"]`); if (n) n.classList.add('sel'); }
    else if (layer) { const n = el.querySelector(`[data-layer="${sel.l}"]`); if (n) n.classList.add('sel'); }
  });
  const onSvgDown = (e) => { downAt.current = { x: e.clientX, y: e.clientY }; };
  const onSvgClick = (e) => {
    const d = downAt.current;
    if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return; // 拖动平移后不算点击
    const n = e.target.closest('[data-node]');
    if (n) {
      const m = /^[bt](\d+)i(\d+)$/.exec(n.getAttribute('data-node'));
      if (m && layers[+m[1]] && (layers[+m[1]].items || [])[+m[2]]) pickItem(+m[1], +m[2]);
      return;
    }
    const g = e.target.closest('[data-layer]');
    if (g) { const l = +g.getAttribute('data-layer'); if (layers[l]) setSel({ type: 'layer', l }); }
  };
  const km = useKeymap();
  const onKey = (e) => {
    if (isTyping(e)) return;
    const act = km.lut.get(comboOf(e));
    if (act === 'zoomIn') setView((v) => zoomBy(v, 1.25));
    else if (act === 'zoomOut') setView((v) => zoomBy(v, 1 / 1.25));
    else if (act === 'zoomFit') setView(FIT);
    else return;
    e.preventDefault(); e.stopPropagation();
  };
  const doExportImg = async (fmt, label, ext) => {
    const base = `${(inLang(p.title, lang) || p.topic || '全景图').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40)}_${NAME[kind]}_${lang === 'en' ? 'EN' : '中文'}`;
    const out = await api.saveFile(`${base}.${ext}`, ext, 'panorama');
    if (!out) return;
    try {
      let data = null;
      if (fmt === 'png') { const r = await api.panoArchSvg(p.id, kind, lang, { exportMode: true }); data = await svgToPng(r.svg, r.w, r.h); }
      const r = await pending('pano.export', `正在导出 ${label}`, () => api.panoExport(p.id, { format: fmt, kind, lang, out, data }));
      app.toast(`已导出${NAME[kind]}（${label}）：${String(r.path).split(/[\\/]/).pop()}`, 'info', { cat: '全景图', label: '在资源管理器中显示', link: { type: 'reveal', path: r.path } });
    } catch (e) { app.toast(e.message || String(e), 'error', { cat: '全景图' }); }
  };
  const diagram = (
    <div ref={graphRef} className={`arch-graph arch-${kind}`} tabIndex={0} onKeyDown={onKey}>
      {svg ? (
        <ZoomStage view={view} setView={setView} className="arch-zoom">
          <div ref={svgBox} className="arch-svgbox" onMouseDown={onSvgDown} onClick={onSvgClick} dangerouslySetInnerHTML={{ __html: svg.svg }} />
        </ZoomStage>
      ) : <div className="muted arch-loading">{svgErr || '…'}</div>}
    </div>
  );

  // 💬 架构解读
  const notesBody = notes.length ? (
    <ul className="arch-notes">
      {notes.map((n, k) => (
        <li key={k} className={`${n.unread ? 'unread' : ''}${note && sel.k === k ? ' on' : ''}`} onClick={() => pickNote(k)}>
          {n.unread ? <span className="pano-new" title="增量补充（点击标为已读）">新</span> : null}{inLang(n.text, lang)}{refBadges(n.refs)}
        </li>
      ))}
    </ul>
  ) : <div className="pano-blank arch-blank">{blank}</div>;

  // 📋 详情：组件 / 层 / 解读；什么都没选时为各层概况
  const related = (refs) => {
    const want = new Set(refs || []);
    const out = [];
    (p.dims || []).forEach((d) => (d.items || []).forEach((it) => { if ((it.refs || []).some((r) => want.has(r))) out.push({ dim: inLang(d.name, lang), text: inLang(it.text, lang), refs: it.refs }); }));
    return out.slice(0, 12);
  };
  let detail;
  if (item) {
    const rel = related(item.refs);
    detail = (
      <div className="arch-detail">
        <div className="arch-dk">{inLang(layer.name, lang)}</div>
        <h3>{item.unread ? <span className="pano-new">新</span> : null}{inLang(item.name, lang)}</h3>
        {inLang(item.desc, lang) ? <p>{inLang(item.desc, lang)}</p> : <p className="muted">—</p>}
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
        <p>{inLang(note.text, lang)}</p>
        <div className="arch-dk">来源</div>
        <div>{refBadges(note.refs)}</div>
      </div>
    );
  } else if (layer) {
    const items = layer.items || [];
    detail = (
      <div className="arch-detail">
        <h3>{inLang(layer.name, lang)} <span className="muted small">{items.length}</span></h3>
        {items.length ? <ul className="arch-rel">{items.map((it, j) => <li key={j} className="link-row" onClick={() => pickItem(sel.l, j)}><b>{inLang(it.name, lang)}</b>{inLang(it.desc, lang) ? <span className="muted">：{inLang(it.desc, lang)}</span> : null}{refBadges(it.refs)}</li>)}</ul> : <div className="pano-blank">{blank}</div>}
      </div>
    );
  } else {
    detail = (
      <div className="arch-detail">
        <ul className="arch-rel">
          {layers.map((l, i) => <li key={i} className="link-row" onClick={() => setSel({ type: 'layer', l: i })}><b>{inLang(l.name, lang)}</b> <span className={(l.items || []).length ? 'muted' : 'muted pano-blank-inline'}>{(l.items || []).length ? `${l.items.length}` : blank}</span></li>)}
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
      <ExportMenu items={IMG_EXPORTS} onExport={doExportImg} disabled={!svg || !!firstWait(waits)} waits={waits} label="⇩ 导出图 ▾" className="tiny ghost arch-exp" />
    </> },
    notes: { icon: '💬', title: '架构解读', body: notesBody, actions: notes.length ? <span className="muted small">{notes.length}</span> : null },
    detail: { icon: '📋', title: '详情', body: detail, actions: sel ? <button className="btn tiny ghost arch-clear" onClick={() => setSel(null)}>✕</button> : null },
    sources: { icon: '📚', title: `来源（${rows.length}）`, body: sources, actions: selRefs ? <button className="btn tiny ghost" onClick={() => setSel(null)}>全部</button> : null },
  };
  return <PanelGrid id={`arch-${kind}`} keys={KEYS} panels={panels} />;
}
