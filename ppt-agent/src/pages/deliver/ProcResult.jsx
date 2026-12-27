import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, on, quietly, assetUrl } from '../../lib/api';
import { fmtSize } from '../../lib/format';
import { useApp } from '../../app/ctx';
import { useIncremental } from '../../lib/useIncremental';
import { comboOf, isTyping, keysLabel, useKeymap } from '../../lib/keymap';
import DataTable from '../../ui/DataTable';
import { HtmlSlide } from '../viewer/SlidePreview';
import { CopyBtn } from '../../ui/copy';

// ---------- 页面缩略图：进入可视区才读取 ----------
export const THUMBS = new Map();
/** 默认读 PPT 文件的一页；k + load = 自己的缓存键与读取方法（AI 校验的新旧版） */
export function Thumb({ path, no, rev = '', shot = '', k: own = '', load = null }) {
  const [noShot, setNoShot] = useState(false);
  useEffect(() => setNoShot(false), [shot]);
  const real = shot && !noShot;
  const k = own || `${path}|${no}|${rev}`;
  const [d, setD] = useState(() => THUMBS.get(k) || null);
  const ref = useRef(null);
  useEffect(() => {
    if (real) return undefined; // 有真实截图
    if (THUMBS.has(k)) { setD(THUMBS.get(k)); return undefined; }
    setD(null);
    let off = false;
    const io = new IntersectionObserver((es) => {
      if (!es.some((e) => e.isIntersecting)) return;
      io.disconnect();
      quietly(load || (() => api.procPage(path, no))).then((x) => { THUMBS.set(k, x); if (THUMBS.size > 300) THUMBS.delete(THUMBS.keys().next().value); if (!off) setD(x); }).catch((e) => { if (!off) setD({ error: e.message }); });
    }, { rootMargin: '300px' });
    if (ref.current) io.observe(ref.current);
    return () => { off = true; io.disconnect(); };
  }, [k, real]); // eslint-disable-line react-hooks/exhaustive-deps
  const L = d && d.layout;
  if (real) return <div className="slide-box pp-thumb"><img src={assetUrl('thumb', shot)} alt="" loading="lazy" draggable={false} onError={() => setNoShot(true)} /></div>;
  return (
    <div ref={ref} className="slide-box pp-thumb" style={{ aspectRatio: L ? `${L.w / L.h}` : '16/9' }}>
      {!d ? null : d.error ? <span className="muted small">{d.error}</span> : d.thumb ? <img src={assetUrl('thumb', d.thumb)} alt="" loading="lazy" draggable={false} /> : L ? <HtmlSlide layout={L} /> : <span className="muted small">{d.title}</span>}
    </div>
  );
}


const DIR_LABEL = { toLight: '白底', toDark: '黑底' };
const STATE = { short: '已精简', left: '未译出' };
const issueText = (x) => `${x.kind}：${x.why}${x.fix.length ? ` → ${x.fix.join('，')}` : ''}${x.left ? '（仍放不下）' : ''}`;

/** 大图查看处理后的页面：只看新结果 / 前后对照；翻页、关闭用快捷键设置中的按键 */
function PageViewer({ r, pages, at, both, setBoth, pairs, issues, onNav, onClose }) {
  const keys = useKeymap();
  const p = pages[at]; const n = pages.length;
  const ref = useRef({}); ref.current = { at, n, onNav, onClose };
  useEffect(() => {
    const k = (e) => {
      if (isTyping(e.target)) return;
      const a = keys.lut.get(comboOf(e)), c = ref.current; const go = (i) => c.onNav(Math.min(c.n - 1, Math.max(0, i)));
      if (a === 'next') go(c.at + 1); else if (a === 'prev') go(c.at - 1); else if (a === 'first') go(0); else if (a === 'last') go(c.n - 1); else if (a === 'close') c.onClose(); else return;
      e.preventDefault(); e.stopPropagation();
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [keys]);
  const rows = pairs.filter((x) => x.page === p.out), iss = issues.filter((x) => x.page === p.out);
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal pp-viewer" data-noopen onClick={(e) => e.stopPropagation()}>
        <div className="detail-head">
          <div className="dh-title">第 {p.out} 页</div><span className="muted small ellipsis" title={r.path}>{r.name}</span><div className="spacer" />
          <div className="seg"><button className={!both ? 'on' : ''} onClick={() => setBoth(false)}>新结果</button><button className={both ? 'on' : ''} onClick={() => setBoth(true)}>前后对照</button></div>
          <button className="btn small" disabled={at <= 0} title={keysLabel(keys.map, 'prev')} onClick={() => onNav(at - 1)}>‹ 上一页</button><span className="muted small">{at + 1} / {n}</span><button className="btn small" disabled={at >= n - 1} title={keysLabel(keys.map, 'next')} onClick={() => onNav(at + 1)}>下一页 ›</button>
          <button className="icon-btn" title={keysLabel(keys.map, 'close')} onClick={onClose}>✕</button>
        </div>
        <div className={`pp-viewer-body ${rows.length || iss.length ? '' : 'solo'}`}>
          <div className={`pp-viewer-slides ${both ? 'both' : ''}`}>
            {both && <div><div className="small muted ellipsis" title={p.path}>处理前 · {p.file} 第 {p.idx} 页</div><Thumb path={p.path} no={p.idx} /></div>}
            <div>{both && <div className="small muted">处理后</div>}<Thumb path={r.path} no={p.out} rev={r.size} shot={p.shot} /></div>
          </div>
          {(rows.length > 0 || iss.length > 0) && <div className="pp-viewer-text">
            {iss.map((x, i) => <div key={i} className={`pp-issue small ${x.left ? 'left' : ''}`}><b>{x.left ? '⚠' : '✔'}</b> {issueText(x)}</div>)}
            {rows.map((x) => <div key={x.key} className="pp-pairline"><div className="small muted">{x.src}</div><div>{x.dst || <span className="danger-fg">未译出</span>}{x.state === 'short' && <span className="tag tiny" title={`精简前：${x.long}`}>已精简</span>}</div></div>)}
          </div>}
        </div>
      </div>
    </div>
  );
}

/** 一次处理的结果：处理后的新页面（默认）/ 前后对照 / 译文 / 排版检查；ids = 同一批生成的几份输出 */
export default function ProcResult({ id, ids = [], names = {}, onPick, onBack }) {
  const app = useApp();
  const [r, setR] = useState(null);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState('new');
  const [pairs, setPairs] = useState([]);
  const [at, setAt] = useState(null);
  const [both, setBoth] = useState(false);
  const load = () => api.convertHistoryResult(id).then(setR).catch((e) => setErr(e.message));
  useEffect(() => { setR(null); setErr(''); setTab('new'); setPairs([]); setAt(null); load(); api.procPairs(id).then(setPairs).catch(() => {}); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => on('pptProc', (d) => { if (d.shots === id || d.imported === id) quietly(load); }), [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const issues = (r && r.layout && r.layout.issues) || [];
  const all = useMemo(() => {
    if (!r) return [];
    const mark = new Map(); for (const x of (r.layout && r.layout.issues) || []) { const m = mark.get(x.page) || { fixed: 0, left: 0 }; if (x.left) m.left++; else m.fixed++; mark.set(x.page, m); }
    const bad = new Set(((r.verify && r.verify.failed) || []).map((c) => c.idx));
    return (r.sources || []).map((s, i) => ({ ...s, out: i + 1, shot: r.thumbs && r.thumbs[i], bad: bad.has(i + 1), on: s.on === undefined ? !!(s.dir && s.dir !== 'keep') : s.on, ...(mark.get(i + 1) || {}) }));
  }, [r]);
  const done = useMemo(() => all.filter((p) => p.on), [all]);
  const view = (tab === 'text' && !(r && r.translate)) || (tab === 'check' && !(r && r.layout)) ? 'new' : tab;
  const pages = view === 'both' ? done : all;
  const { items, sentinel } = useIncremental(pages, { step: 24, resetKey: `${id}|${view}` });
  if (err) return <div className="pad"><button className="btn small" onClick={onBack}>← 返回</button> <span className="danger-fg">{err}</span></div>;
  if (!r) return <div className="muted pad">正在读取…</div>;
  const badNo = all.filter((p) => p.bad).map((p) => p.out);
  const open = (out, cmp) => { setAt(all.findIndex((p) => p.out === out)); setBoth(cmp); };
  const T = r.translate, L = r.layout;
  const addLib = () => api.procImportNow(id).then(load).catch((e) => app.toast(e.message, 'error', { cat: 'PPT 处理' }));
  const stat = [fmtSize(r.size), `${all.length || r.slides} 页`, T && `译为${T.name} ${T.done} 段`, r.fix ? `AI 校正 ${r.fix.pages.length} 页` : '', r.converted ? `转换底色 ${r.converted} 页` : '', r.runs ? `统一字体 ${r.runs} 处` : '', r.verify && r.verify.total ? `底色校验 ${r.verify.ok}/${r.verify.total}` : ''].filter(Boolean).join(' · ');
  const marks = (p) => <>{p.on && DIR_LABEL[p.dir] && <span className="tag tiny">{DIR_LABEL[p.dir]}</span>}{p.fixed > 0 && <span className="tag tiny ok" title={issues.filter((x) => x.page === p.out && !x.left).map(issueText).join('\n')}>排版已修正 {p.fixed}</span>}{p.left > 0 && <span className="tag tiny warn" title={issues.filter((x) => x.page === p.out && x.left).map(issueText).join('\n')}>放不下 {p.left}</span>}{p.bad && <span className="tag tiny warn">底色未达到</span>}</>;
  const pageBtn = (x) => <button className="btn tiny" onClick={() => open(x.page, true)}>第 {x.page} 页</button>;
  const textCols = [
    { key: 'page', label: '页码', type: 'number', className: 'nowrap', render: (x) => (x.page ? pageBtn(x) : '版式') },
    { key: 'kind', label: '类型', className: 'nowrap' },
    { key: 'src', label: '原文', render: (x) => <span title={x.src}>{x.src}</span> },
    { key: 'dst', label: '译文', render: (x) => <span title={x.dst}>{x.dst}</span> },
    { key: 'long', label: '精简前', hidden: true, render: (x) => x.long || '' },
    { key: 'state', label: '状态', className: 'nowrap', filterValue: (x) => STATE[x.state] || '已翻译', render: (x) => <span className={`tag tiny ${x.state === 'left' ? 'warn' : x.state ? '' : 'ok'}`}>{STATE[x.state] || '已翻译'}</span> },
  ];
  const checkCols = [
    { key: 'page', label: '页码', type: 'number', className: 'nowrap', render: pageBtn },
    { key: 'kind', label: '类型', className: 'nowrap' },
    { key: 'why', label: '问题' },
    { key: 'fix', label: '修正', filterList: (x) => x.fix.map((f) => f.replace(/ .*/, '')), sort: (x) => x.fix.join(), render: (x) => x.fix.join('，') },
    { key: 'left', label: '结果', className: 'nowrap', filterValue: (x) => (x.left ? '仍放不下' : '已修正'), sort: (x) => (x.left ? 0 : 1), render: (x) => <span className={`tag tiny ${x.left ? 'warn' : 'ok'}`}>{x.left ? '仍放不下' : '已修正'}</span> },
    { key: 'text', label: '文字', render: (x) => <span title={x.text}>{x.text}</span> },
  ];
  return (
    <div className="pp-result">
      {at != null && at >= 0 && all[at] && <PageViewer r={r} pages={all} at={at} both={both} setBoth={setBoth} pairs={pairs} issues={issues} onNav={setAt} onClose={() => setAt(null)} />}
      <div className="pp-res-head">
        <button className="btn small" onClick={onBack}>← 返回</button>
        {ids.length > 1 ? <select className="input pp-res-pick" value={id} title={r.path} onChange={(e) => onPick(Number(e.target.value))}>{ids.map((x) => <option key={x} value={x}>{names[x] || x}</option>)}</select> : <b className="ellipsis" title={r.path}>{r.name || r.path.split(/[\\/]/).pop()}</b>}
        <span className="muted small">{stat}</span>
        <div className="spacer" />
        {r.library === 'wait' ? <span className="tag">正在加入资料库…</span> : !r.fileId && <>{r.library === 'failed' && <span className="tag warn" title={r.libraryError}>加入资料库失败</span>}<button className="btn small" onClick={addLib}>🗂 {r.library === 'failed' ? '重新加入资料库' : '加入资料库'}</button></>}
        {r.fileId && <button className="btn small" onClick={() => app.openFile(r.fileId)}>⛶ 逐页浏览</button>}
        <button className="btn small ghost" title="在资源管理器中显示" onClick={() => api.showItem(r.path)}>📂</button><button className="btn small primary" onClick={() => api.openPath(r.path)}>打开 PPT</button>
      </div>
      <div className="pp-res-tabs">
        <div className="seg">
          <button className={view === 'new' ? 'on' : ''} onClick={() => setTab('new')}>新结果（{all.length}）</button>
          <button className={view === 'both' ? 'on' : ''} onClick={() => setTab('both')}>前后对照（{done.length}）</button>
          {T && <button className={view === 'text' ? 'on' : ''} onClick={() => setTab('text')}>译文（{pairs.length}）</button>}
          {L && <button className={view === 'check' ? 'on' : ''} onClick={() => setTab('check')}>排版检查（{issues.length}）</button>}
        </div>
        {L && <span className="small muted">检查 {L.pages} 页，{issues.length ? `修正 ${L.fixed} 处${L.left ? `，${L.left} 处仍放不下` : ''}` : '没有发现问题'}</span>}
        {T && T.left > 0 && <span className="small danger-fg">{T.left} 段没有译出，保留原文</span>}
        <div className="spacer" />
        {view === 'text' && pairs.length > 0 && <CopyBtn className="btn small" label="复制全部" cat="PPT 处理" text={() => pairs.map((x) => `${x.page}\t${x.src}\t${x.dst}`).join('\n')} />}
      </div>
      {badNo.length > 0 && <div className="notice danger">第 {badNo.join('、')} 页没有达到目标底色（整页图片、或文字在图片中）。可在“转换规则”中调整整页背景图判定后重试。</div>}
      {view === 'new' && <div className="pp-news" data-noopen>{items.map((p) => (
        <div key={p.out} className={`pp-new ${p.left || p.bad ? 'bad' : ''}`} data-out={p.out} onClick={() => open(p.out, false)}>
          <Thumb path={r.path} no={p.out} rev={r.size} shot={p.shot} />
          <div className="pp-card-m small"><b>{p.out}</b>{!p.on && <span className="muted">未处理</span>}{marks(p)}</div>
        </div>))}{sentinel}</div>}
      {view === 'both' && <div className="pp-pairs" data-noopen>{items.map((p) => (
        <div key={p.out} className={`pp-pair ${p.left || p.bad ? 'bad' : ''}`} data-out={p.out} onClick={() => open(p.out, true)}>
          <div><Thumb path={p.path} no={p.idx} /><div className="small muted ellipsis" title={p.path}>处理前 · {p.file} 第 {p.idx} 页</div></div>
          <div><Thumb path={r.path} no={p.out} rev={r.size} shot={p.shot} /><div className="pp-card-m small">处理后 · 第 {p.out} 页 {marks(p)}</div></div>
        </div>))}{sentinel}</div>}
      {view === 'text' && <div className="pp-res-table"><DataTable id="procPairs" columns={textCols} rows={pairs} rowKey={(x) => `${x.page}|${x.key}`} empty="没有译文" /></div>}
      {view === 'check' && <div className="pp-res-table"><DataTable id="procChecks" columns={checkCols} rows={issues} rowKey={(x) => `${x.page}|${x.key}|${x.kind}`} empty="没有发现问题" /></div>}
    </div>
  );
}
