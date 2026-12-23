import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { pending } from './waits';
import GlobalSearch from './components/GlobalSearch';
import { buildLookup, comboOf, keysLabel, resolveKeymap } from './keymap';
import { api, on, STATUS_LABEL, isActive, fmtSize } from './api';
import { AppCtx } from './ctx';
import { appendLog, reloadLogs, logStore, liveStore } from './liveStore';
import TaskView from './components/TaskView';
import TaskMonitor from './components/TaskMonitor';
import DrillDialog from './components/DrillDialog';
import LibraryView from './components/LibraryView';
import SearchView from './components/SearchView';
import { searchQueue } from './searchQueue';
import NoticesView from './components/NoticesView';
import NotesReviewView from './components/NotesReviewView';
import FeedbackDialog from './components/FeedbackDialog';
import GroupsView from './components/GroupsView';
import BasketView from './components/BasketView';
import PptProcView from './components/PptProcView';
import GenerateView from './components/GenerateView';
import MergeView from './components/MergeView';
import MdExportView from './components/MdExportView';
import PanoramaView from './components/PanoramaView';
import LlmWikiView from './components/LlmWikiView';
import WikiChatView from './components/WikiChatView';
import TagsView from './components/TagsView';
import PluginView from './components/PluginView';
import BusyHint from './components/BusyHint';
import { quietly, setBusyPage } from './api';
import EtaLine from './components/Eta';
import AnalyticsView from './components/AnalyticsView';
import RecycleView from './components/Recycle';
import SettingsView from './components/SettingsView';
import LogView from './components/LogView';
import SlideWorkspace, { clearSlideCache, loadSlide } from './components/SlideWorkspace';
import SlideViewer, { clearFileCache } from './components/SlideViewer';
import CompareView, { COMPARE_MAX } from './components/CompareView';
import { WatchAskDialog } from './components/WatchSettings';
import { clearRelatedCache } from './components/RelatedRail';
import { Tour, WelcomeDialog, HelpView } from './components/Guide';
import PageHelp from './components/PageHelp';
import ErrorBoundary from './components/ErrorBoundary';
import JobsView from './components/JobsView';
import RefreshBar from './components/RefreshBar';
import { MENU_ITEMS, normalizeMenu } from './menuLayout';
import { recall, remember } from './lastNums';

const NOTICE_KEY = 'ppta.notices';
const NOTICE_CATS = [[/任务|解析|扫描/, '解析任务'], [/搜索|检索/, '智能搜索'], [/导出/, '导出'], [/转换|黑底|白底/, 'PPT 处理'], [/回收站|删除|还原/, '回收站'], [/设置|快捷键|主题|接口/, '设置']];
const noticeCat = (msg) => (NOTICE_CATS.find(([re]) => re.test(msg)) || [null, '其他'])[1];
const BASKET_KEY = 'ppta.basket';
const readBasket = () => { try { return JSON.parse(localStorage.getItem(BASKET_KEY) || '[]'); } catch { return []; } };
// v3.24 导出篮归类：每页记录加入时间与归类（默认按加入日期自动归类，也可新建自定义名称的归类并设为“加入到”）
const BASKET_META_KEY = 'ppta.basketMeta';
const readBasketMeta = () => { try { const m = JSON.parse(localStorage.getItem(BASKET_META_KEY) || 'null'); if (m && Array.isArray(m.groups) && m.items) return m; } catch { /* ignore */ } return { groups: [], cur: null, items: {} }; };
const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const readLS = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
const base = (p) => String(p || '').split(/[\\/]/).pop();

// 解析动态只保留最近的文件记录（上万个文件时完整列表会让每次更新都复制整个数组，界面假死）
const FILES_KEEP = 500;
const pushFile = (list, item) => (list.length >= FILES_KEEP ? [...list.slice(-(FILES_KEEP - 1)), item] : [...list, item]);
// 把主进程推送的解析进度事件归并为每个任务的实时状态
function reduceProgress(prev, e) {
  const cur = { feed: [], files: [], ...(prev[e.taskId] || {}) };
  const feed = (line) => { cur.feed = [...cur.feed.slice(-599), line]; };
  const t = new Date(e.at).toLocaleTimeString('zh-CN', { hour12: false });
  switch (e.stage) {
    case 'scanning': cur.stage = 'scanning'; cur.scan = { dirs: e.dirs, found: e.found, current: e.current }; break;
    case 'scanned': cur.total = e.total; cur.files = []; cur.index = 0; feed(`${t} 🔍 扫描完成：共发现 ${e.total} 个文档`); break;
    case 'file': Object.assign(cur, { stage: 'file', index: e.index, total: e.total, file: e.file, slide: 0, slideTotal: 0, slideTitle: '' }); feed(`${t} 📄 [${e.index}/${e.total}] ${base(e.file)}`); break;
    case 'parse': case 'thumb': case 'store': cur.stage = e.stage; if (e.stage === 'thumb') feed(`${t}    🖼 生成页面截图…`); break;
    case 'slide': Object.assign(cur, { stage: 'slide', slide: e.slide, slideTotal: e.slideTotal, slideTitle: e.slideTitle, unit: e.unit });
      cur.scans = [...(cur.scans || []).slice(-200), { seq: (cur.seq = (cur.seq || 0) + 1), file: e.file, index: cur.index, total: cur.total, slide: e.slide, slideTotal: e.slideTotal, title: e.slideTitle, unit: e.unit, kind: e.kind, detail: e.detail }];
      feed(`${t}    第 ${e.slide}/${e.slideTotal} ${e.unit || '页'}：${e.slideTitle || '（无标题）'}`); break;
    case 'parsed': cur.stage = 'parsed'; cur.files = pushFile(cur.files, { file: e.file, kind: e.kind, slides: e.slides, unit: e.unit, dark: e.dark, notes: e.notes, videos: e.videos, ms: e.ms, titles: e.titles, action: 'parsed' });
      feed(`${t}    ✅ 解析完成：${e.slides} ${e.unit || '页'}，${e.ms}ms`); break;
    case 'result': cur.files = pushFile(cur.files, { file: e.file, action: e.action }); feed(`${t}    ${e.action === 'failed' ? '❌ 解析失败' : e.action === 'skipped' ? '⏭ 已解析过，跳过' : '♻️ 重复文件，未重复解析'}`); break;
    case 'tag': cur.stage = 'tag'; cur.files = cur.files.map((f) => (f.file === e.file ? { ...f, tags: e.tags, category: e.category } : f));
      cur.tagFeed = [...(cur.tagFeed || []).slice(-60), { seq: (cur.seq = (cur.seq || 0) + 1), file: e.file, tags: e.tags, category: e.category }]; feed(`${t} 🏷 ${base(e.file)}：${e.category} · ${e.tags.slice(0, 10).join('、')}…`); break;
    case 'relate': cur.relate = e; feed(`${t} 🔗 页面关联：${e.pages} 页已打页面标签，${e.linked} 页有相似推荐（相似 PPT 页 ${e.ppt} 条${e.withWord ? `，文档（Word / PDF）↔ PPT ${e.word} 条` : ''}）`); break;
    case 'done': cur.stage = 'done'; cur.message = e.message; feed(`${t} 🏁 任务结束：${e.message}`); break;
    // 子任务（v3.5）：总任务的解析动态显示正在执行的子任务
    case 'split': cur.parts = e.parts; feed(`${t} 🧩 共 ${e.total} 个文档，超过每个子任务 ${e.size} 个的上限，拆分为 ${e.parts} 个子任务依次执行`); break;
    case 'subscanned': cur.total = e.total; cur.files = []; cur.index = 0; cur.sub = e.sub; cur.subLabel = e.subLabel; feed(`${t} ▶ ${e.subLabel}：${e.total} 个文档`); break;
    case 'subdone': feed(`${t} ✔ ${e.subLabel} 结束：${e.message}`); break;
    default: break;
  }
  const next = { ...prev, [e.taskId]: cur };
  // 解析动态只保留最近 20 个任务（v3.12：子任务很多时不无限累积）
  const keys = Object.keys(next);
  if (keys.length > 20) for (const k of keys.slice(0, keys.length - 20)) if (k !== String(e.taskId)) delete next[k];
  return next;
}

export default function App() {
  const [collapsed, setCollapsedState] = useState(() => readLS('ppta.sbCollapsed', '0') === '1');
  const setCollapsed = (v) => { setCollapsedState(v); try { localStorage.setItem('ppta.sbCollapsed', v ? '1' : '0'); } catch { /* ignore */ } };
  // 侧栏分区（解析任务 / 功能 / 智能模块）可单独折叠，状态记忆
  const [folded, setFolded] = useState(() => { try { return JSON.parse(readLS('ppta.sbFolded', '{}')); } catch { return {}; } });
  const fold = (k) => setFolded((f) => { const n = { ...f, [k]: !f[k] }; try { localStorage.setItem('ppta.sbFolded', JSON.stringify(n)); } catch { /* ignore */ } return n; });
  const secHead = (k, label, short, extra = null) => (
    <div className={`sb-section fold ${folded[k] ? 'folded' : ''}`} onClick={() => fold(k)} title={folded[k] ? '展开' : '折叠'}>
      {collapsed ? (folded[k] ? '▸' : short || '▾') : <><span className="caret">{folded[k] ? '▸' : '▾'}</span>{label}{extra && <><span className="spacer" /><span onClick={(e) => e.stopPropagation()}>{extra}</span></>}</>}
    </div>
  );
  const [view, setViewState] = useState({ type: 'search' });
  const [subOpen, setSubOpen] = useState({});
  setBusyPage(`${view.type}|${view.id || view.taskId || view.sub || ''}|${view.tab || ''}`); // 加载提示只在发起它的页面显示（v3.39）：在子组件读取数据之前更新
  // 崩溃报告用：记录打开的页面（不写日志，只进“最近操作”）
  useEffect(() => { api.clientLog('trace', `打开页面 ${view.type}${view.tab ? `/${view.tab}` : ''}${view.mode ? `/${view.mode}` : ''}`).catch(() => {}); }, [view.type, view.tab, view.mode]);
  const [feedback, setFeedback] = useState(false);
  // 设置按钮：第一次点击打开设置，再次点击收起并还原打开前的界面
  const prevView = useRef(null);
  const helpPrev = useRef(null); // 打开帮助指南前的视图（收起帮助时还原）
  // 解析任务标题右侧的按钮：在右侧打开 / 收起“全部任务与历史”（收起时回到原来的界面）
  const toggleAllTasks = () => {
    if (view.type === 'monitor') { setViewState(prevView.current && prevView.current.type !== 'monitor' ? prevView.current : { type: 'search' }); return; }
    prevView.current = view; setViewState({ type: 'monitor', tab: 'queue' });
  };
  const toggleSettings = () => {
    if (view.type === 'settings') { setViewState(prevView.current && prevView.current.type !== 'settings' ? prevView.current : { type: 'search' }); return; }
    prevView.current = view; setViewState({ type: 'settings' });
  };
  const [taskMenu, setTaskMenu] = useState(true); // 选中任务下方的“任务详情”菜单是否展开
  // 侧栏任务列表：超过 3 个任务时只显示 3 个的高度，可滚动；底部拖动条可上下拖动调整高度（记住在 ppta.sbTasksH）
  const tasksBox = useRef(null);
  const [sbScrolled, setSbScrolled] = useState(false);
  const [userTasksH, setUserTasksH] = useState(() => { try { return Number(localStorage.getItem('ppta.sbTasksH')) || null; } catch { return null; } });
  const [autoTasksH, setAutoTasksH] = useState(null);
  const tasksH = userTasksH || autoTasksH;
  const saveTasksH = (h) => { setUserTasksH(h); try { if (h) localStorage.setItem('ppta.sbTasksH', String(h)); else localStorage.removeItem('ppta.sbTasksH'); } catch { /* ignore */ } };
  const dragTasksH = (e) => {
    e.preventDefault();
    const box = tasksBox.current; if (!box) return;
    const y0 = e.clientY, h0 = box.getBoundingClientRect().height;
    const move = (ev) => saveTasksH(Math.round(Math.max(90, Math.min(window.innerHeight * 0.5, h0 + ev.clientY - y0))));
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); document.body.classList.remove('resizing-v'); };
    document.body.classList.add('resizing-v');
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  };
  const [version, setVersion] = useState('');
  useEffect(() => { api.appVersion().then(setVersion).catch(() => {}); }, []);
  // 当前选择的解析任务：“任务详情”模块下的菜单只显示该任务的内容
  const [curTask, setCurTaskState] = useState(() => Number(readLS('ppta.curTask', '0')) || null);
  const setCurTask = (id) => { setCurTaskState(id); try { localStorage.setItem('ppta.curTask', String(id || '')); } catch { /* ignore */ } };
  // 兼容旧的跳转写法：{ type: 'monitor', taskId } 表示某个任务的解析过程
  const setView = (v) => {
    // back: true 表示记住当前视图，目标页左上角显示“← 返回”回到这里（如从“全部任务与历史”查看某个任务）
    const back = v && v.back === true ? view : v && v.back;
    if (v && v.type === 'help' && view.type !== 'help') helpPrev.current = view;
    if (v && v.type === 'settings' && view.type !== 'settings') prevView.current = view; // 从其他页面“去设置”后，收起设置回到原页面
    // 子任务：侧栏选中其总任务；任务概览显示子任务本身（view.sub），解析动态 / 过程显示总任务
    const parentOf = (id) => { const t = allTasks.find((x) => x.id === id); return t && t.parent_id ? t.parent_id : null; };
    if (v && v.type === 'monitor' && v.taskId) { setCurTask(parentOf(v.taskId) || v.taskId); setViewState({ type: 'tmonitor', tab: v.tab === 'history' ? 'history' : 'live', back }); return; }
    if (v && v.type === 'task' && v.id) { const pid = parentOf(v.id); setCurTask(pid || v.id); setTaskMenu(true); setViewState({ type: 'task', back, ...(pid ? { sub: v.id } : {}) }); return; }
    if (v && v.type === 'library') { setViewState({ type: 'alllib' }); return; }
    if (v && (v.type === 'convert' || v.type === 'fontunify')) { setViewState({ ...v, type: 'pptproc', op: v.type === 'convert' ? 'convert' : 'font' }); return; } // v3.35 合并前的跳转（旧通知等）
    setViewState(v);
  };
  // v3.25：启动时先显示上次的任务列表（侧栏 1 秒内出数字），接口返回后替换
  const [allTasks, setTasks] = useState(() => recall('sidebar.tasks', [])); // 含子任务
  const tasksLoaded = useRef(false);
  useEffect(() => { if (tasksLoaded.current) remember('sidebar.tasks', allTasks.filter((t) => !t.parent_id).slice(0, 200)); }, [allTasks]);
  // 侧栏、任务队列等只显示总任务（子任务在总任务的“子任务”页签中）
  const tasks = useMemo(() => allTasks.filter((t) => !t.parent_id), [allTasks]);
  // 默认高度 = 前 3 个任务（含展开在其下方的任务详情菜单）的高度
  useLayoutEffect(() => {
    const box = tasksBox.current;
    if (!box || tasks.length <= 3) { setAutoTasksH(null); return; }
    const rows = box.querySelectorAll(':scope > .sb-task');
    if (rows.length > 3) setAutoTasksH(Math.round(rows[3].offsetTop - box.offsetTop + 2));
  }, [tasks.length, curTask, taskMenu, folded.tasks, collapsed]);
  // 选中的任务不在可见范围时滚动到它
  useEffect(() => { const el = tasksBox.current && tasksBox.current.querySelector('.sb-task.active'); if (el) el.scrollIntoView({ block: 'nearest' }); }, [curTask]);
  const [liveTasks, setLiveTasks] = useState({});
  const [taskTick, setTaskTick] = useState(0);
  const [basket, setBasket] = useState(readBasket);
  const [basketMeta, setBasketMeta] = useState(readBasketMeta);
  const [toasts, setToasts] = useState([]);
  const [modal, setModal] = useState(null);
  const [drill, setDrill] = useState(null); // 统计数字下钻清单
  const [compare, setCompare] = useState(null);
  const [askWatch, setAskWatch] = useState(null);
  const [welcome, setWelcome] = useState(false);
  const [tour, setTour] = useState(false);
  const [config, setConfig] = useState(null);
  const [allLibMode, setAllLibMode] = useState('overview');
  const [searchState, setSearchState] = useState({});
  const [genState, setGenState] = useState({});
  const [exporting, setExporting] = useState(null);
  const [themeMode, setThemeMode] = useState(() => readLS('ppta.theme', 'system'));
  const [sysTheme, setSysTheme] = useState(() => (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'));
  const [addMenu, setAddMenu] = useState(false);

  const theme = themeMode === 'system' ? sysTheme : themeMode;
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  // 界面框架画出来之后主进程才打开资料库（v3.40.1）
  useEffect(() => { const f = () => window.ppta && window.ppta.mounted && window.ppta.mounted(); requestAnimationFrame(() => setTimeout(() => { f(); if (window.ppta && window.ppta.painted) window.ppta.painted(); }, 0)); setTimeout(f, 500); }, []); // 最小化启动时没有画面刷新，由定时器通知
  const setTheme = (m) => { setThemeMode(m); try { localStorage.setItem('ppta.theme', m); } catch { /* ignore */ } api.setUiTheme(m).then(setConfig).catch(() => {}); };

  // 通知：每条提示都记入“维护 → 通知管理”（本机保存最近 500 条）；action.link 为可序列化的跳转目标，点击通知可再次跳转
  const [notices, setNotices] = useState(() => { try { return JSON.parse(localStorage.getItem(NOTICE_KEY) || '[]'); } catch { return []; } });
  useEffect(() => on('trashRestore', (e) => { if (e && e.kind === 'notices' && e.data && Array.isArray(e.data.items)) setNotices((n) => { const have = new Set(n.map((x) => x.id)); return [...e.data.items.filter((x) => !have.has(x.id)), ...n].sort((a, b) => b.at - a.at).slice(0, 500); }); }), []);
  useEffect(() => { try { localStorage.setItem(NOTICE_KEY, JSON.stringify(notices.slice(0, 500))); } catch { /* ignore */ } }, [notices]);
  const linkRef = useRef(null);
  const toast = useCallback((msg, kind = 'info', action) => {
    const id = Math.random();
    const link = (action && action.link) || null;
    const run = action && (action.run || (link ? () => linkRef.current && linkRef.current(link) : null));
    setToasts((t) => [...t, { id, msg, kind, action: run ? { label: action.label || '查看', run } : null }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 8000 : 5000);
    setNotices((n) => [{ id: `${Date.now()}-${Math.round(id * 1e6)}`, at: Date.now(), msg, kind, link, label: action && action.label, cat: (action && action.cat) || noticeCat(msg), read: false }, ...n].slice(0, 500));
  }, []);
  const refreshTasks = useCallback(() => quietly(() => api.tasks()).then((t) => { tasksLoaded.current = true; setTasks(t); }), []);
  const tasksRef = useRef([]);
  useEffect(() => { tasksRef.current = allTasks; }, [allTasks]);
  useEffect(() => { if (tasks.length && !tasks.some((t) => t.id === curTask)) setCurTask(tasks[0].id); if (!tasks.length && curTask) setCurTask(null); }, [tasks]);
  const bump = () => { clearSlideCache(); clearFileCache(); clearRelatedCache(); setTaskTick((x) => x + 1); };

  // 用户操作界面时通知主进程（每秒最多一次）：解析任务据此让路（设置 → 常规 → 资源与优先级，v3.11）
  useEffect(() => {
    let last = 0;
    const f = () => { const n = Date.now(); if (n - last > 1000) { last = n; api.userActivity().catch(() => {}); } };
    const evs = ['pointerdown', 'keydown', 'wheel'];
    for (const e of evs) window.addEventListener(e, f, { passive: true, capture: true });
    return () => { for (const e of evs) window.removeEventListener(e, f, { capture: true }); };
  }, []);
  useEffect(() => {
    refreshTasks(); reloadLogs();
    // 启动时先询问数据目录（未勾选“记住选择”时），关闭后再显示启动简介
    api.getConfig().then((c) => { setConfig(c); if (c.welcome !== 'never') setWelcome(true); if (c.uiTheme && c.uiTheme !== readLS('ppta.theme', '')) { setThemeMode(c.uiTheme); try { localStorage.setItem('ppta.theme', c.uiTheme); } catch { /* ignore */ } } });
    api.systemTheme().then(setSysTheme).catch(() => {});
    const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
    const onMq = () => setSysTheme(mq.matches ? 'light' : 'dark');
    if (mq) mq.addEventListener('change', onMq);
    const off0 = on('systemTheme', setSysTheme);
    // 任务状态：主进程每 120ms 合并推送一批；直接合并进任务列表，侧栏、任务概览、解析动态等各处用同一份状态
    const prevStatus = {};
    const onTask = (t) => {
      setLiveTasks((m) => ({ ...m, [t.id]: t }));
      const known = tasksRef.current.find((x) => x.id === t.id);
      const before = prevStatus[t.id] !== undefined ? prevStatus[t.id] : known && known.status;
      prevStatus[t.id] = t.status;
      if (before === t.status) return;
      if (t.parent_id) return; // 子任务的完成 / 暂停不单独提示，由总任务汇总提示
      // 状态变为结束时提示一次（之前是排队 / 解析中 / 暂停中）
      if (['done', 'failed', 'cancelled', 'paused'].includes(t.status) && t.finished_at && !t.quiet && ['pending', 'running', 'pausing'].includes(before)) {
        bump();
        const repeat = /增量扫描|补扫/.test(t.message || '') ? 0 : (t.skipped || 0) + (t.duplicate || 0);
        toast(`任务「${t.name}」${STATUS_LABEL[t.status]}：${t.message || ''}${repeat ? `（${repeat} 个文件已解析过，可在“解析任务”中选择是否重新解析）` : ''}`, t.status === 'failed' ? 'error' : 'info', { label: '查看任务', link: { type: 'task', id: t.id }, cat: '解析任务' });
      }
    };
    // 状态变化（开始 / 排队 / 暂停 / 结束）时再整体刷新一次，更新其他任务的排队位置等；解析中的进度更新不刷新
    let softTimer = null;
    const softRefresh = () => { clearTimeout(softTimer); softTimer = setTimeout(refreshTasks, 400); };
    const off1 = on('taskBatch', (list) => {
      if (list.some((t) => t.status !== 'running' || (tasksRef.current.find((x) => x.id === t.id) || {}).status !== 'running')) softRefresh();
      setTasks((ts) => {
        const byId = new Map(list.map((t) => [t.id, t]));
        const known = new Set(ts.map((t) => t.id));
        if (list.some((t) => !known.has(t.id))) setTimeout(refreshTasks, 0);
        return ts.map((t) => (byId.has(t.id) ? { ...t, ...byId.get(t.id) } : t));
      });
      for (const t of list) onTask(t);
    });
    const offLib = on('library', () => bump());
    // 插件（智能总结脚本）失败 / 自动暂停：只提示，不影响解析任务
    const offApp = on('appNotice', (n) => toast(n.msg, n.kind === 'error' ? 'error' : n.kind === 'warn' ? 'warn' : 'info', { label: n.label, link: n.link, cat: n.cat || '系统' }));
    const offPlug = on('pluginNotice', (n) => toast(n.msg, n.kind === 'error' ? 'error' : 'info', { label: '查看 PPT_Agent', link: { type: 'view', view: { type: 'plugins' } }, cat: 'PPT_Agent' }));
    const off2 = on('log', appendLog); // v3.23：日志不进 App 状态，只有运行日志页订阅
    // 内存超过上限时（主进程通知）：只保留正在执行的任务的解析动态，日志只留最近 2000 行
    const offMem = on('releaseMemory', () => { logStore.set((l) => l.slice(-2000)); liveStore.set((s) => ({ ...s, progress: ((p) => { const keep = {}; for (const [k, v] of Object.entries(p)) if (v && v.stage !== 'done') keep[k] = v; return keep; })(s.progress) })); });
    // 解析进度（每 120ms 一批）只进 liveStore，不让整个界面重新渲染（v3.23）
    const off3 = on('progressBatch', (list) => liveStore.set((st) => ({ ...st, progress: list.reduce(reduceProgress, st.progress) })));
    return () => { off0(); off1(); off2(); off3(); offLib(); offPlug(); offApp(); offMem(); if (mq) mq.removeEventListener('change', onMq); };
  }, []);
  useEffect(() => { try { localStorage.setItem(BASKET_KEY, JSON.stringify(basket)); } catch { /* ignore */ } }, [basket]);
  useEffect(() => { try { localStorage.setItem(BASKET_META_KEY, JSON.stringify(basketMeta)); } catch { /* ignore */ } }, [basketMeta]);

  const addDir = async () => {
    setAddMenu(false);
    const dirs = await api.selectDir();
    let last = null;
    for (const d of dirs) {
      try { last = await api.addTask(d); toast(`已添加任务：${d}（正在扫描目录结构；在“📂 目录”中选择文件夹开始解析）`, 'info', { label: '查看任务', link: { type: 'task', id: last }, cat: '解析任务' }); } catch (e) { toast(e.message, 'error'); }
    }
    if (last) { await api.startTask(last, { scanOnly: true }).catch(() => {}); await refreshTasks(); setCurTask(last); setViewState({ type: 'task' }); }
  };
  const addAllLocal = async () => {
    setAddMenu(false);
    // 已有整机任务时直接打开（不重复添加），在“📂 目录”中重新扫描 / 选择文件夹
    const all = tasks.find((t) => !t.parent_id && t.name === '本机全部文档');
    if (all) { setCurTask(all.id); setViewState({ type: 'task' }); toast('已打开“本机全部文档”任务：在“📂 目录”中选择文件夹开始解析，或“重新扫描目录”', 'info', { cat: '解析任务' }); return; }
    setAskWatch({ roots: await api.localRoots() });
  };
  // 全盘扫描：询问是否监测更新和新增的文档（每天定时增量扫描）
  const onAskWatch = async (r) => {
    setAskWatch(null);
    if (!r) return;
    try {
      if (r.watch) setConfig(await api.setConfig({ watch: { time: r.time, catchUp: r.catchUp } }));
      const nid = await api.addAllLocalTask({ watch: r.watch, time: r.time });
      await api.startTask(nid, { scanOnly: true }).catch(() => {}); // 先只扫描目录结构（不解析），在“📂 目录”中选择文件夹开始
      setConfig(await api.getConfig());
      await refreshTasks(); setCurTask(nid); setViewState({ type: 'task' });
      toast(`已添加“本机全部文档”任务，正在扫描目录结构；在“📂 目录”中选择文件夹开始解析${r.watch ? `；首次解析完成后，每天 ${r.time} 自动增量扫描新增和修改的文档` : ''}`, 'info', { label: '查看任务', link: { type: 'task', id: nid }, cat: '解析任务' });
    } catch (e) { toast(e.message, 'error'); }
  };

  const exportSlides = async (ids, kind) => {
    if (!ids.length) return;
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-T:]/g, '');
    const out = await api.saveFile(`PPT智能体导出_${stamp}.${kind === 'md' ? 'md' : 'pptx'}`, kind, kind === 'md' ? 'exportMd' : 'export');
    if (!out) return;
    setExporting({ n: ids.length });
    try {
      const r = await pending('export', `正在导出 ${ids.length} 页`, () => api.exportSlides(ids, out, { includeNotes: true }));
      toast(`导出完成：${r.slides} 页 → ${out}${r.size ? '（' + fmtSize(r.size) + '）' : ''}${r.skippedWord ? `；${r.skippedWord} 个 Word / PDF 页面不能放入 PPT，已跳过（可导出 Markdown）` : ''}`, 'info', { label: '打开', link: { type: 'open', path: out }, cat: '导出' });
    } catch (e) { toast('导出失败：' + e.message, 'error'); } finally { setExporting(null); }
  };

  const basketApi = useMemo(() => ({
    items: basket,
    meta: basketMeta,
    add: (ids) => {
      const now = Date.now();
      const fresh = ids.filter((x) => !basket.includes(x) || !basketMeta.items[x]); // 已在导出篮但没有归类记录的页面也记入当前归类
      setBasketMeta((m) => {
        let { groups, cur } = m;
        if (cur && !groups.some((g) => g.id === cur)) cur = null;
        let gid = cur;
        if (!gid) { // 默认：按加入日期自动归类
          gid = `d-${dayKey(now)}`;
          if (!groups.some((g) => g.id === gid)) groups = [...groups, { id: gid, name: dayKey(now), at: now, auto: true }];
        }
        const items = { ...m.items };
        for (const id of fresh) items[id] = { at: now, g: gid };
        return { groups, cur, items };
      });
      setBasket((b) => { const s = new Set(b); const n = [...b, ...ids.filter((x) => !s.has(x))]; toast(`已加入导出篮：${n.length - b.length} 页（共 ${n.length} 页）`); return n; });
    },
    setCur: (gid) => setBasketMeta((m) => ({ ...m, cur: gid || null })),
    newGroup: (name) => { const id = `c-${Date.now().toString(36)}`; setBasketMeta((m) => ({ ...m, groups: [...m.groups, { id, name: String(name || '').trim() || dayKey(Date.now()), at: Date.now() }] })); return id; },
    renameGroup: (gid, name) => setBasketMeta((m) => ({ ...m, groups: m.groups.map((g) => (g.id === gid ? { ...g, name: String(name || '').trim() || g.name, auto: false } : g)) })),
    assign: (ids, gid) => setBasketMeta((m) => { const items = { ...m.items }; for (const id of ids) items[id] = { at: (items[id] && items[id].at) || null, g: gid }; return { ...m, items }; }),
    dropGroup: (gid) => setBasketMeta((m) => ({ ...m, groups: m.groups.filter((g) => g.id !== gid), cur: m.cur === gid ? null : m.cur })),
    remove: (id) => setBasket((b) => b.filter((x) => x !== id)),
    move: (i, d) => setBasket((b) => { const n = [...b]; const j = i + d; if (j < 0 || j >= n.length) return b; [n[i], n[j]] = [n[j], n[i]]; return n; }),
    swap: (a, b) => setBasket((l) => { const i = l.indexOf(a), j = l.indexOf(b); if (i < 0 || j < 0) return l; const n = [...l]; [n[i], n[j]] = [n[j], n[i]]; return n; }),
    clear: () => setBasket([]),
  }), [basket, basketMeta]);
  // 移出导出篮的页面不再保留归类记录（空的自动日期归类一并去掉）
  useEffect(() => {
    const keep = new Set(basket.map(String));
    setBasketMeta((m) => {
      const stale = Object.keys(m.items).filter((k) => !keep.has(k));
      if (!stale.length) return m;
      const items = { ...m.items }; for (const k of stale) delete items[k];
      const used = new Set(Object.values(items).map((x) => x.g));
      return { ...m, items, groups: m.groups.filter((g) => !g.auto || used.has(g.id) || g.id === m.cur) };
    });
  }, [basket]);

  // results：从搜索结果打开时的结果页面顺序（左右键在搜索结果之间翻页）
  const openSlide = async (id, fileIds, terms, matched, results, opts = {}) => {
    const s = await loadSlide(id);
    if (s) setModal({ slideId: id, fileId: s.file_id, fileIds: fileIds && fileIds.length ? fileIds : [s.file_id], terms: terms || [], matched: matched || [], results: results || null, max: !!opts.max });
  };
  // 搜索队列中的搜索完成：提示并可直接查看结果
  useEffect(() => {
    searchQueue.setOnDone((it) => toast(`搜索完成：「${it.q}」文件 ${it.files} · 页面 ${it.light + it.dark + it.word + (it.pdf || 0)}`, 'info', { label: '查看结果', link: { type: 'search', historyId: it.historyId, q: it.q }, cat: '智能搜索' }));
    return () => searchQueue.setOnDone(null);
  }, [toast]);
  // 通知跳转目标
  const openLink = (link) => {
    if (!link) return;
    if (link.type === 'task') { setCurTask(link.id); setViewState({ type: 'task' }); }
    else if (link.type === 'tmonitor') { setCurTask(link.id); setViewState({ type: 'tmonitor', tab: link.tab || 'live' }); }
    else if (link.type === 'search') api.searchHistoryResult(link.historyId).then((r) => { setViewState({ type: 'search' }); setSearchState({ q: link.q || r.analysis.raw, result: r, tab: r.slides.light.length ? 'light' : r.slides.dark.length ? 'dark' : 'word' }); }).catch((e) => toast(e.message, 'error'));
    else if (link.type === 'open') api.openPath(link.path).catch((e) => toast(e.message, 'error'));
    else if (link.type === 'reveal') api.showItem(link.path);
    else if (link.type === 'view') setViewState(link.view);
  };
  linkRef.current = openLink;
  // 开始 / 继续解析后自动跳转到该任务的“解析动态”
  const startParse = async (id, how = 'start') => {
    try {
      const r = await (how === 'resume' ? api.resumeTask(id) : how === 'watch' ? api.runWatch([id]) : api.startTask(id));
      refreshTasks();
      setCurTask(id); setModal(null); setDrill(null); setCompare(null);
      setViewState({ type: 'tmonitor', tab: 'live' });
      return r;
    } catch (e) { toast(e.message, 'error'); return null; }
  };
  // 双击任何 PPT 原版页面（缩略图 / 原始页）直接进入逐页浏览；浏览 / 对比窗口内的双击保留为最大化
  const openRef = useRef(openSlide);
  openRef.current = openSlide;
  useEffect(() => {
    const dbl = (e) => {
      const el = e.target.closest && e.target.closest('[data-sid]');
      if (!el || !el.dataset.sid || e.target.closest('.viewer, .compare, [data-noopen], input, textarea, button, [contenteditable="true"]')) return;
      const scope = el.closest('[data-open-files]');
      const fileIds = scope ? scope.dataset.openFiles.split(',').map(Number).filter(Boolean) : undefined;
      e.preventDefault();
      openRef.current(Number(el.dataset.sid), fileIds);
    };
    document.addEventListener('dblclick', dbl);
    return () => document.removeEventListener('dblclick', dbl);
  }, []);
  // 对比窗口：2–4 个文档；starts 为 { fileId: 起始页 id }
  const openCompare = (fileIds, starts = {}) => {
    const ids = [...new Set(fileIds)];
    if (ids.length < 2) { toast('请至少选择 2 个文档进行对比', 'error'); return; }
    if (ids.length > COMPARE_MAX) toast(`最多同时对比 ${COMPARE_MAX} 个文档，已打开前 ${COMPARE_MAX} 个`, 'error');
    setModal(null);
    setCompare({ fileIds: ids.slice(0, COMPARE_MAX), starts });
  };
  // 全局搜索（v3.39）：帮助按钮下方的搜索框，Ctrl+K（可在快捷键设置中修改）
  const [finding, setFinding] = useState(false);
  const globalKeys = useMemo(() => buildLookup(resolveKeymap(config && config.keymap)), [config && config.keymap]);
  const findRef = useRef(null);
  findRef.current = (e) => {
    if (globalKeys.get(comboOf(e)) !== 'find' || e.defaultPrevented) return;
    e.preventDefault();
    if (finding) { setFinding(false); return; }
    if (!modal && !compare && !tour && !document.querySelector('.overlay')) setFinding(true);
  };
  useEffect(() => { const f = (e) => findRef.current(e); window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f); }, []);
  const findPush = () => ({
    notice: notices.map((n) => ({ ref: n.id, title: n.msg || n.text || '', sub: n.cat || '通知', at: n.at })),
    folder: (basketMeta.groups || []).map((g) => ({ ref: g.id || g.name, title: g.name, sub: '导出篮' })),
  });
  // 帮助按钮：第一次点击打开帮助指南，再次点击收起并回到打开帮助前的界面（不论从哪里打开的帮助）
  const toggleHelp = () => {
    if (view.type === 'help') { const p = helpPrev.current; setViewState(p && p.type !== 'help' ? p : { type: 'search' }); return; }
    helpPrev.current = view; setViewState({ type: 'help' });
  };
  const startTour = () => { setModal(null); setCompare(null); setWelcome(false); setTour(true); };
  const onWelcomeClose = async ({ again, next }) => {
    setWelcome(false);
    try { setConfig(await api.setConfig({ welcome: again ? 'always' : 'never' })); } catch { /* ignore */ }
    if (next === 'tour') startTour();
    else if (next === 'help') setView({ type: 'help' });
  };
  // v3.23：上下文只在需要时变化。任务列表在解析时每 120ms 更新：上下文中的任务列表只在任务增减 / 状态 / 名称变化时立即更新，
  // 其余最多 3 秒更新一次；需要实时进度的页面（任务概览、解析动态、解析历史、子任务）用 liveStore 的 useLive()。
  useEffect(() => { liveStore.set((st) => ({ ...st, liveTasks, allTasks, tasks })); }, [liveTasks, allTasks, tasks]);
  const [ctxAll, setCtxAll] = useState([]);
  const ctxKey = useRef('');
  const ctxTimer = useRef(null);
  useEffect(() => {
    const key = allTasks.map((t) => `${t.id}:${t.status}:${t.name}:${t.watch ? 1 : 0}:${t.deleted ? 1 : 0}`).join('|');
    if (key !== ctxKey.current) { ctxKey.current = key; clearTimeout(ctxTimer.current); ctxTimer.current = null; setCtxAll(allTasks); return; }
    if (!ctxTimer.current) ctxTimer.current = setTimeout(() => { ctxTimer.current = null; setCtxAll(tasksRef.current); }, 3000);
  }, [allTasks]);
  useEffect(() => () => clearTimeout(ctxTimer.current), []);
  const ctxTasks = useMemo(() => ctxAll.filter((t) => !t.parent_id), [ctxAll]);
  // 函数一律经稳定的包装调用最新版本（不因 App 重新渲染而变化）
  const fns = useRef({});
  fns.current = { exportSlides, openSlide, openCompare, startParse, openLink, addDir, addAllLocal, bump, setTheme, setView, setDrill, startTour,
    openFile: (id) => { setView({ type: 'file', id, back: view, backDrill: drill }); setDrill(null); } };
  const stableFns = useMemo(() => { const o = {}; for (const k of Object.keys(fns.current)) o[k] = (...a) => fns.current[k](...a); return o; }, []);
  // v3.29 全景图：增量补充的未读条目数（侧栏红色角标）；生成结束或页面中标为已读后刷新
  const [panoUnread, setPanoUnread] = useState(0);
  useEffect(() => {
    const load = () => api.panoList().then((l) => setPanoUnread(l.reduce((n, r) => n + (r.unread || 0), 0))).catch(() => {});
    load();
    const off = on('pano', (d) => { if (!d.running) load(); });
    window.addEventListener('ppta-pano-read', load);
    return () => { off(); window.removeEventListener('ppta-pano-read', load); };
  }, []);
  // v3.34 异步任务：侧栏角标 = 正在进行、排队与暂停的数量
  const [jobsActive, setJobsActive] = useState(0);
  useEffect(() => { api.jobsList().then((r) => setJobsActive(r.active)).catch(() => {}); return on('jobs', (d) => { if (d.active !== undefined) setJobsActive(d.active); }); }, []);
  const modalOpen = !!modal || !!compare;
  const ctx = useMemo(() => ({
    ...stableFns, go: stableFns.setView, drill: setDrill, tasks: ctxTasks, allTasks: ctxAll, taskTick, reloadLogs, refreshTasks, toast, basket: basketApi, config, setConfig,
    notices, setNotices, modalOpen, view,
  }), [ctxTasks, ctxAll, taskTick, basketApi, config, notices, modalOpen, view]);

  const cur = tasks.find((t) => t.id === curTask) || null;
  const SCOPED = ['task', 'tmonitor'];
  // 左侧菜单：解析任务（选择任务）→ 任务详情（只显示所选任务）→ 总览分析（全部历史）→ 智能模块 → 维护 → 底部工具
  const taskNav = [
    { key: 'task', icon: '📁', label: '任务概览' },
    { key: 'tmonitor', icon: '⚙️', label: '解析过程', sub: [['live', '解析动态'], ['history', '解析历史']] },
  ];
  // v3.24：总览 / 智能 / 维护等分组与菜单项的顺序、归属、隐藏由“设置 → 菜单布局”决定（config.menu）
  const navDefs = {
    monitor: { label: `全部任务与历史${tasks.some((t) => isActive(t)) ? ' ●' : ''}`, sub: [['queue', '任务队列'], ['live', '解析动态'], ['history', '解析历史']] },
    notices: { badge: notices.filter((n) => !n.read).length || '' },
    basket: { badge: basket.length || '' },
    panorama: { badge: panoUnread || '', unread: true },
    logs: { badge: jobsActive || '', badgeTitle: '进行中的异步任务' },
    merge: { wip: true },
    plugins: { plugin: true }, // 插件位（v3.5）；v3.11 PPT_Agent：大模型解析入库
  };
  const menu = useMemo(() => normalizeMenu(config ? config.menu : recall('config.menu')), [config && config.menu]);
  useEffect(() => { if (config) remember('config.menu', config.menu || null); }, [config && config.menu]);
  const hiddenItems = new Set(menu.hidden);
  // 点击任务：选中并在任务下方展开“任务详情”菜单（任务概览 / 解析过程）；再次点击已选中的任务收起菜单
  const selectTask = (t) => {
    if (t.id === curTask && SCOPED.includes(view.type)) { setTaskMenu((v) => !v); return; }
    setCurTask(t.id); setTaskMenu(true);
    if (['running', 'pending', 'pausing'].includes(t.status)) setViewState({ type: 'tmonitor', tab: 'live' });
    else if (!SCOPED.includes(view.type)) setViewState({ type: 'task' });
  };
  // 有子菜单的菜单项：首次点击打开并展开子菜单，再次点击折叠 / 展开子菜单
  const clickNav = (n) => {
    if (n.sub && view.type === n.key) { setSubOpen((m) => ({ ...m, [n.key]: m[n.key] === false })); return; }
    if (n.sub) setSubOpen((m) => ({ ...m, [n.key]: true }));
    setViewState({ type: n.key, tab: n.sub ? n.sub[0][0] : undefined });
  };
  const navItem = (n, { disabled = false } = {}) => (
    <React.Fragment key={n.key}>
      <div className={`sb-item ${view.type === n.key ? 'active' : ''} ${disabled ? 'disabled' : ''}`} data-tour={`nav-${n.key}`} title={n.label}
        onClick={() => !disabled && clickNav(n)}>
        <span className="ic">{n.icon}</span>{!collapsed && <span className="lbl">{n.label}{n.wip && <span className="wip">建设中</span>}{n.plugin && <span className="wip plugin">插件</span>}</span>}
        {n.badge ? <span className={`sb-badge${n.unread ? ' unread' : ''}`} title={n.badgeTitle || (n.unread ? '未读' : undefined)}>{n.badge}</span> : null}
        {n.sub && !collapsed && <span className="sb-caret">{view.type === n.key && subOpen[n.key] !== false ? '▾' : '▸'}</span>}
      </div>
      {n.sub && view.type === n.key && subOpen[n.key] !== false && !collapsed && (
        <div className="sb-sub">
          {n.sub.map(([k, v]) => <div key={k} className={`sb-subitem ${(view.tab || n.sub[0][0]) === k ? 'active' : ''}`} onClick={() => setViewState({ type: n.key, tab: k })}>{v}</div>)}
        </div>
      )}
    </React.Fragment>
  );

  return (
    <AppCtx.Provider value={ctx}>
      <div className={`app ${collapsed ? 'collapsed' : ''}`}>
        <aside className={`sidebar ${sbScrolled ? 'scrolled' : ''}`} onScroll={(e) => { const v = e.currentTarget.scrollTop > 2; if (v !== sbScrolled) setSbScrolled(v); }}>
          {/* 顶部冻结：logo、添加目录与解析任务模块在侧栏上下滚动时保持不动 */}
          <div className="sb-top">
          <div className="sb-head">
            {!collapsed && <div className="logo" title={version ? `PPT智能体 v${version}` : ''}>PPT<span>智能体</span>{version && <sup className="sb-ver">v{version}</sup>}</div>}
            {!collapsed && <button className={`sb-helpbtn ${view.type === 'help' ? 'active' : ''}`} data-tour="help" title={view.type === 'help' ? '收起帮助指南，回到原来的界面' : '帮助指南：功能详解、快捷键、新手指引'} onClick={toggleHelp}>{view.type === 'help' ? '收起' : '❓ 帮助'}</button>}
            <div className="spacer" />
            <button className="icon-btn" title={collapsed ? '展开菜单' : '折叠菜单'} onClick={() => setCollapsed(!collapsed)}>{collapsed ? '»' : '«'}</button>
          </div>
          <button className="sb-find" data-tour="find" title={`全局搜索：菜单、设置、列表与生成内容（${keysLabel(resolveKeymap(config && config.keymap), 'find', 1)}）`} onClick={() => setFinding(true)}><span>🔎</span>{!collapsed && <><span className="sb-find-t">搜索</span><kbd>{keysLabel(resolveKeymap(config && config.keymap), 'find', 1)}</kbd></>}</button>
          <div className="add-wrap" data-tour="add">
            <button className="btn primary add-btn" onClick={addAllLocal} title="添加整机目录：扫描本机全部磁盘的目录结构，在右侧“📂 目录”中选择文件夹开始解析">＋{collapsed ? '' : ' 添加整机目录'}</button>
            {!collapsed && <button className="btn primary add-more" onClick={() => setAddMenu(!addMenu)} title="更多添加方式">▾</button>}
            {addMenu && (
              <div className="add-menu" onMouseLeave={() => setAddMenu(false)}>
                <div onClick={addAllLocal}>🖥 添加整机目录（本机全部磁盘）</div>
                <div onClick={addDir}>📁 添加目录…</div>
              </div>
            )}
          </div>
          {/* 解析任务（蓝）：任务列表，选中任务的下方挂载“任务详情”菜单（任务概览 / 解析过程） */}
          <div className={`sb-mod m-detail ${folded.tasks ? 'is-folded' : ''}`}>
          {secHead('tasks', <>📂 解析任务{tasks.length ? <span className="sb-count">{tasks.length}</span> : null}</>, '📂',
            <button className={`sb-head-btn ${view.type === 'monitor' ? 'on' : ''}`} data-tour="all-tasks" title={view.type === 'monitor' ? '收起全部任务与历史，回到原来的界面' : '在右侧查看全部任务与历史'} onClick={toggleAllTasks}>🗂 全部</button>)}
          {!folded.tasks && <div className={`sb-tasks ${tasks.length > 3 ? 'many' : ''}`} data-tour="tasks" ref={tasksBox} style={tasks.length > 3 && !collapsed ? { maxHeight: tasksH || undefined, height: tasksH || undefined } : undefined}>
            {!tasks.length && !collapsed && <div className="sb-empty">还没有任务，点击上方“添加目录”</div>}
            {tasks.map((t) => {
              const live = liveTasks[t.id];
              const pct = t.total ? Math.round(((live && live.done) || (t.parsed + t.skipped + t.duplicate + t.failed)) / t.total * 100) : 0;
              const on = t.id === curTask;
              return (
                <React.Fragment key={t.id}>
                <div className={`sb-task ${on ? 'active' : ''} ${on && taskMenu ? 'open' : ''}`} onClick={() => selectTask(t)} title={t.dir}>
                  <span className={`dot s-${t.status}`} />
                  {!collapsed && (
                    <div className="sbt-main">
                      <div className="sbt-name">{t.name}{t.watch ? <span className="watch-dot" title={`已开启定时监测更新（每天 ${(config && config.watch && config.watch.time) || ''}）`}> 📡</span> : null}</div>
                      <div className="sbt-meta"><span className={`status s-${t.status}`}>{STATUS_LABEL[t.status]}</span>{isActive(t) ? <>{` ${pct}%`}{t.eta && t.eta.remainingMs !== null ? <> · <EtaLine eta={t.eta} compact /></> : null}</> : t.status === 'pending' ? ` · 第 ${t.queuePos} 位` : t.status === 'draft' ? '' : ` · ${t.parsed} 解析`}</div>
                      {isActive(t) && <div className="sbt-bar"><div style={{ width: `${pct}%` }} /></div>}
                    </div>
                  )}
                  {!collapsed && <div className="sbt-ops">
                    {['draft', 'interrupted', 'paused', 'cancelled'].includes(t.status) && (
                      <button className="icon-btn tiny start" title={t.status === 'draft' ? '开始解析' : '继续（从断点）'} onClick={(e) => { e.stopPropagation(); startParse(t.id, t.status === 'draft' ? 'start' : 'resume'); }}>▶</button>
                    )}
                    {t.status === 'running' && (
                      <button className="icon-btn tiny pause" title="暂停（可从断点继续）" onClick={(e) => { e.stopPropagation(); api.pauseTask(t.id).then(refreshTasks); }}>⏸</button>
                    )}
                  </div>}
                  {!collapsed && <span className="sbt-caret" title={on && taskMenu ? '收起任务详情菜单' : '展开任务详情菜单'}>{on && taskMenu ? '▾' : '▸'}</span>}
                </div>
                {on && taskMenu && <div className="sb-group sb-task-menu" data-tour="task-menu">{taskNav.map((n) => navItem(n))}</div>}
                </React.Fragment>
              );
            })}
          </div>}
          {!folded.tasks && !collapsed && tasks.length > 3 && <div className="sb-tasks-grip" title="上下拖动调整任务列表高度（双击恢复默认）" onMouseDown={dragTasksH} onDoubleClick={() => saveTasksH(null)} />}
          </div>
          </div>
          {/* 其余功能模块：各用一种主题色的卡片区分 */}
          {menu.groups.filter((g) => !g.hidden).map((g) => {
            const items = g.items.filter((k) => !hiddenItems.has(k));
            if (!items.length) return null;
            return (
              <div key={g.key} className={`sb-mod m-${g.color} ${folded[g.key] ? 'is-folded' : ''}`} data-menu-group={g.key}>
                {secHead(g.key, `${g.icon} ${g.title}`, g.icon)}
                {!folded[g.key] && <div className="sb-group">{items.map((k) => navItem({ key: k, ...MENU_ITEMS[k], ...(navDefs[k] || {}) }))}</div>}
              </div>
            );
          })}
          <div className="spacer" />
          <div className="sb-foot">
            {collapsed && <button className={`sb-gear ${view.type === 'help' ? 'active' : ''}`} data-tour="help" title="帮助指南" onClick={toggleHelp}>❓</button>}
            <div className="sb-user" title="用户信息（预留）">
              <span className="sb-avatar">👤</span>
              {!collapsed && <div className="sb-user-main"><div className="sb-user-name">本地用户</div><div className="sb-user-sub">用户信息（预留）</div></div>}
            </div>
            <button className="sb-gear" title="意见反馈" onClick={() => setFeedback(true)}>💬</button>
            <button className={`sb-gear ${view.type === 'settings' ? 'active' : ''}`} title={view.type === 'settings' ? '收起设置，回到原来的界面' : '设置'} data-tour="nav-settings" onClick={toggleSettings}>⚙</button>
          </div>
        </aside>
        <MainArea jobsActive={jobsActive} view={view} curId={cur ? cur.id : null} curName={cur ? cur.name : ''} setViewState={setViewState} searchState={searchState} setSearchState={setSearchState}
          genState={genState} setGenState={setGenState} allLibMode={allLibMode} setAllLibMode={setAllLibMode} fns={stableFns} setWelcome={setWelcome} />
        {modal && (
          <div className="overlay" onClick={() => setModal(null)}>
            <div className="modal viewer-modal" onClick={(e) => e.stopPropagation()}>
              <SlideViewer fileIds={modal.fileIds} initialFileId={modal.fileId} initialSlideId={modal.slideId} terms={modal.terms} matched={modal.matched} results={modal.results} startMax={modal.max} onClose={() => setModal(null)} />
            </div>
          </div>
        )}
        {compare && (
          <div className="overlay" onClick={() => setCompare(null)}>
            <div className="modal compare-modal" onClick={(e) => e.stopPropagation()}>
              <CompareView fileIds={compare.fileIds} starts={compare.starts} onClose={() => setCompare(null)} />
            </div>
          </div>
        )}
        {finding && <GlobalSearch app={{ go: (v) => { setDrill(null); setView(v); }, toast, openFeedback: () => setFeedback(true) }} push={findPush()} onClose={() => setFinding(false)} />}
        {drill && <DrillDialog spec={drill} onClose={() => setDrill(null)} />}
        <BusyHint />
        {feedback && <FeedbackDialog onClose={() => setFeedback(false)} />}
        {welcome && config && <WelcomeDialog onClose={onWelcomeClose} />}
        {tour && <Tour onClose={() => setTour(false)} go={setView} setLibMode={setAllLibMode} onHelp={() => setView({ type: 'help' })} />}
        {askWatch && <WatchAskDialog roots={askWatch.roots} onClose={onAskWatch} />}
        {exporting && <div className="overlay"><div className="spinner-box">正在导出 {exporting.n} 页，请稍候…</div></div>}
        <div className="toasts">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.msg}{t.action && <button className="btn tiny" onClick={t.action.run}>{t.action.label}</button>}</div>)}</div>
      </div>
    </AppCtx.Provider>
  );
}


// v3.23：主区域单独记忆化——侧栏的任务进度（每 120ms）、日志等更新不再让当前页面整体重新渲染
const MainArea = React.memo(function MainArea({ jobsActive, view, curId, curName, setViewState, searchState, setSearchState, genState, setGenState, allLibMode, setAllLibMode, fns, setWelcome }) {
  const cur = curId ? { id: curId, name: curName } : null;
  return (
    <main className="main">
          <div className="page-help-fab"><PageHelp page={view.type} /></div>
          <ErrorBoundary name={view.type} resetKey={view.type} onLogs={() => fns.setView({ type: 'logs' })}>
          {view.type === 'task' && (view.sub ? <TaskView key={`sub-${view.sub}`} taskId={view.sub} back={view.back} onBack={() => setViewState(view.back)} /> : cur ? <TaskView taskId={cur.id} back={view.back} onBack={() => setViewState(view.back)} /> : <NoTask />)}
          {view.type === 'tmonitor' && (cur ? <TaskMonitor scoped tab={view.tab || 'live'} taskId={cur.id} setTab={(tab) => setViewState({ type: 'tmonitor', tab, back: view.back })} back={view.back} onBack={() => setViewState(view.back)} /> : <NoTask />)}
          {view.type === 'search' && <SearchView defaultAll taskId={cur ? cur.id : undefined} taskName={cur ? cur.name : ''} state={searchState} setState={setSearchState} />}
          {view.type === 'groups' && <GroupsView />}
          {view.type === 'alllib' && <LibraryView key="alllib" title="🗂 所有资料库" mode={allLibMode} setMode={setAllLibMode} />}
          {view.type === 'monitor' && <TaskMonitor tab={view.tab || 'queue'} taskId={view.taskId} setTab={(tab, taskId) => setViewState({ type: 'monitor', tab, taskId: taskId || view.taskId })} />}
          {view.type === 'basket' && <BasketView />}
          {view.type === 'mdexport' && <MdExportView />}
          {view.type === 'panorama' && <PanoramaView />}
          {view.type === 'pptproc' && <PptProcView />}
          {view.type === 'analytics' && <AnalyticsView />}
          {view.type === 'recycle' && <RecycleView />}
          {view.type === 'notices' && <NoticesView />}
          {view.type === 'notesreview' && <NotesReviewView />}
          {view.type === 'generate' && <GenerateView state={genState} setState={setGenState} />}
          {view.type === 'merge' && <MergeView />}
          {view.type === 'llmwiki' && <LlmWikiView />}
          {view.type === 'wikichat' && <WikiChatView />}
          {view.type === 'tags' && <TagsView key={view.tab || 'tags'} />}
          {view.type === 'plugins' && <PluginView />}
          {view.type === 'settings' && <SettingsView focus={view.focus} />}
          {view.type === 'help' && <HelpView focus={view.focus} onTour={fns.startTour} onWelcome={() => setWelcome(true)} />}
          {view.type === 'logs' && <div className="view"><div className="view-head"><div className="vh-title">{view.tab === 'jobs' ? '⏱ 异步任务' : '📜 运行日志'}</div><div className="seg log-tabs"><button className={view.tab !== 'jobs' ? 'on' : ''} onClick={() => setViewState({ type: 'logs', tab: 'log' })}>📜 运行日志</button><button className={view.tab === 'jobs' ? 'on' : ''} onClick={() => setViewState({ type: 'logs', tab: 'jobs' })}>⏱ 异步任务{jobsActive ? `（${jobsActive}）` : ''}</button></div><div className="spacer" /><RefreshBar /></div><div className={`tab-body${view.tab === 'jobs' ? ' pad flex-col' : ''}`}>{view.tab === 'jobs' ? <JobsView /> : <LogView />}</div></div>}
          {view.type === 'file' && <FileView key={`${view.id}-${view.at || ''}`} id={view.id} slideId={view.slideId} onBack={() => { fns.setView(view.back || { type: 'search' }); if (view.backDrill) fns.setDrill(view.backDrill); }} />}
          </ErrorBoundary>
    </main>
  );
});

function NoTask() {
  return <div className="view"><div className="empty-tip">还没有解析任务。点击左上角“＋ 添加目录”添加要解析的文件夹，然后在左侧选择该任务。</div></div>;
}

function FileView({ id, slideId, onBack }) {
  const [file, setFile] = useState(null);
  useEffect(() => { api.fileDetail(id).then((d) => setFile(d && d.file)); }, [id]);
  return (
    <div className="view">
      <div className="view-head"><button className="btn" onClick={onBack}>← 返回</button><div className="vh-title">{file ? file.name : ''}</div><div className="muted small">{file && file.path}</div></div>
      <div className="tab-body">{file && <SlideWorkspace files={[file]} initialFileId={file.id} initialSlideId={slideId} />}</div>
    </div>
  );
}
