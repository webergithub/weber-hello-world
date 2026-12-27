import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, on, quietly } from '../../lib/api';
import { fmtTime } from '../../lib/format';
import { useApp } from '../../app/ctx';
import { useIncremental } from '../../lib/useIncremental';
import { usePageData } from '../../lib/usePageData';
import { comboOf, isTyping, keysLabel, useKeymap } from '../../lib/keymap';
import DataTable from '../../ui/DataTable';
import { RunCtl } from '../../ui/copy';
import { LastBar } from '../../ui/lastrun';
import { Thumb } from './ProcResult';

// AI 校验字体和排版（v4.4）：每页一行，左原版、右新版，点哪一版就用哪一版；大图窗口可翻页对照。
const CAT = { cat: 'AI 校验排版' };
const ST = { queued: ['等待中', ''], running: ['校验中', 'running'], done: ['有新版', 'done'], same: ['不用改', ''], failed: ['失败', 'failed'], stopped: ['未完成', ''] };
const FILTERS = [['all', '全部', () => true], ['done', '有新版', (p) => p.status === 'done'], ['same', '不用改', (p) => p.status === 'same'], ['bad', '失败 / 未完成', (p) => p.status === 'failed' || p.status === 'stopped']];
const isLive = (p) => p.status === 'queued' || p.status === 'running';

/** 一页的一版：which = old | new；有真实截图时用截图 */
const FixThumb = ({ p, which }) => <Thumb k={`fix|${p.id}|${which}|${which === 'new' ? p.at : ''}`} load={() => api.fixPage(p.id, which)} shot={p.status === 'done' && p.shot_new ? (which === 'new' ? p.shot_new : p.shot_old) : ''} />;
const NewPane = ({ p }) => {
  if (p.status === 'done') return <FixThumb p={p} which="new" />;
  const text = { queued: '等待中', running: '大模型正在校验…', same: '不需要修改', failed: p.error || '校验失败', stopped: '没有完成' }[p.status];
  return <div className="slide-box pp-thumb fx-none"><span className={p.status === 'failed' ? 'danger-fg small' : 'muted small'}>{p.status === 'running' && <i className="spin" />} {text}</span></div>;
};
const Notes = ({ p }) => (
  <>
    {p.summary && <div className="fx-sum">{p.summary}</div>}
    {p.issues.length > 0 && <ul>{p.issues.map((x, i) => <li key={i}><span className="tag tiny">{x.kind || '问题'}</span> {x.on ? `${x.on}：` : ''}{x.what}</li>)}</ul>}
    {p.changes.length > 0 && <details open><summary>实际改动（{p.changes.length}）</summary><ul>{p.changes.map((x, i) => <li key={i}><b>{x.name}</b> {x.what}</li>)}</ul></details>}
    {p.remain > 0 && p.status === 'done' && <div className="muted small">程序检查还有 {p.remain} 处可能的问题，请查看新版确认</div>}
  </>
);

function Redo({ p, onRedo }) {
  const [open, setOpen] = useState(false); const [note, setNote] = useState(p.note || '');
  const go = () => { setOpen(false); onRedo([p.id], note); };
  if (!open) return <button className="btn tiny" disabled={isLive(p)} onClick={() => setOpen(true)}>↻ 重做…</button>;
  return <span className="fx-redo"><input className="input" autoFocus value={note} maxLength={500} placeholder="补充要求（可不填），如：标题再大一点" onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) go(); if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } }} /><button className="btn tiny primary" onClick={go}>重做</button><button className="btn tiny" onClick={() => setOpen(false)}>取消</button></span>;
}

/** 大图对照窗口：左原版、右新版，点击选用；翻页、关闭用快捷键设置中的按键 */
function Compare({ pages, at, name, onNav, onChoose, onRedo, onClose }) {
  const keys = useKeymap(); const p = pages[at]; const n = pages.length;
  const ref = useRef({}); ref.current = { at, n, onNav, onClose };
  useEffect(() => {
    const k = (e) => {
      if (isTyping(e.target)) return;
      const a = keys.lut.get(comboOf(e)), c = ref.current; const go = (i) => c.onNav(Math.min(c.n - 1, Math.max(0, i)));
      if (a === 'next') go(c.at + 1); else if (a === 'prev') go(c.at - 1); else if (a === 'first') go(0); else if (a === 'last') go(c.n - 1); else if (a === 'close') c.onClose(); else return;
      e.preventDefault(); e.stopPropagation();
    };
    window.addEventListener('keydown', k, true); return () => window.removeEventListener('keydown', k, true);
  }, [keys]);
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal pp-viewer fx-compare" data-noopen onClick={(e) => e.stopPropagation()}>
        <div className="detail-head">
          <div className="dh-title">第 {p.no} 页</div><span className="muted small ellipsis">{name(p)}</span><div className="spacer" /><Redo key={p.id} p={p} onRedo={onRedo} />
          <button className="btn small" disabled={at <= 0} title={keysLabel(keys.map, 'prev')} onClick={() => onNav(at - 1)}>‹ 上一页</button><span className="muted small">{at + 1} / {n}</span><button className="btn small" disabled={at >= n - 1} title={keysLabel(keys.map, 'next')} onClick={() => onNav(at + 1)}>下一页 ›</button>
          <button className="icon-btn" title={keysLabel(keys.map, 'close')} onClick={onClose}>✕</button>
        </div>
        <div className="fx-big"><Pair p={p} onChoose={onChoose} /></div>
        <div className="fx-notes"><Notes p={p} /></div>
      </div>
    </div>
  );
}
const Pair = ({ p, onChoose }) => (
  <>
    <button className={`fx-pane ${p.choice === 'old' ? 'on' : ''}`} data-choice="old" onClick={() => onChoose([p.id], 'old')}><span className="fx-cap"><i>{p.choice === 'old' ? '●' : '○'}</i> 原版</span><FixThumb p={p} which="old" /></button>
    <button className={`fx-pane ${p.choice === 'new' ? 'on' : ''}`} data-choice="new" disabled={p.status !== 'done'} onClick={() => onChoose([p.id], 'new')}><span className="fx-cap"><i>{p.choice === 'new' ? '●' : '○'}</i> 新版</span><NewPane p={p} /></button>
  </>
);

function FixRun({ id, last, set, setFix, onBack, onMade, onRerun }) {
  const app = useApp();
  const [r, setR] = useState(null); const [err, setErr] = useState('');
  const [flt, setFlt] = useState('all'); const [at, setAt] = useState(null); const [making, setMaking] = useState(false);
  const wait = useRef(null);
  const load = () => quietly(() => api.fixGet(id)).then(setR).catch((e) => setErr(e.message));
  useEffect(() => { setR(null); setErr(''); load(); const soon = () => { if (!wait.current) wait.current = setTimeout(() => { wait.current = null; load(); }, 200); };
    const offs = [on('pptFix', (d) => { if (d.run === id) soon(); }), on('jobs', soon)]; return () => { offs.forEach((f) => f()); clearTimeout(wait.current); wait.current = null; }; }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const pages = useMemo(() => (r ? r.pages.filter(FILTERS.find(([k]) => k === flt)[2]) : []), [r, flt]);
  const { items, sentinel } = useIncremental(pages, { step: 12, resetKey: `${id}|${flt}` });
  if (err) return <div className="pad"><button className="btn small" onClick={onBack}>← 返回</button> <span className="danger-fg">{err}</span></div>;
  if (!r) return <div className="muted pad">正在读取…</div>;
  const s = r.stats, job = r.job; const name = (p) => r.files[p.file].name;
  const fail = (e) => app.toast(e.message, 'error', CAT);
  const choose = (ids, c) => { const m = new Set(ids); setR((x) => ({ ...x, pages: x.pages.map((p) => (m.has(p.id) && (c === 'old' || p.status === 'done') ? { ...p, choice: c } : p)) })); api.fixChoose(ids, c).then(load).catch(fail); };
  const redo = (ids, note) => api.fixRedo(id, ids, note).then(load).catch(fail);
  const act = (a) => api.jobsAct([job.id], a).then(load).catch(fail);
  const picked = r.pages.filter((p) => p.choice === 'new' && p.status === 'done').length; const done = s.total - s.todo;
  const make = async () => {
    setMaking(true);
    try { const x = await quietly(() => api.fixMake(id, { dir: set.where === 'dir' ? set.dir : '', library: !!set.lib })); app.toast(`已生成 ${x.rows.length === 1 ? x.rows[0].name : `${x.rows.length} 份 PPT`}`, 'info', { ...CAT, label: '在资源管理器中显示', link: { type: 'reveal', path: x.rows[0].path } }); onMade(x.rows); } catch (e) { fail(e); } finally { setMaking(false); }
  };
  const pickDir = async () => { const d = await api.selectDir('选择输出目录', true); if (d && d[0]) setFix({ where: 'dir', dir: d[0] }); };
  return (
    <div className="pp-result fx-run">
      {at != null && r.pages.find((p) => p.id === at) && <Compare pages={r.pages} at={r.pages.findIndex((p) => p.id === at)} name={name} onNav={(i) => setAt(r.pages[i].id)} onChoose={choose} onRedo={redo} onClose={() => setAt(null)} />}
      {last && <LastBar r={last} disabled={!!job} onRerun={onRerun} />}
      <div className="pp-res-head">
        <button className="btn small" onClick={onBack}>← 返回</button><b className="ellipsis" title={r.files.map((f) => f.path).join('\n')}>{r.title}</b>
        <span className="muted small">{fmtTime(r.at)}{r.opts.note ? ` · ${r.opts.note}` : ''}</span><div className="spacer" />
        {job ? <><span className="small muted">{job.status === 'queued' ? '排队中' : job.status === 'paused' ? '已暂停' : '校验中'} {done} / {s.total} 页</span>{job.status !== 'queued' ? <RunCtl job={{ paused: ['paused', 'pausing'].includes(job.status), cancelling: job.status === 'stopping' }} onPause={() => act('pause')} onResume={() => act('resume')} onStop={() => act('stop')} /> : <button className="btn small danger" onClick={() => act('stop')}>⏹ 中止</button>}</>
          : s.stopped + s.failed > 0 && <button className="btn small primary" onClick={() => redo(null)}>▶ 继续未完成的 {s.stopped + s.failed} 页</button>}
      </div>
      {job && <div className="pp-prog-bar"><i style={{ width: `${Math.round((done / Math.max(1, s.total)) * 100)}%` }} /></div>}
      <div className="pp-res-tabs fx-bar">
        <div className="seg">{FILTERS.map(([k, l, f]) => <button key={k} className={flt === k ? 'on' : ''} onClick={() => setFlt(k)}>{l}（{r.pages.filter(f).length}）</button>)}</div>
        <button className="btn small" disabled={!s.changed} onClick={() => choose(r.pages.filter((p) => p.status === 'done').map((p) => p.id), 'new')}>全部用新版</button>
        <button className="btn small" disabled={!picked} onClick={() => choose(r.pages.map((p) => p.id), 'old')}>全部用原版</button>
        <div className="spacer" />
        <div className="seg"><button className={set.where !== 'dir' ? 'on' : ''} onClick={() => setFix({ where: 'same' })}>原目录</button><button className={set.where === 'dir' ? 'on' : ''} title={set.dir} onClick={pickDir}>指定目录…</button></div>
        <label className="chk small"><input type="checkbox" checked={!!set.lib} onChange={(e) => setFix({ lib: e.target.checked })} /> 结果加入资料库</label>
        <button className="btn primary" disabled={!picked || making} onClick={make}>{making ? '正在生成…' : `💾 生成 PPT（${picked} 页用新版）`}</button>
      </div>
      <div className="fx-list" data-noopen>
        {items.map((p) => (
          <div key={p.id} className="fx-row" data-page={p.no}>
            <div className="fx-row-h small"><b>第 {p.no} 页</b><span className="ellipsis">{p.title}</span>{r.files.length > 1 && <span className="muted ellipsis">{name(p)}</span>}<span className={`status s-${ST[p.status][1] || 'pending'}`}>{ST[p.status][0]}</span><span className="spacer" /><Redo p={p} onRedo={redo} /><button className="btn tiny" onClick={() => setAt(p.id)}>🔍 放大对照</button></div>
            <div className="fx-row-b"><Pair p={p} onChoose={choose} /><div className="fx-side small"><Notes p={p} /></div></div>
          </div>
        ))}{sentinel}
        {!pages.length && <div className="muted pad">没有这类页面</div>}
      </div>
    </div>
  );
}

/** 校验记录列表 / 一次校验的结果；run = null 时显示列表 */
export default function FixView({ run, last, set, setFix, onOpen, onMade, onRerun }) {
  const app = useApp();
  const list = usePageData('ppt.fix', () => api.fixList(), { light: true });
  const [sel, setSel] = useState(() => new Set());
  useEffect(() => on('pptFix', () => quietly(list.reload)), []); // eslint-disable-line react-hooks/exhaustive-deps
  if (run) return <FixRun key={run} id={run} last={last} set={set} setFix={setFix} onBack={() => { onOpen(null); list.reload(); }} onMade={onMade} onRerun={onRerun} />;
  const cols = [
    { key: 'at', label: '时间', type: 'date', className: 'small nowrap', render: (x) => fmtTime(x.at) },
    { key: 'title', label: '文件', filterList: (x) => x.files, render: (x) => <span className="link" title={x.files.join('\n')} onClick={() => onOpen(x.id)}>{x.title}</span> },
    { key: 'total', label: '页数', type: 'number' },
    { key: 'changed', label: '有新版', type: 'number' },
    { key: 'picked', label: '选用新版', type: 'number' },
    { key: 'same', label: '不用改', type: 'number' },
    { key: 'failed', label: '失败', type: 'number', render: (x) => x.failed || '' },
    { key: 'state', label: '状态', sort: (x) => x.todo, filterValue: (x) => (x.todo ? '校验中' : x.stopped ? '未完成' : '完成'), render: (x) => (x.todo ? <span className="status s-running">校验中 {x.total - x.todo} / {x.total}</span> : x.stopped ? <span className="status">未完成</span> : <span className="status s-done">完成</span>) },
    { key: 'outs', label: '生成次数', type: 'number', render: (x) => x.outs || '' },
    { key: 'note', label: '补充要求' },
    { key: 'actions', label: '操作', nosort: true, nofilter: true, render: (x) => <button className="btn tiny primary" onClick={() => onOpen(x.id)}>查看</button> },
  ];
  const del = async () => { if (!confirm(`删除 ${sel.size} 条校验记录？（移到回收站，可还原；生成的文件不受影响）`)) return; try { await api.fixRemove([...sel]); setSel(new Set()); list.reload(); } catch (e) { app.toast(e.message, 'error', CAT); } };
  return <div className="tab-body pad flex-col"><DataTable id="pptFix" columns={cols} rows={list.data || []} rowKey={(x) => x.id} defaultSort={{ k: 'at', d: -1 }} empty="还没有校验记录" selectable selected={sel} onSelect={setSel} actions={<button className="btn small" disabled={!sel.size} onClick={del}>删除记录</button>} /></div>;
}
