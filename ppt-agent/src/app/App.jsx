import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, on, setBusyPage } from '../lib/api';
import { fmtSize } from '../lib/format';
import { buildLookup, comboOf, resolveKeymap } from '../lib/keymap';
import { appendLog, liveStore, logStore, reloadLogs } from '../lib/liveStore';
import { reduceProgress } from '../lib/progress';
import { readText, useFlag } from '../lib/store';
import DrillDialog from '../ui/DrillDialog';
import { pending } from '../ui/waits';
import { WatchAskDialog } from '../pages/collect/WatchSettings';
import { searchQueue } from '../pages/find/searchQueue';
import CompareView, { COMPARE_MAX } from '../pages/viewer/CompareView';
import { clearRelatedCache } from '../pages/viewer/RelatedRail';
import SlideViewer, { clearFileCache } from '../pages/viewer/SlideViewer';
import { clearSlideCache, loadSlide } from '../pages/viewer/SlideWorkspace';
import BusyHint from './BusyHint';
import FeedbackDialog from './FeedbackDialog';
import GlobalSearch from './GlobalSearch';
import { Tour, WelcomeDialog } from './Guide';
import Routes from './Routes';
import Sidebar from './Sidebar';
import { AppCtx } from './ctx';
import { useBasket } from './useBasket';
import { useNotices } from './useNotices';
import { useTasks } from './useTasks';
import { useTheme } from './useTheme';

const HOME = { type: 'search' };
const TOGGLES = ['help', 'settings', 'monitor']; // 侧栏上再点一次就收起、回到原来界面的页面

/** 主进程里算出来的角标：全景图未读条目、进行中的异步任务 */
function useBadges() {
  const [pano, setPano] = useState(0);
  const [jobs, setJobs] = useState(0);
  useEffect(() => {
    const load = () => api.panoList().then((l) => setPano(l.reduce((n, r) => n + (r.unread || 0), 0))).catch(() => {});
    load();
    api.jobsList().then((r) => setJobs(r.active)).catch(() => {});
    const offs = [on('pano', (d) => { if (!d.running) load(); }), on('jobs', (d) => { if (d.active !== undefined) setJobs(d.active); })];
    window.addEventListener('ppta-pano-read', load);
    return () => { offs.forEach((f) => f()); window.removeEventListener('ppta-pano-read', load); };
  }, []);
  return { pano, jobs };
}

export default function App() {
  const [view, setView] = useState(HOME);
  setBusyPage(`${view.type}|${view.id || view.taskId || view.sub || ''}|${view.tab || ''}`); // 加载提示只在发起它的页面显示（v3.39）：在子组件读取数据之前更新
  const [collapsed, setCollapsed] = useFlag('ppta.sbCollapsed');
  const [taskMenu, setTaskMenu] = useState(true); // 选中的任务下方是否展开任务菜单
  const [config, setConfig] = useState(null);
  const [version, setVersion] = useState('');
  const [taskTick, setTaskTick] = useState(0); // 解析结果变了：页面据此重新读取
  // 窗口：逐页浏览、对比、数字下钻、全局搜索、反馈、启动简介、新手指引、整机扫描前的询问、正在导出
  const [modal, setModal] = useState(null);
  const [compare, setCompare] = useState(null);
  const [drill, setDrill] = useState(null);
  const [finding, setFinding] = useState(false);
  const [feedback, setFeedback] = useState(false);
  const [welcome, setWelcome] = useState(false);
  const [tour, setTour] = useState(false);
  const [askWatch, setAskWatch] = useState(null);
  const [exporting, setExporting] = useState(0);
  // 离开页面后仍保留的状态：资料库的页签、搜索与智能生成的内容
  const [libMode, setLibMode] = useState('overview');
  const [search, setSearch] = useState({});
  const [gen, setGen] = useState({});
  const keep = useMemo(() => ({ libMode, setLibMode, search, setSearch, gen, setGen }), [libMode, search, gen]);

  const openLinkRef = useRef(null);
  const { notices, setNotices, toasts, toast } = useNotices((link) => openLinkRef.current(link));
  const fail = (e) => toast(e.message, 'error');
  const bump = () => { clearSlideCache(); clearFileCache(); clearRelatedCache(); setTaskTick((x) => x + 1); };
  const T = useTasks({ toast, onEnd: bump });
  const basket = useBasket(toast);
  const badges = useBadges();
  const pickTheme = useTheme();
  const setTheme = (m) => { pickTheme(m); api.setUiTheme(m).then(setConfig).catch(() => {}); };

  // ---------- 切换页面 ----------
  const before = useRef({}); // 打开帮助 / 设置 / 全部任务之前的界面
  const leaveTo = (v) => { if (TOGGLES.includes(v.type) && view.type !== v.type) before.current[v.type] = view; setView(v); };
  const toggle = (type) => leaveTo(view.type === type ? before.current[type] || HOME : { type });
  /** 打开一个页面。v.back = true：记住当前界面，目标页左上角显示“← 返回”；旧的写法与合并前的页面在这里转成现在的 */
  const go = (v) => {
    if (!v) return;
    const back = v.back === true ? view : v.back;
    // 子任务：侧栏选中它的总任务；任务概览显示子任务本身（view.sub），解析动态 / 过程显示总任务
    const parentOf = (id) => (T.all.find((x) => x.id === id) || {}).parent_id || null;
    if (v.type === 'monitor' && v.taskId) { T.setCur(parentOf(v.taskId) || v.taskId); setView({ type: 'tmonitor', tab: v.tab === 'history' ? 'history' : 'live', back }); return; }
    if (v.type === 'task' && v.id) { const pid = parentOf(v.id); T.setCur(pid || v.id); setTaskMenu(true); setView({ type: 'task', back, ...(pid ? { sub: v.id } : {}) }); return; }
    if (v.type === 'library') { setView({ type: 'alllib' }); return; }
    if (v.type === 'convert' || v.type === 'fontunify') { setView({ ...v, type: 'pptproc', op: v.type === 'convert' ? 'convert' : 'font' }); return; } // v3.35 合并前的页面（旧通知等）
    if (v.type === 'wikichat') { const { mode, ...x } = v; setView({ ...x, type: mode === 'work' || v.runId ? 'work' : 'ask', back }); return; } // 问答与工作只有一个页面类型时的链接
    if (v.type === 'generate' || v.type === 'merge') { setView({ ...v, type: 'work', way: v.type === 'merge' ? 'merge' : 'pick', back }); return; } // 智能生成、智能合成并入工作之前的链接
    leaveTo(v);
  };
  /** 通知里保存的跳转目标 */
  const openLink = (link) => {
    if (!link) return;
    if (link.type === 'task') { T.setCur(link.id); setView({ type: 'task' }); }
    else if (link.type === 'tmonitor') { T.setCur(link.id); setView({ type: 'tmonitor', tab: link.tab || 'live' }); }
    else if (link.type === 'search') api.searchHistoryResult(link.historyId).then((r) => { setView({ type: 'search' }); setSearch({ q: link.q || r.analysis.raw, result: r, tab: r.slides.light.length ? 'light' : r.slides.dark.length ? 'dark' : 'word' }); }).catch(fail);
    else if (link.type === 'open') api.openPath(link.path).catch(fail);
    else if (link.type === 'reveal') api.showItem(link.path);
    else if (link.type === 'view') go(link.view);
  };
  openLinkRef.current = openLink;
  // 崩溃报告用：记录打开的页面（不写日志，只进“最近操作”）
  useEffect(() => { api.clientLog('trace', `打开页面 ${view.type}${view.tab ? `/${view.tab}` : ''}${view.mode ? `/${view.mode}` : ''}`).catch(() => {}); }, [view.type, view.tab, view.mode]);

  // ---------- 启动与主进程的推送 ----------
  useEffect(() => { // 界面框架画出来之后主进程才打开资料库（v3.40.1）；最小化启动时没有画面刷新，由定时器通知
    const P = window.ppta || {}; const f = () => P.mounted && P.mounted();
    requestAnimationFrame(() => setTimeout(() => { f(); if (P.painted) P.painted(); }, 0));
    setTimeout(f, 500);
  }, []);
  useEffect(() => {
    api.appVersion().then(setVersion).catch(() => {});
    reloadLogs();
    api.getConfig().then((c) => { setConfig(c); if (c.welcome !== 'never') setWelcome(true); if (c.uiTheme && c.uiTheme !== readText('ppta.theme')) pickTheme(c.uiTheme); });
    const offs = [
      on('library', bump),
      on('appNotice', (n) => toast(n.msg, ['error', 'warn'].includes(n.kind) ? n.kind : 'info', { label: n.label, link: n.link, cat: n.cat || '系统' })),
      on('pluginNotice', (n) => toast(n.msg, n.kind === 'error' ? 'error' : 'info', { label: '查看 PPT_Agent', link: { type: 'view', view: { type: 'plugins' } }, cat: 'PPT_Agent' })),
      // 日志与解析进度（每 120ms 一批）不进 App 的状态，只有用到它们的页面订阅（v3.23）
      on('log', appendLog),
      on('progressBatch', (list) => liveStore.set((st) => ({ ...st, progress: list.reduce(reduceProgress, st.progress) }))),
      // 内存超过上限：只保留正在执行的任务的解析动态，日志只留最近 2000 行
      on('releaseMemory', () => { logStore.set((l) => l.slice(-2000)); liveStore.set((s) => ({ ...s, progress: Object.fromEntries(Object.entries(s.progress).filter(([, v]) => v && v.stage !== 'done')) })); }),
    ];
    return () => offs.forEach((f) => f());
  }, []);
  // 用户操作界面时通知主进程（每秒最多一次）：解析任务据此让路（设置 → 常规 → 资源与优先级，v3.11）
  useEffect(() => {
    let last = 0;
    const f = () => { const n = Date.now(); if (n - last > 1000) { last = n; api.userActivity().catch(() => {}); } };
    const evs = ['pointerdown', 'keydown', 'wheel'];
    for (const e of evs) window.addEventListener(e, f, { passive: true, capture: true });
    return () => { for (const e of evs) window.removeEventListener(e, f, { capture: true }); };
  }, []);
  // 搜索队列中的搜索完成：提示并可直接查看结果
  useEffect(() => {
    searchQueue.setOnDone((it) => toast(`搜索完成：「${it.q}」文件 ${it.files} · 页面 ${it.light + it.dark + it.word + (it.pdf || 0)}`, 'info', { label: '查看结果', link: { type: 'search', historyId: it.historyId, q: it.q }, cat: '智能搜索' }));
    return () => searchQueue.setOnDone(null);
  }, [toast]);

  // ---------- 解析任务 ----------
  const openTask = async (id) => { await T.refresh(); T.setCur(id); setView({ type: 'task' }); };
  const addDir = async () => {
    let last = null;
    for (const d of await api.selectDir()) {
      try { last = await api.addTask(d); toast(`已添加任务：${d}（正在扫描目录结构；在“📂 目录”中选择文件夹开始解析）`, 'info', { label: '查看任务', link: { type: 'task', id: last }, cat: '解析任务' }); } catch (e) { fail(e); }
    }
    if (last) { await api.startTask(last, { scanOnly: true }).catch(() => {}); await openTask(last); }
  };
  const addAllLocal = async () => {
    const all = T.tasks.find((t) => t.name === '本机全部文档'); // 已有整机任务时直接打开，不重复添加
    if (!all) { setAskWatch({ roots: await api.localRoots() }); return; }
    T.setCur(all.id); setView({ type: 'task' });
    toast('已打开“本机全部文档”任务：在“📂 目录”中选择文件夹开始解析，或“重新扫描目录”', 'info', { cat: '解析任务' });
  };
  // 整机扫描：询问是否监测更新和新增的文档（每天定时增量扫描）；先只扫描目录结构，在“📂 目录”中选择文件夹开始解析
  const onAskWatch = async (r) => {
    setAskWatch(null);
    if (!r) return;
    try {
      if (r.watch) await api.setConfig({ watch: { time: r.time, catchUp: r.catchUp } });
      const id = await api.addAllLocalTask({ watch: r.watch, time: r.time });
      await api.startTask(id, { scanOnly: true }).catch(() => {});
      setConfig(await api.getConfig());
      await openTask(id);
      toast(`已添加“本机全部文档”任务，正在扫描目录结构；在“📂 目录”中选择文件夹开始解析${r.watch ? `；首次解析完成后，每天 ${r.time} 自动增量扫描新增和修改的文档` : ''}`, 'info', { label: '查看任务', link: { type: 'task', id }, cat: '解析任务' });
    } catch (e) { fail(e); }
  };
  // 开始 / 继续解析后自动跳转到该任务的“解析动态”
  const startParse = async (id, how = 'start') => {
    try {
      const r = await (how === 'resume' ? api.resumeTask(id) : how === 'watch' ? api.runWatch([id]) : api.startTask(id));
      T.refresh(); T.setCur(id); setModal(null); setDrill(null); setCompare(null);
      setView({ type: 'tmonitor', tab: 'live' });
      return r;
    } catch (e) { fail(e); return null; }
  };

  // ---------- 看页面、对比、导出 ----------
  // results：从搜索结果打开时的结果页面顺序（左右键在搜索结果之间翻页）
  const openSlide = async (id, fileIds, terms = [], matched = [], results = null, { max = false } = {}) => {
    const s = await loadSlide(id);
    if (s) setModal({ slideId: id, fileId: s.file_id, fileIds: fileIds && fileIds.length ? fileIds : [s.file_id], terms: terms || [], matched: matched || [], results, max });
  };
  // 双击任何 PPT 原版页面（缩略图 / 原始页）直接进入逐页浏览；浏览 / 对比窗口内的双击保留为最大化
  const openRef = useRef(openSlide);
  openRef.current = openSlide;
  useEffect(() => {
    const dbl = (e) => {
      const el = e.target.closest && e.target.closest('[data-sid]');
      if (!el || !el.dataset.sid || e.target.closest('.viewer, .compare, [data-noopen], input, textarea, button, [contenteditable="true"]')) return;
      const scope = el.closest('[data-open-files]');
      e.preventDefault();
      openRef.current(Number(el.dataset.sid), scope ? scope.dataset.openFiles.split(',').map(Number).filter(Boolean) : undefined);
    };
    document.addEventListener('dblclick', dbl);
    return () => document.removeEventListener('dblclick', dbl);
  }, []);
  // 对比窗口：2–4 个文档；starts = { 文件 id: 起始页 id }
  const openCompare = (fileIds, starts = {}) => {
    const ids = [...new Set(fileIds)];
    if (ids.length < 2) { toast('请至少选择 2 个文档进行对比', 'error'); return; }
    if (ids.length > COMPARE_MAX) toast(`最多同时对比 ${COMPARE_MAX} 个文档，已打开前 ${COMPARE_MAX} 个`, 'error');
    setModal(null);
    setCompare({ fileIds: ids.slice(0, COMPARE_MAX), starts });
  };
  const exportSlides = async (ids, kind) => {
    if (!ids.length) return;
    const md = kind === 'md';
    const out = await api.saveFile(`PPT智能体导出_${new Date().toISOString().slice(0, 16).replace(/[-T:]/g, '')}.${md ? 'md' : 'pptx'}`, kind, md ? 'exportMd' : 'export');
    if (!out) return;
    setExporting(ids.length);
    try {
      const r = await pending('export', `正在导出 ${ids.length} 页`, () => api.exportSlides(ids, out, { includeNotes: true }));
      toast(`导出完成：${r.slides} 页 → ${out}${r.size ? `（${fmtSize(r.size)}）` : ''}${r.skippedWord ? `；${r.skippedWord} 个 Word / PDF 页面不能放入 PPT，已跳过（可导出 Markdown）` : ''}`, 'info', { label: '打开', link: { type: 'open', path: out }, cat: '导出' });
    } catch (e) { toast(`导出失败：${e.message}`, 'error'); } finally { setExporting(0); }
  };

  // ---------- 全局搜索（v3.39）：Ctrl+K（可在快捷键设置中修改）；帮助、简介、指引 ----------
  const keys = useMemo(() => buildLookup(resolveKeymap(config && config.keymap)), [config && config.keymap]);
  const findRef = useRef(null);
  findRef.current = (e) => {
    if (keys.get(comboOf(e)) !== 'find' || e.defaultPrevented) return;
    e.preventDefault();
    if (finding) setFinding(false);
    else if (!modal && !compare && !tour && !document.querySelector('.overlay')) setFinding(true);
  };
  useEffect(() => { const f = (e) => findRef.current(e); window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f); }, []);
  const findPush = () => ({ // 只在界面里有的数据：通知、导出篮归类
    notice: notices.map((n) => ({ ref: n.id, title: n.msg || n.text || '', sub: n.cat || '通知', at: n.at })),
    folder: basket.meta.groups.map((g) => ({ ref: g.id || g.name, title: g.name, sub: '导出篮' })),
  });
  const showWelcome = () => setWelcome(true);
  const startTour = () => { setModal(null); setCompare(null); setWelcome(false); setTour(true); };
  const onWelcomeClose = async ({ again, next }) => {
    setWelcome(false);
    try { setConfig(await api.setConfig({ welcome: again ? 'always' : 'never' })); } catch { /* 忽略 */ }
    if (next === 'tour') startTour(); else if (next === 'help') go({ type: 'help' });
  };

  // ---------- 给各页面用的上下文：函数经稳定的包装调用最新版本，不因 App 重新渲染而变化（v3.23） ----------
  const fns = useRef({});
  fns.current = { exportSlides, openSlide, openCompare, startParse, openLink, addDir, addAllLocal, bump, setTheme, go, setView: go, setDrill, startTour, showWelcome,
    openFile: (id) => { go({ type: 'file', id, back: view, backDrill: drill }); setDrill(null); } };
  const F = useMemo(() => Object.fromEntries(Object.keys(fns.current).map((k) => [k, (...a) => fns.current[k](...a)])), []);
  const modalOpen = !!modal || !!compare;
  const ctx = useMemo(() => ({
    ...F, drill: setDrill, tasks: T.slow.tasks, allTasks: T.slow.all, taskTick, reloadLogs, refreshTasks: T.refresh, toast, basket, config, setConfig, notices, setNotices, modalOpen, view,
  }), [T.slow, taskTick, basket, config, notices, modalOpen, view]);
  const cur = T.tasks.find((t) => t.id === T.cur) || {};
  const over = (cls, close, el) => <div className="overlay" onClick={close}><div className={`modal ${cls}`} onClick={(e) => e.stopPropagation()}>{el}</div></div>;

  return (
    <AppCtx.Provider value={ctx}>
      <div className={`app ${collapsed ? 'collapsed' : ''}`}>
        <Sidebar {...{ collapsed, setCollapsed, view, toggle, T, config, version, taskMenu, setTaskMenu, startParse }} open={setView}
          badges={{ notices: notices.filter((n) => !n.read).length, basket: basket.items.length, panorama: badges.pano, logs: badges.jobs }}
          onFind={() => setFinding(true)} onFeedback={() => setFeedback(true)} onAddAll={addAllLocal} onAddDir={addDir} />
        <Routes view={view} curId={cur.id} curName={cur.name} open={setView} keep={keep} jobs={badges.jobs} fns={F} />
        {modal && over('viewer-modal', () => setModal(null), <SlideViewer fileIds={modal.fileIds} initialFileId={modal.fileId} initialSlideId={modal.slideId} terms={modal.terms} matched={modal.matched} results={modal.results} startMax={modal.max} onClose={() => setModal(null)} />)}
        {compare && over('compare-modal', () => setCompare(null), <CompareView fileIds={compare.fileIds} starts={compare.starts} onClose={() => setCompare(null)} />)}
        {finding && <GlobalSearch app={{ go: (v) => { setDrill(null); go(v); }, toast, openFeedback: () => setFeedback(true) }} push={findPush()} onClose={() => setFinding(false)} />}
        {drill && <DrillDialog spec={drill} onClose={() => setDrill(null)} />}
        <BusyHint />
        {feedback && <FeedbackDialog onClose={() => setFeedback(false)} />}
        {welcome && config && <WelcomeDialog onClose={onWelcomeClose} />}
        {tour && <Tour onClose={() => setTour(false)} go={go} setLibMode={setLibMode} onHelp={() => go({ type: 'help' })} />}
        {askWatch && <WatchAskDialog roots={askWatch.roots} onClose={onAskWatch} />}
        {exporting > 0 && <div className="overlay"><div className="spinner-box">正在导出 {exporting} 页，请稍候…</div></div>}
        <div className="toasts">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.msg}{t.action && <button className="btn tiny" onClick={t.action.run}>{t.action.label}</button>}</div>)}</div>
      </div>
    </AppCtx.Provider>
  );
}
