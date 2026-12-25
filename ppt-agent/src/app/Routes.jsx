import React from 'react';
import ErrorBoundary from './ErrorBoundary';
import { HelpView } from './Guide';
import PageHelp from './PageHelp';
import TaskMonitor from '../pages/collect/TaskMonitor';
import TaskView from '../pages/collect/TaskView';
import AnalyticsView from '../pages/organize/AnalyticsView';
import GroupsView from '../pages/organize/GroupsView';
import LibraryView from '../pages/organize/LibraryView';
import TagsView from '../pages/organize/TagsView';
import FileView from '../pages/viewer/FileView';
import LlmWikiView from '../pages/refine/LlmWikiView';
import PanoramaView from '../pages/refine/PanoramaView';
import PluginView from '../pages/refine/PluginView';
import SearchView from '../pages/find/SearchView';
import GenerateView from '../pages/make/GenerateView';
import MergeView from '../pages/make/MergeView';
import WikiChatView from '../pages/make/WikiChatView';
import BasketView from '../pages/deliver/BasketView';
import MdExportView from '../pages/deliver/MdExportView';
import NotesReviewView from '../pages/deliver/NotesReviewView';
import PptProcView from '../pages/deliver/PptProcView';
import LogsPage from '../pages/system/LogsPage';
import NoticesView from '../pages/system/NoticesView';
import RecycleView from '../pages/system/Recycle';
import SettingsView from '../pages/system/SettingsView';

const NoTask = () => <div className="view"><div className="empty-tip">还没有解析任务。点击左上角“＋ 添加目录”添加要解析的文件夹，然后在左侧选择该任务。</div></div>;

// 视图类型 → 页面。参数：view 当前视图、cur 选中的任务 { id, name }、open(视图) 直接切换、fns App 的函数、keep 离开页面后仍保留的状态、jobs 进行中的异步任务数
const PAGES = {
  // ① 解析任务
  task: ({ view, cur, open }) => (view.sub || cur ? <TaskView key={view.sub ? `sub-${view.sub}` : undefined} taskId={view.sub || cur.id} back={view.back} onBack={() => open(view.back)} /> : <NoTask />),
  tmonitor: ({ view, cur, open }) => (cur ? <TaskMonitor scoped tab={view.tab || 'live'} taskId={cur.id} setTab={(tab) => open({ type: 'tmonitor', tab, back: view.back })} back={view.back} onBack={() => open(view.back)} /> : <NoTask />),
  monitor: ({ view, open }) => <TaskMonitor tab={view.tab || 'queue'} taskId={view.taskId} setTab={(tab, taskId) => open({ type: 'monitor', tab, taskId: taskId || view.taskId })} />,
  // ② 整理资料
  alllib: ({ keep }) => <LibraryView mode={keep.libMode} setMode={keep.setLibMode} />,
  analytics: () => <AnalyticsView />,
  groups: () => <GroupsView />,
  tags: ({ view }) => <TagsView key={view.tab || 'tags'} />,
  file: ({ view, fns }) => <FileView key={`${view.id}-${view.at || ''}`} id={view.id} slideId={view.slideId} onBack={() => { fns.setView(view.back || { type: 'search' }); if (view.backDrill) fns.setDrill(view.backDrill); }} />,
  // ③ 提炼知识
  plugins: () => <PluginView />,
  llmwiki: () => <LlmWikiView />,
  panorama: () => <PanoramaView />,
  // ④ 查找问答
  search: ({ cur, keep }) => <SearchView defaultAll taskId={cur ? cur.id : undefined} taskName={cur ? cur.name : ''} state={keep.search} setState={keep.setSearch} />,
  ask: () => <WikiChatView mode="ask" />,
  // ⑤ 生成 PPT
  work: () => <WikiChatView mode="work" />,
  generate: ({ keep }) => <GenerateView state={keep.gen} setState={keep.setGen} />,
  merge: () => <MergeView />,
  // ⑥ 处理交付
  pptproc: () => <PptProcView />,
  notesreview: () => <NotesReviewView />,
  basket: () => <BasketView />,
  mdexport: () => <MdExportView />,
  // 维护
  recycle: () => <RecycleView />,
  logs: ({ view, open, jobs }) => <LogsPage tab={view.tab} setTab={(tab) => open({ type: 'logs', tab })} active={jobs} />,
  notices: () => <NoticesView />,
  settings: ({ view }) => <SettingsView focus={view.focus} />,
  help: ({ view, fns }) => <HelpView focus={view.focus} onTour={fns.startTour} onWelcome={fns.showWelcome} />,
};

/** 主区域：当前页面。单独记忆化——侧栏的任务进度（每 120ms）、日志等更新不会让页面重新渲染（v3.23） */
export default React.memo(function Routes({ view, curId, curName, open, keep, jobs, fns }) {
  const page = PAGES[view.type];
  return (
    <main className="main">
      <div className="page-help-fab"><PageHelp page={view.type} /></div>
      <ErrorBoundary name={view.type} resetKey={view.type} onLogs={() => fns.setView({ type: 'logs' })}>
        <React.Fragment key={view.type}>{page && page({ view, cur: curId ? { id: curId, name: curName } : null, open, keep, jobs, fns })}</React.Fragment>
      </ErrorBoundary>
    </main>
  );
});
