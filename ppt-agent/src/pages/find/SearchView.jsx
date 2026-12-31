import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, on } from '../../lib/api';
import { fmtSize, fmtTime, THEME_LABEL, esc } from '../../lib/format';
import SearchProgress from './SearchProgress';
import { useApp } from '../../app/ctx';
import { WaitBtn, usePending } from '../../ui/waits';
import { LastBar, findLast } from '../../ui/lastrun';
import { useSnapshot } from '../../lib/useSnapshot';
import RefreshBar from '../../ui/RefreshBar';
import { usePageData, usePageRefresh } from '../../lib/usePageData';
import { highlight } from '../../lib/md';
import SlidePreview from '../viewer/SlidePreview';
import SlideViewer from '../viewer/SlideViewer';
import Storyline from './Storyline';
import SearchTasks from './SearchTasks';
import { searchQueue, useSearchQueue } from './searchQueue';
import { SORTS, sortResults } from './sortResults';
import { filterResults, filtering } from './filterResults';
import FilterBar from './FilterBar';
import { useJson, useText } from '../../lib/store';

let TASKS_OPEN = false; // 搜索任务与历史面板是否展开（会话内记住）
const firstTab = (r) => (r.slides.light.length ? 'light' : r.slides.dark.length ? 'dark' : r.slides.word.length ? 'word' : (r.slides.pdf || []).length ? 'pdf' : 'light');

const PAGE = 120;
// 每次结果的“最近打开”时间只在出结果和点排序时读取：浏览过程中顺序不变，离开再回来也不变
const OPENED = new WeakMap();
const EMPTY = { files: [], pages: {}, all: [], total: 0 };
const fitText = (x, total) => (x.full ? '完全匹配' : `匹配 ${x.words}/${total} 词`);

function snippet(text, terms, n = 140) {
  const t = String(text || '').replace(/\s+/g, ' ');
  const lower = t.toLowerCase();
  let pos = -1;
  for (const k of terms) { const p = lower.indexOf(k.toLowerCase()); if (p >= 0 && (pos < 0 || p < pos)) pos = p; }
  const start = Math.max(0, pos - 30);
  return (start > 0 ? '…' : '') + t.slice(start, start + n) + (start + n < t.length ? '…' : '');
}

/** 智能搜索：默认在所有资料库中检索，可切换为只搜当前选择的任务 */
// 最近一次检索的进度（切换页面再回来时仍显示）
let LAST_PROG = null;

export default function SearchView({ state, setState, taskId, taskName, defaultAll = false }) {
  const app = useApp();
  const exporting = usePending('export');
  const { q = '', result = null, tab = 'light' } = state;
  const [input, setInput] = useState(q);
  const [busy, setBusy] = useState(false);
  // 检索进度（v3.8）：主进程按阶段推送，只显示本页发起的这一次
  const [prog, setProg] = useState(LAST_PROG);
  const progId = useRef(null);
  useEffect(() => on('searchProgress', (p) => { if (p.id === progId.current) { LAST_PROG = p; setProg(p); } }), []);
  const [useLlm, setUseLlm] = useState(true);
  const [sel, setSel] = useState(() => new Set());
  const [flash, setFlash] = useState(null);
  const [answer, setAnswer] = useState(null);
  const [fileFilter, setFileFilter] = useState(null);
  const [cmpSel, setCmpSel] = useState(() => new Set());
  const inputRef = useRef(null);
  const llmOn = !!(app.config && app.config.ai && app.config.ai.ok); // v3.16：RAG 回答使用 PPT_Agent 的大模型
  // 查询扩展走 AI 调用模块（AI 脚本勾选“用于智能搜索”，或联网版的大模型接口）
  const aiOn = !!(app.config && app.config.ai && app.config.ai.can && app.config.ai.can.expandQuery);
  // 检索范围：在已经执行过的任务中多选；不选 = 所有资料库（选择会记住）
  const ran = app.tasks.filter((t) => t.status !== 'draft' && (t.status === 'done' || (t.parsed || 0) + (t.skipped || 0) + (t.duplicate || 0) > 0));
  const [scopeIdsRaw, setScopeIds] = useJson('ppta.searchScope', []);
  const scopeIds = scopeIdsRaw.filter((id) => ran.some((t) => t.id === id));
  const scopeKey = scopeIds.join(',');
  // 推荐词：根据已导入文档的标签生成（随检索范围、资料库变化刷新），不再使用固定的预置示例
  // v3.24：先显示上次统计的推荐词（快照），资料库有变化时显示“有更新”，点 ↻ 重新统计
  const sg = useSnapshot('searchSuggestions', { taskIds: scopeIds, limit: 12 }, { deps: [scopeKey] });
  const suggest = sg.data || [];
  const tagQuery = (t) => String(t).replace(/\//g, ' ').trim();
  const placeholder = suggest.length ? `输入关键词或一句描述，例如：${suggest.slice(0, 2).map((x) => tagQuery(x.tag)).join(' / ')}` : '输入关键词或一句描述';
  const stats = usePageData(scopeIds.length ? `stats.${scopeKey}` : 'stats', async () => {
    if (!scopeIds.length) return api.stats();
    const ls = await Promise.all(scopeIds.map((id) => api.library({ taskId: id }).catch(() => [])));
    const m = new Map(); for (const f of ls.flat()) if (f.status === 'parsed') m.set(f.id, f);
    return { files: m.size, slides: [...m.values()].reduce((a, f) => a + (f.slide_count || 0), 0) };
  }, { deps: [app.taskTick], ver: 'lib' }).data;
  const scopeSeg = <ScopePicker tasks={ran} value={scopeIds} curTaskId={taskId} onChange={(ids) => { setScopeIds(ids); }} />;

  useEffect(() => { inputRef.current && inputRef.current.focus(); }, []);
  const qs = useSearchQueue();
  const [tasksOpen, setTasksOpenState] = useState(TASKS_OPEN);
  const setTasksOpen = (v) => { TASKS_OPEN = v; setTasksOpenState(v); };
  const [recent, setRecent] = useState([]);
  useEffect(() => { if (!result) api.searchHistory({ limit: 30 }).then((h) => { const seen = new Set(); setRecent(h.filter((x) => x.status === 'done' && !seen.has(x.q) && seen.add(x.q)).slice(0, 8)); }).catch(() => {}); }, [result, qs.items.length]);
  const curScope = () => ({ useLlm: aiOn && useLlm, taskIds: scopeIds, taskNames: scopeIds.map((id) => (ran.find((t) => t.id === id) || {}).name || `#${id}`) });
  const show = (q, r) => {
    setState({ q, result: r, tab: state.tab === 'viewer' ? 'viewer' : firstTab(filterResults(r, filter)) });
    setInput(q); setAnswer(null); setFileFilter(null); setSel(new Set()); setCmpSel(new Set());
  };
  const run = async (text = input, scope = curScope(), force = false) => {
    if (!text.trim()) return;
    // 资料库没有变化时，相同的搜索直接显示上次的结果
    if (!force) { const l = await findLast('search', { q: text.trim(), taskIds: scope.taskIds || [], useLlm: scope.useLlm }); const r = l && await api.searchHistoryResult(l.data.historyId).catch(() => null); if (r && r.analysis.words !== undefined) { show(r.analysis.raw || text, r); return; } } // 4.1 以前保存的结果没有匹配词数，重新搜索一次
    setBusy(true);
    const pid = `sp-${Date.now()}-${Math.round(Math.random() * 1e6)}`;
    progId.current = pid;
    LAST_PROG = { id: pid, pct: 0, label: '准备中', elapsed: 0, stages: null };
    setProg(LAST_PROG);
    try { show(text.trim(), await api.search(text.trim(), { useLlm: scope.useLlm, taskIds: scope.taskIds || [], progressId: pid })); } catch (e) { app.toast('检索失败：' + e.message, 'error'); } finally { setBusy(false); }
  };
  usePageRefresh(() => run(state.q || input, curScope(), true), { on: !!result }); // 有结果时 ↻ 刷新 = 重新检索一次
  const enqueue = () => { if (!input.trim()) return; searchQueue.add(input, curScope()); app.toast(`已加入搜索队列：${input.trim()}`); setTasksOpen(true); };
  // 查看历史 / 队列中某次搜索的结果
  const viewHistory = async (id) => { try { const r = await api.searchHistoryResult(id); show(r.analysis.raw || input, r); } catch (e) { app.toast(e.message, 'error'); } };
  const rerun = (h) => run(h.q, { useLlm: !!h.use_llm, taskIds: h.task_ids || [] }, true);
  const busyQ = qs.items.filter((x) => x.status === 'queued' || x.status === 'running').length;
  const tasksBtn = <button className={`btn ${tasksOpen ? 'primary' : ''}`} onClick={() => setTasksOpen(!tasksOpen)}>🗂 搜索任务与历史{busyQ ? `（${busyQ}）` : ''}</button>;
  const terms = result ? [...result.analysis.zh, ...result.analysis.en] : [];
  const [filter, saveFilter] = useJson('ppta.searchFilter', {});
  const [sortBy, setSortBy] = useText('ppta.searchSort', 'rel');
  const [opened, setOpened] = useState(() => OPENED.get(result) || {});
  const loadOpened = async (r) => {
    const m = await api.lastOpened(r.files.map((f) => f.file.id)).catch(() => ({}));
    OPENED.set(r, m); if (resultRef.current === r) setOpened(m);
  };
  const resultRef = useRef(result); resultRef.current = result;
  useEffect(() => { if (!result) return; if (OPENED.has(result)) setOpened(OPENED.get(result)); else loadOpened(result); }, [result]);
  const bodyRef = useRef(null);
  const pickSort = async (k) => {
    if (k === 'recent') await loadOpened(result);
    setSortBy(k);
    if (bodyRef.current) for (const el of bodyRef.current.querySelectorAll('.sr-files, .sr-slides, .card-grid')) el.scrollTop = 0;
  };
  // 原文语言、底色过滤：下面的文件、页签、页面都来自过滤后的 view
  const view = useMemo(() => filterResults(result, filter), [result, filter]);
  const setFilter = (f) => {
    saveFilter(f);
    if (!result) return;
    const v = filterResults(result, f);
    const pages = new Set(Object.values(v.slides).flat().map((x) => x.id)), files = new Set(v.files.map((x) => x.file.id));
    // 看不到的页面、文件不留在已选里，避免导出时混进去
    setSel(new Set([...sel].filter((id) => pages.has(id)))); setCmpSel(new Set([...cmpSel].filter((id) => files.has(id))));
    if (fileFilter && !files.has(fileFilter)) setFileFilter(null);
    if (tab === 'summary' ? !v.summaries.length : tab !== 'viewer' && !(v.slides[tab] || []).length) setState({ ...state, tab: firstTab(v) });
  };
  const sorted = useMemo(() => (view ? sortResults(view, sortBy, opened) : EMPTY), [view, sortBy, opened]);
  // 与排序方式无关的“最相关”：逐页浏览的起始页、对比起始页、RAG 回答的依据
  const byRel = sorted.all;
  const slidesAll = sorted.pages[tab] || [];
  const allHits = useMemo(() => ['light', 'dark', 'word', 'pdf'].flatMap((k) => sorted.pages[k] || []), [sorted]);
  const topHit = byRel[0];
  const viewerFiles = useMemo(() => sorted.files.map((f) => f.file.id), [sorted]);
  const [viewerStart, setViewerStart] = useState(null);
  // 选中左侧某个文件时，页签数字与页面都只统计该文件的搜索结果；再次单击取消选择回到全部结果
  const ofFile = (arr) => (fileFilter ? (arr || []).filter((s) => s.file_id === fileFilter) : arr || []);
  const counts = result ? { light: ofFile(view.slides.light).length, dark: ofFile(view.slides.dark).length, word: ofFile(view.slides.word).length, pdf: ofFile(view.slides.pdf).length } : {};
  const slidesFiltered = ofFile(slidesAll);
  // 全部结果较多时分批显示，避免一次渲染上千张页面
  const [shown, setShown] = useState(PAGE);
  useEffect(() => { setShown(PAGE); }, [view, tab, fileFilter, sortBy]);
  const slides = slidesFiltered.slice(0, shown);
  const pickFile = (fid) => {
    const next = fileFilter === fid ? null : fid;
    setFileFilter(next);
    // 当前页签没有该文件的结果时，自动切到有结果的页签
    if (next && result && tab !== 'viewer' && !(view.slides[tab] || []).some((x) => x.file_id === next)) {
      const t = ['light', 'dark', 'word', 'pdf'].find((k) => (view.slides[k] || []).some((x) => x.file_id === next));
      if (t) setState({ ...state, tab: t });
    }
  };
  const toggle = (id) => { const n = new Set(sel); if (n.has(id)) n.delete(id); else n.add(id); setSel(n); };
  const jumpCounterpart = (cp) => {
    const other = cp.theme === 'dark' ? 'dark' : 'light';
    const inList = view.slides[other].some((s) => s.id === cp.id);
    if (inList) {
      setState({ ...state, tab: other });
      setFileFilter(null);
      setFlash(cp.id);
      setTimeout(() => { const el = document.querySelector(`[data-rid="${cp.id}"]`); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 60);
      setTimeout(() => setFlash(null), 2500);
    } else app.openSlide(cp.id);
  };
  const ask = async (force = false) => {
    setAnswer({ loading: true });
    try {
      const ids = byRel.filter((s) => s.kind !== 'word' && s.kind !== 'pdf').slice(0, 8).map((s) => s.id);
      const l = force !== true && await findLast('answer', { q: result.analysis.raw, ids });
      if (l) { setAnswer({ ...l.data, last: { at: l.at } }); return; }
      setAnswer(await api.answer(result.analysis.raw, ids));
    } catch (e) { setAnswer({ error: e.message }); }
  };
  const tierCls = { 1: 'tier1', 2: 'tier2', 3: 'tier3', 4: 'tier3' };
  // 对比：每个文件从得分最高的命中页开始
  const bestHit = (fid) => (byRel.find((h) => h.file_id === fid) || {}).id;
  const compareFiles = (fids) => app.openCompare(fids, Object.fromEntries(fids.map((f) => [f, bestHit(f)]).filter((x) => x[1])));
  const selFiles = [...new Set(allHits.filter((h) => sel.has(h.id)).map((h) => h.file_id))];
  const toggleCmp = (id) => { const n = new Set(cmpSel); if (n.has(id)) n.delete(id); else n.add(id); setCmpSel(n); };

  return (
    <div className={`view search-view ${tasksOpen ? 'with-tasks' : ''}`}>
      {/* 未搜索时：搜索框在页面中央（类似搜索引擎首页）；有结果后收到顶部 */}
      {!result ? (
        <div className="search-landing">
          <div className="sl-hero">
            <div className="sl-logo">🔍 智能搜索</div>
            <div className="sl-sub">在本机的 PPT、Word 与 PDF 中按文件名、标签与内容检索，中英文混合均可</div>
          </div>
          <div className="sl-box">
            <input ref={inputRef} className="input sl-input" placeholder={placeholder} value={input}
              onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && run()} />
            <button className="btn primary sl-btn" disabled={busy} onClick={() => run()}>{busy ? '检索中…' : '搜索'}</button>
          </div>
          {busy && <SearchProgress prog={prog} />}
          <div className="row center sl-actions">{scopeSeg}<button className="btn" disabled={!input.trim()} title="加入搜索队列，按顺序依次执行" onClick={enqueue}>＋ 加入队列</button>{tasksBtn}<RefreshBar label="统计于" /></div>
          <FilterBar value={filter} onChange={setFilter} />
          {recent.length > 0 && <div className="chips sl-recent"><span className="muted small">最近搜索：</span>{recent.map((h) => <span key={h.id} className="chip link" title={`${fmtTime(h.at)} · 文件 ${h.files}`} onClick={() => viewHistory(h.id)}>🕘 {h.q}</span>)}</div>}
          {aiOn && <label className="chk"><input type="checkbox" checked={useLlm} onChange={(e) => setUseLlm(e.target.checked)} /> AI 扩展查询</label>}
          {suggest.length > 0 && <div className="chips sl-chips">{suggest.map((x) => <span key={x.tag} className="chip link" title={`${x.files} 个文档带有该标签`} onClick={() => { const q = tagQuery(x.tag); setInput(q); run(q); }}>{x.tag}</span>)}</div>}
          {stats && <div className="sl-stats"><span><b>{stats.files}</b> 个文档</span><span><b>{stats.slides}</b> 页 / 节</span><span>本地 RAG · 不上传数据</span></div>}
          <Storyline />
        </div>
      ) : (
        <div className="search-bar">
          <input ref={inputRef} className="input big" placeholder={placeholder} value={input}
            onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && run()} />
          <button className="btn primary big" disabled={busy} onClick={() => run()}>{busy ? '检索中…' : '🔍 智能搜索'}</button>
          <button className="btn" disabled={!input.trim()} title="加入搜索队列，按顺序依次执行" onClick={enqueue}>＋ 加入队列</button>
          {tasksBtn}
          {aiOn && <label className="chk"><input type="checkbox" checked={useLlm} onChange={(e) => setUseLlm(e.target.checked)} /> AI 扩展查询</label>}
          {scopeSeg}
          <RefreshBar />
          <FilterBar value={filter} onChange={setFilter} />
          <button className="btn ghost" title="清空结果，回到搜索首页" onClick={() => { setState({}); setInput(''); }}>✕ 清空</button>
        </div>
      )}
      {result && prog && <SearchProgress prog={prog} />}
      {result && (
        <div className="search-result">
          {result.historyAt && <LastBar r={{ at: result.historyAt }} disabled={busy} onRerun={() => run(result.analysis.raw || state.q || input, curScope(), true)} />}
          <div className="analysis">
            <span className="muted">查询解析（{result.analysis.lang === 'mixed' ? '中英混合' : result.analysis.lang === 'zh' ? '中文' : result.analysis.lang === 'en' ? '英文' : '未知'}）：</span>
            {result.analysis.groups.map((g, i) => (
              <span key={i} className={`qgroup ${g.required ? '' : 'opt'}`} title={g.synonyms.join(' / ')}>
                <b>{g.term}</b>{g.synonyms.length > 1 ? <span className="muted"> ≈ {g.synonyms.filter((s) => s !== g.term.toLowerCase()).slice(0, 5).join(' / ')}</span> : null}
                <span className={`src src-${g.source}`}>{g.source === 'glossary' ? '词表' : g.source === 'llm' ? '大模型' : '分词'}</span>
              </span>
            ))}
            {result.analysis.intent && <span className="muted">意图：{result.analysis.intent}</span>}
            {result.analysis.llmError && <span className="tag warn" title={result.analysis.llmError}>大模型不可用，已使用内置词表</span>}
            <span className="muted small">召回 {result.retrievers.join(' · ')} · {result.timing.total}ms</span>
          </div>
          <div className="sr-body" ref={bodyRef}>
            <div className="sr-files">
              <div className="side-title">相关 PPT（{view.files.length}{view.files.length < result.files.length ? ` / ${result.files.length}` : ''}）{fileFilter && <button className="btn tiny" onClick={() => setFileFilter(null)}>显示全部页面</button>}
                {cmpSel.size > 0 && <button className="btn tiny primary" disabled={cmpSel.size < 2 || cmpSel.size > 4} title="勾选 2–4 个文件后并排对比（从各自命中度最高的页开始）" onClick={() => compareFiles([...cmpSel])}>⧉ 对比（{cmpSel.size}）</button>}</div>
              <div className="sr-sort"><span className="muted small">排序</span><div className="seg small">{SORTS.map(([k, l]) => <button key={k} data-sort={k} className={sortBy === k ? 'on' : ''} onClick={() => pickSort(k)}>{l}</button>)}</div></div>
              {sorted.files.map((f) => (
                <div key={f.file.id} className={`sr-file ${fileFilter === f.file.id ? 'active' : ''}`} onClick={() => pickFile(f.file.id)}>
                  <div className="fi-name"><label className="fi-cmp" title="勾选 2–4 个文件进行对比" onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={cmpSel.has(f.file.id)} onChange={() => toggleCmp(f.file.id)} /></label><span dangerouslySetInnerHTML={{ __html: highlight(esc(f.file.name), terms) }} /></div>
                  <div className="fi-meta">
                    <span className={`tag ${tierCls[f.tier]}`}>{f.tierLabel}</span>
                    {f.summary && <span className={`tag ${f.summaryHit ? 'hit' : 'accent'}`} title="该文档有智能总结（点击打开）" onClick={(e) => { e.stopPropagation(); api.openPath(f.summary); }}>🧠 总结</span>}
                    <span className={`tag theme-${f.file.theme}`}>{THEME_LABEL[f.file.theme]}</span>
                    <span>{f.file.slide_count} 页</span><span>{fmtSize(f.file.size)}</span>{f.hits ? <span>命中 {f.hits} 页</span> : null}{sorted.fileFit(f.file.id) && <span className={`sr-cover ${sorted.fileFit(f.file.id).full ? 'full' : ''}`}>{fitText(sorted.fileFit(f.file.id), sorted.total)}</span>}
                    {sortBy === 'recent' && <span className="sr-opened">{opened[f.file.id] ? `🕘 ${fmtTime(opened[f.file.id])}` : '未打开过'}</span>}
                  </div>
                  <div className="fi-tags">{(f.file.tags || []).slice(0, 8).map((t) => <span key={t} className={`tag ${terms.some((k) => t.toLowerCase().includes(k.toLowerCase())) ? 'hit' : ''}`}>{t}</span>)}</div>
                  <div className="fi-actions"><button className="btn tiny" onClick={(e) => { e.stopPropagation(); app.openFile(f.file.id); }}>查看全部页</button><button className="btn tiny ghost" title="在资源管理器中显示并选中该文件" onClick={(e) => { e.stopPropagation(); api.showItem(f.file.path); }}>📂</button><button className="btn tiny" onClick={(e) => { e.stopPropagation(); api.openPath(f.file.path); }}>打开原文件</button></div>
                </div>
              ))}
            </div>
            <div className="sr-slides">
              <div className="tabs">
                <button className={tab === 'light' ? 'on' : ''} onClick={() => setState({ ...state, tab: 'light' })}>⬜ 白底（{counts.light}）</button>
                <button className={tab === 'dark' ? 'on' : ''} onClick={() => setState({ ...state, tab: 'dark' })}>⬛ 黑底（{counts.dark}）</button>
                <button className={tab === 'word' ? 'on' : ''} onClick={() => setState({ ...state, tab: 'word' })}>📄 Word（{counts.word}）</button>
                <button className={tab === 'pdf' ? 'on' : ''} onClick={() => setState({ ...state, tab: 'pdf' })}>📕 PDF（{counts.pdf}）</button>
                {(view.summaries || []).length > 0 && <button className={tab === 'summary' ? 'on' : ''} onClick={() => setState({ ...state, tab: 'summary' })}>🧠 文档总结（{view.summaries.length}）</button>}
                <button className={tab === 'viewer' ? 'on' : ''} onClick={() => setState({ ...state, tab: 'viewer' })}>⛶ 逐页浏览</button>
                <div className="spacer" />
                <span className="badge">已选 {sel.size}</span>
                <button className="btn small" onClick={() => setSel(new Set([...sel, ...slidesFiltered.map((s) => s.id)]))}>全选</button>
                <button className="btn small" disabled={!sel.size} onClick={() => { app.basket.add([...sel]); setSel(new Set()); }}>＋ 加入导出篮</button>
                <WaitBtn before className="btn small primary" waits={exporting} disabled={!sel.size} onClick={() => app.exportSlides([...sel], 'pptx')}>⇩ 导出为新 PPT</WaitBtn>
                {selFiles.length >= 2 && <button className="btn small" disabled={selFiles.length > 4} title="所选页面来自 2–4 个文件时，可并排对比这些文件（从所选页开始）" onClick={() => app.openCompare(selFiles, Object.fromEntries(selFiles.map((f) => [f, allHits.find((h) => h.file_id === f && sel.has(h.id)).id])))}>⧉ 对比所选页所在文件（{selFiles.length}）</button>}
                {llmOn && <button className="btn small" disabled={!!(answer && answer.loading)} onClick={ask}>🤖 RAG 回答</button>}
              </div>
              {answer && tab !== 'viewer' && (
                <div className="answer">
                  {answer.loading ? '正在基于检索结果生成回答…' : answer.error ? <span className="danger">{answer.error}</span> : (
                    <>
                      <LastBar r={answer.last} onRerun={() => ask(true)} />
                      <div className="answer-text">{answer.text}</div>
                      <div className="small muted">出处：{answer.sources.map((s) => <span key={s.id} className="chip link" onClick={() => app.openSlide(s.id)}>[{s.n}] {s.file} 第{s.idx}页</span>)}</div>
                    </>
                  )}
                </div>
              )}
              {tab === 'viewer' && (!viewerFiles.length ? <div className="empty-tip">没有可浏览的文件</div> : (
                <div className="viewer-wrap">
                  <SlideViewer fileIds={viewerFiles} active={tab === 'viewer' && !app.modalOpen} compact terms={terms} matched={allHits.map((x) => x.id)}
                    initialFileId={(viewerStart && viewerStart.fileId) || (fileFilter) || (topHit && topHit.file_id) || viewerFiles[0]}
                    initialSlideId={(viewerStart && viewerStart.slideId) || (!fileFilter && topHit ? topHit.id : null)} />
                </div>
              ))}
              {tab === 'summary' && (
                <div className="sum-hits">{(view.summaries || []).map((h) => (
                  <div key={h.file_id} className="sum-hit">
                    <div className="sh-head"><span className="link" title={h.path} onClick={() => app.openFile(h.file_id)}>🧠 {h.name}</span><span className="spacer" />
                      <button className="btn tiny" onClick={() => api.openPath(h.md_path)}>打开总结 MD</button>
                      <button className="btn tiny" onClick={() => app.openFile(h.file_id)}>查看文档</button>
                      {h.path && <><button className="btn tiny ghost" title="在资源管理器中显示并选中该文件" onClick={() => { api.showItem(h.path); }}>📂</button><button className="btn tiny" onClick={() => api.openPath(h.path)}>打开原文件</button></>}
                      {h.file_md && <button className="btn tiny ghost" onClick={() => api.openPath(h.file_md)}>解析 MD</button>}
                      <button className="btn tiny" title="在资源管理器中显示总结文件" onClick={() => api.showItem(h.md_path)}>📂</button></div>
                    <div className="sc-snippet" dangerouslySetInnerHTML={{ __html: highlight(esc(h.snippet), terms) }} />
                    <div className="sc-foot">{h.matched.map((m) => <span key={m} className="tag hit">{m}</span>)}</div>
                  </div>
                ))}</div>
              )}
              {tab !== 'viewer' && tab !== 'summary' && slides.length === 0 && <div className="empty-tip">{filtering(filter) && !view.files.length ? <>没有符合过滤条件的结果 <button className="btn small" onClick={() => setFilter({})}>清除过滤</button></> : tab === 'dark' ? '没有匹配的黑底页面' : tab === 'word' ? '没有匹配的 Word 文档章节' : tab === 'pdf' ? '没有匹配的 PDF 页面' : '没有匹配的白底页面'}{counts[tab === 'dark' ? 'light' : 'dark'] ? `，可切换到${tab === 'dark' ? '白底' : '黑底'}页签查看` : ''}</div>}
              {tab !== 'viewer' && tab !== 'summary' && <div className="card-grid">
                {slides.map((s) => (
                  <div key={s.id} data-rid={s.id} className={`slide-card ${sel.has(s.id) ? 'sel' : ''} ${flash === s.id ? 'flash' : ''}`}>
                    <div className="sc-preview" data-noopen onClick={() => app.openSlide(s.id, viewerFiles, terms, allHits.map((x) => x.id), slidesFiltered, { max: true })}>
                      <SlidePreview slide={s} highlight={terms} />
                      <label className="sc-check" onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={sel.has(s.id)} onChange={() => toggle(s.id)} /></label>
                      <span className="sc-score">{sorted.fit(s) ? `${fitText(sorted.fit(s), sorted.total)} · ` : ''}{Math.round(s.score * 100)}</span>
                    </div>
                    <div className="sc-body">
                      <div className="sc-title" dangerouslySetInnerHTML={{ __html: highlight(esc(s.title || `第 ${s.idx} 页`), terms) }} />
                      <div className="muted small ellipsis" title={s.filePath}>{s.fileName} · 第 {s.idx} {s.kind === 'word' ? '节' : '页'}{s.hidden ? ' · 隐藏页' : ''}</div>
                      <button className="btn tiny" style={{ alignSelf: 'flex-start', marginLeft: 0 }} onClick={() => { setViewerStart({ fileId: s.file_id, slideId: s.id }); setState({ ...state, tab: 'viewer' }); }}>⛶ 在逐页浏览中打开</button>
                      <div className="sc-snippet" dangerouslySetInnerHTML={{ __html: highlight(esc(snippet(s.text, terms)), terms) }} />
                      {s.notes && <details className="sc-notes"><summary>{s.kind === 'word' ? '💬 批注' : '🗣 讲解词'}</summary><div dangerouslySetInnerHTML={{ __html: highlight(esc(s.notes), terms) }} /></details>}
                      <div className="sc-foot">
                        {s.kind === 'pdf' && s.theme === 'dark' && <span className="tag theme-dark">{THEME_LABEL.dark}</span>}
                        {s.matched.map((m) => <span key={m} className="tag hit">{m}</span>)}
                        {s.has_video && <span className="tag">🎬</span>}
                      </div>
                      {s.counterpart && (
                        <div className="cp-hint" onClick={() => jumpCounterpart(s.counterpart)}>
                          ⇄ 有内容相近的<b>{THEME_LABEL[s.counterpart.theme]}</b>版本（{s.counterpart.fileName} 第 {s.counterpart.idx} 页），点击切换查看
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>}
              {tab !== 'viewer' && tab !== 'summary' && slidesFiltered.length > shown && <div className="more-row"><button className="btn" onClick={() => setShown((n) => n + PAGE)}>显示更多（已显示 {shown} / {slidesFiltered.length}）</button><button className="btn ghost" onClick={() => setShown(slidesFiltered.length)}>全部显示</button></div>}
            </div>
          </div>
        </div>
      )}
      {tasksOpen && <SearchTasks currentId={result && result.historyId} onView={viewHistory} onRerun={rerun} onClose={() => setTasksOpen(false)} />}
    </div>
  );
}

/** 检索范围选择：所有资料库，或在已执行的任务中多选 */
export function scopeText(ids = [], names = []) {
  if (!ids || !ids.length) return '所有资料库';
  if (ids.length === 1) return `任务 #${ids[0]}${names && names[0] ? ` ${names[0]}` : ''}`;
  return `${ids.length} 个任务：${(names || []).slice(0, 3).join('、')}${ids.length > 3 ? ' 等' : ''}`;
}
function ScopePicker({ tasks, value, onChange, curTaskId }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);
  const set = new Set(value);
  const toggle = (id) => { const n = new Set(set); if (n.has(id)) n.delete(id); else n.add(id); onChange(tasks.filter((t) => n.has(t.id)).map((t) => t.id)); };
  const label = scopeText(value, value.map((id) => (tasks.find((t) => t.id === id) || {}).name));
  return (
    <div className="scope-pick" ref={ref}>
      <button className={`btn ${value.length ? 'primary' : ''}`} title="检索范围：所有资料库，或在已执行的任务中多选" onClick={() => setOpen(!open)}>🎯 范围：{label} ▾</button>
      {open && (
        <div className="scope-pop">
          <label className="chk sp-all"><input type="checkbox" checked={!value.length} onChange={() => onChange([])} /> <b>所有资料库</b></label>
          <div className="sp-list">
            {!tasks.length && <div className="muted small">还没有已执行的任务</div>}
            {tasks.map((t) => (
              <label key={t.id} className="chk sp-item" title={t.dir}>
                <input type="checkbox" checked={set.has(t.id)} onChange={() => toggle(t.id)} />
                <span className="ellipsis">#{t.id} {t.name}</span><span className="muted small">{t.parsed || 0} 个文件{t.id === curTaskId ? ' · 当前任务' : ''}</span>
              </label>
            ))}
          </div>
          <div className="sp-foot">
            <button className="btn tiny" disabled={!tasks.length} onClick={() => onChange(tasks.map((t) => t.id))}>全选</button>
            {curTaskId && tasks.some((t) => t.id === curTaskId) && <button className="btn tiny" onClick={() => onChange([curTaskId])}>仅当前任务</button>}
            <button className="btn tiny ghost" onClick={() => onChange([])}>清空（所有资料库）</button>
            <div className="spacer" /><button className="btn tiny primary" onClick={() => setOpen(false)}>完成</button>
          </div>
        </div>
      )}
    </div>
  );
}
