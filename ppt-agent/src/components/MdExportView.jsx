import React, { useEffect, useMemo, useState } from 'react';
import { api, on, KIND_LABEL } from '../api';
import { useApp } from '../ctx';
import DataTable from './DataTable';
import { LibraryPicker } from './MergeView';
import RefreshBar from './RefreshBar';
import { usePageRefresh } from '../usePageData';
import { WaitBtn, WaitTip, firstWait, pending, usePending } from '../waits';
import { LastBar, findLast } from '../lastrun';

// 导出 Markdown（v3.26）：选择文件（整份）或其中的页面，合并为一份 .md / 每个文件一份 / 每页一份
// 列表：files = [{ id, name, path, kind, slides: [{ id, idx, title, hidden, theme, edited }] }]，pick[fileId] = Set(页面 id)
const OPT_KEY = 'ppta.mdexport';
const MODES = [['one', '合并为一份'], ['file', '每个文件一份'], ['page', '每页一份']];
const MEM = { files: [], pick: {}, cur: null, results: [], seen: null };
const readOpts = () => { try { return { mode: 'one', notes: true, source: true, title: '', ...JSON.parse(localStorage.getItem(OPT_KEY) || '{}') }; } catch { return { mode: 'one', notes: true, source: true, title: '' }; } };
const unitOf = (f) => (f.kind === 'word' ? '节' : '页');
const base = (p) => String(p || '').split(/[\\/]/).pop();

export default function MdExportView() {
  const app = useApp();
  const [files, setFilesS] = useState(MEM.files);
  const [pick, setPickS] = useState(MEM.pick);
  const [curId, setCurS] = useState(MEM.cur);
  const [results, setResults] = useState(MEM.results);
  const [opts, setOptsS] = useState(readOpts);
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(null); // null | { done, total }
  const setFiles = (v) => { MEM.files = v; setFilesS(v); };
  const setPick = (v) => { MEM.pick = v; setPickS(v); };
  const setCur = (v) => { MEM.cur = v; setCurS(v); };
  const setOpts = (p) => setOptsS((o) => { const n = { ...o, ...p }; try { localStorage.setItem(OPT_KEY, JSON.stringify(n)); } catch { /* ignore */ } return n; });

  // 加入文件：fileIds 整份选中；slideGroups = [{ fileId, slideIds }] 只选这些页
  const add = (o) => pending('mdexport.add', '正在读取文件', () => addNow(o));
  const resolve = (ids) => pending('mdexport.add', '正在整理所选页面', () => api.mdExportResolve(ids));
  const addNow = async ({ fileIds = [], slideGroups = [] }) => {
    const want = [...new Set([...fileIds, ...slideGroups.map((g) => g.fileId)].map(Number))];
    if (!want.length) return;
    const rows = await api.mdExportFiles(want);
    const have = new Map(MEM.files.map((f) => [f.id, f]));
    const nextPick = { ...MEM.pick };
    const bySlides = new Map(slideGroups.map((g) => [Number(g.fileId), g.slideIds.map(Number)]));
    let added = 0;
    for (const f of rows) {
      if (!have.has(f.id)) { have.set(f.id, f); added++; }
      const prev = nextPick[f.id] ? new Set(nextPick[f.id]) : new Set();
      if (bySlides.has(f.id)) { const ok = new Set(f.slides.map((s) => s.id)); for (const id of bySlides.get(f.id)) if (ok.has(id)) prev.add(id); } else for (const s of f.slides) prev.add(s.id);
      nextPick[f.id] = prev;
    }
    setFiles([...have.values()]);
    setPick(nextPick);
    if (!MEM.cur && rows[0]) setCur(rows[0].id);
    if (rows.length) app.toast(`已加入 ${rows.length} 个文件${added < rows.length ? `（${rows.length - added} 个已在列表中，合并了所选页面）` : ''}`, 'info', { cat: '导出 Markdown' });
  };

  // ↻ 刷新：重新读取列表中文件的页面（选择不变；已不在资料库的文件移出列表）
  usePageRefresh(async () => { if (MEM.files.length) setFiles(await api.mdExportFiles(MEM.files.map((f) => f.id))); });
  // 从其他页面发送过来：app.go({ type: 'mdexport', fileIds | slideIds, at })
  const v = app.view && app.view.type === 'mdexport' ? app.view : null;
  useEffect(() => {
    if (!v || (!v.fileIds && !v.slideIds) || MEM.seen === v) return;
    MEM.seen = v;
    (async () => {
      const slideGroups = v.slideIds && v.slideIds.length ? await resolve(v.slideIds) : [];
      await add({ fileIds: v.fileIds || [], slideGroups });
    })().catch((e) => app.toast(e.message, 'error', { cat: '导出 Markdown' }));
  }, [v]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => on('mdExport', (e) => setBusy({ done: e.done, total: e.total })), []);
  // 文件没读完、上一次导出没做完时不能导出（离开页面再回来也知道，v3.39）
  const running = usePending('mdexport.run');
  const adding = usePending('mdexport.add');
  const wait = firstWait([adding, running && { ...running, ...(busy || {}) }]);

  const cur = files.find((f) => f.id === curId) || null;
  const picked = (f) => (pick[f.id] ? f.slides.filter((s) => pick[f.id].has(s.id)).length : 0);
  const total = useMemo(() => files.reduce((n, f) => n + picked(f), 0), [files, pick]); // eslint-disable-line react-hooks/exhaustive-deps
  const usedFiles = files.filter((f) => picked(f) > 0);
  const removeFiles = (ids) => {
    const s = new Set(ids);
    const left = files.filter((f) => !s.has(f.id));
    const np = { ...pick }; for (const id of ids) delete np[id];
    setFiles(left); setPick(np);
    if (s.has(curId)) setCur(left[0] ? left[0].id : null);
  };
  const setFilePick = (fid, set) => setPick({ ...pick, [fid]: set });
  const allFiles = (on2) => { const np = {}; for (const f of files) np[f.id] = on2 ? new Set(f.slides.map((s) => s.id)) : new Set(); setPick(np); };

  const [last, setLast] = useState(null); // 相同内容的上次导出
  useEffect(() => { setLast(null); }, [files, pick, opts]);
  const run = async (force = false) => {
    const items = usedFiles.map((f) => { const n = picked(f); return { fileId: f.id, slideIds: n === f.slides.length ? null : f.slides.filter((s) => pick[f.id].has(s.id)).map((s) => s.id) }; });
    const title = opts.title.trim() || (usedFiles.length === 1 ? base(usedFiles[0].name).replace(/\.[^.]+$/, '') : `导出_${usedFiles.length}个文件_${total}页`);
    if (force !== true) {
      const l = await findLast('mdexport', { items, mode: opts.mode, notes: opts.notes, source: opts.source, title });
      if (l) { const row = { ...l.data, id: Date.now(), at: l.at, index: l.data.index || null }; MEM.results = [row, ...MEM.results.filter((x) => x.path !== row.path)].slice(0, 50); setResults(MEM.results); setLast({ at: l.at, changed: l.changed }); return; }
    }
    setLast(null);
    let out;
    if (opts.mode === 'one') out = await api.saveFile(`${title.replace(/[\\/:*?"<>|]/g, '_')}.md`, 'md', 'mdexport');
    else { const d = await api.selectDir('选择保存 Markdown 的文件夹', true); out = d && d[0]; }
    if (!out) return;
    setBusy({ done: 0, total });
    try {
      const r = await pending('mdexport.run', '正在导出', () => api.mdExport(items, { mode: opts.mode, out, notes: opts.notes, source: opts.source, title }));
      const row = { id: Date.now(), at: Date.now(), path: r.path, index: r.index || null, mode: r.mode, pages: r.pages, files: r.files, fileCount: r.fileCount };
      MEM.results = [row, ...MEM.results].slice(0, 50); setResults(MEM.results);
      app.toast(`已导出 Markdown：${r.fileCount} 个文件 ${r.pages} 页${r.mode === 'one' ? '' : `，共 ${r.files} 份`}`, 'info', { cat: '导出 Markdown', label: '在资源管理器中显示', link: { type: 'reveal', path: r.index || r.path } });
    } catch (e) { app.toast(e.message, 'error', { cat: '导出 Markdown' }); }
    finally { setBusy(null); }
  };

  const fileCols = [
    { key: 'name', label: '文件名', render: (f) => <span title={f.path}>{f.name}</span> },
    { key: 'kind', label: '类型', sort: (f) => f.kind, filterValue: (f) => KIND_LABEL[f.kind] || f.kind, render: (f) => KIND_LABEL[f.kind] || f.kind },
    { key: 'pick', label: '已选', type: 'number', sort: (f) => picked(f), filterValue: (f) => picked(f), className: 'nowrap', render: (f) => { const n = picked(f); return <span className={n ? (n === f.slides.length ? 'ok' : '') : 'muted'}>{n === f.slides.length ? `全部 ${n}` : `${n} / ${f.slides.length}`} {unitOf(f)}</span>; } },
    { key: 'ops', label: '', nosort: true, nofilter: true, className: 'nowrap', render: (f) => <><button className="btn tiny ghost" title="在资源管理器中显示" onClick={(e) => { e.stopPropagation(); api.showItem(f.path); }}>📂</button><button className="btn tiny ghost" title="从列表移除" onClick={(e) => { e.stopPropagation(); removeFiles([f.id]); }}>✕</button></> },
  ];
  const slideCols = [
    { key: 'idx', label: '页', type: 'number', className: 'nowrap', render: (s) => `第 ${s.idx} ${cur ? unitOf(cur) : '页'}` },
    { key: 'title', label: '标题', render: (s) => s.title || <span className="muted">（无标题）</span> },
    { key: 'flags', label: '标记', sort: (s) => `${s.hidden ? 1 : 0}${s.edited ? 1 : 0}`, filterList: (s) => [s.hidden ? '隐藏页' : '', s.edited ? '已编辑' : '', s.theme === 'dark' ? '黑底' : ''].filter(Boolean),
      render: (s) => <>{s.hidden && <span className="tag">隐藏页</span>}{s.edited && <span className="tag accent">已编辑</span>}{s.theme === 'dark' && <span className="tag theme-dark">黑底</span>}</> },
    { key: 'view', label: '', nosort: true, nofilter: true, className: 'nowrap', render: (s) => <button className="btn tiny ghost" title="查看" onClick={(e) => { e.stopPropagation(); app.openSlide(s.id); }}>👁</button> },
  ];
  const [fileSel, setFileSel] = useState(() => new Set());

  return (
    <div className="view">
      <div className="view-head">
        <div className="vh-title">📝 导出 Markdown <span className="muted small">{files.length} 个文件 · 已选 {total} 页</span></div>
        <div className="spacer" />
        <RefreshBar />
        <button className="btn" disabled={!!wait} onClick={() => setPicker(true)}>🗂 从资料库选择文件</button>
        <button className="btn" disabled={!!wait || !app.basket.items.length} onClick={() => resolve(app.basket.items).then((g) => add({ slideGroups: g }))}>🧺 加入导出篮的页面（{app.basket.items.length}）</button>
      </div>
      {picker && <LibraryPicker id="mdPicker" title="🗂 选择要导出 Markdown 的文件" okLabel="加入" exclude={new Set(files.map((f) => f.path))} onClose={() => setPicker(false)} onPick={(rows) => { setPicker(false); add({ fileIds: rows.map((r) => r.id) }); }} />}
      {!files.length ? (
        <div className="empty-tip"><button className="btn primary" disabled={!!wait} onClick={() => setPicker(true)}>🗂 从资料库选择文件</button>{app.basket.items.length > 0 && <> <button className="btn" onClick={() => resolve(app.basket.items).then((g) => add({ slideGroups: g }))} disabled={!!wait}>🧺 加入导出篮的页面（{app.basket.items.length}）</button></>} <WaitTip w={wait} /></div>
      ) : (
        <>
          <div className="mdx-bar">
            <div className="seg">{MODES.map(([k, l]) => <button key={k} className={opts.mode === k ? 'on' : ''} onClick={() => setOpts({ mode: k })}>{l}</button>)}</div>
            <label className="chk"><input type="checkbox" checked={opts.notes} onChange={(e) => setOpts({ notes: e.target.checked })} /> 讲解词 / 批注</label>
            <label className="chk"><input type="checkbox" checked={opts.source} onChange={(e) => setOpts({ source: e.target.checked })} /> 来源</label>
            <input className="input mdx-title" placeholder="标题（默认按文件名）" value={opts.title} onChange={(e) => setOpts({ title: e.target.value })} />
            <div className="spacer" />
            <WaitBtn before className="btn primary" waits={wait} disabled={!total} onClick={run}>⇩ 导出 Markdown（{usedFiles.length} 个文件 {total} 页）</WaitBtn>
          </div>
          <div className="groups-split mdx-split">
            <div className="gs-list">
              <DataTable id="mdxFiles" columns={fileCols} rows={files} rowKey={(f) => f.id} rowClass={(f) => (f.id === curId ? 'row-cur' : '')} onRowClick={(f) => setCur(f.id)}
                selectable selected={fileSel} onSelect={setFileSel} empty="没有文件"
                actions={<><button className="btn small" disabled={!fileSel.size} onClick={() => { const np = { ...pick }; for (const f of files) if (fileSel.has(f.id)) np[f.id] = new Set(f.slides.map((s) => s.id)); setPick(np); }}>全部页</button><button className="btn small" disabled={!fileSel.size} onClick={() => { const np = { ...pick }; for (const id of fileSel) np[id] = new Set(); setPick(np); }}>不选页</button><button className="btn small" disabled={!fileSel.size} onClick={() => { removeFiles([...fileSel]); setFileSel(new Set()); }}>✕ 移出列表</button></>}
                toolbar={<><button className="btn small ghost" onClick={() => allFiles(true)}>全部文件全选</button><button className="btn small ghost" onClick={() => allFiles(false)}>全部不选</button></>} />
            </div>
            <div className="gs-detail">
              {cur ? (
                <>
                  <div className="gc-head">
                    <b title={cur.path}>{cur.name}</b>
                    <span className="muted small">已选 {picked(cur)} / {cur.slides.length} {unitOf(cur)}</span>
                    <div className="spacer" />
                    <button className="btn tiny ghost" title="在资源管理器中显示" onClick={() => api.showItem(cur.path)}>📂</button>
                    <button className="btn tiny" onClick={() => api.openPath(cur.path)}>打开原文件</button>
                  </div>
                  <DataTable id="mdxSlides" sessionKey={`mdxSlides-${cur.id}`} key={cur.id} columns={slideCols} rows={cur.slides} rowKey={(s) => s.id} selectable
                    selected={pick[cur.id] || new Set()} onSelect={(n) => setFilePick(cur.id, new Set(n))} empty="该文件没有页面" />
                </>
              ) : <div className="empty-tip">在左侧选择文件</div>}
            </div>
          </div>
        </>
      )}
      {results.length > 0 && (
        <div className="mdx-results">
          <LastBar r={last} onRerun={() => run(true)} />
          {results.slice(0, 5).map((r) => (
            <div key={r.id} className="mdx-res">
              <span className="tag">{MODES.find(([k]) => k === r.mode)[1]}</span>
              <span title={r.path}>{base(r.path)}</span>
              <span className="muted small">{r.fileCount} 个文件 · {r.pages} 页{r.mode === 'one' ? '' : ` · ${r.files} 份`}</span>
              <button className="btn tiny ghost" title="在资源管理器中显示" onClick={() => api.showItem(r.index || r.path)}>📂</button>
              <button className="btn tiny" onClick={() => api.openPath(r.index || r.path)}>打开</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
