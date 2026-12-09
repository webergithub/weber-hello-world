import React, { useEffect, useState } from 'react';
import { GET } from './api';
import { useApp } from './store';
import { Sidebar } from './components/Sidebar';
import { Toasts } from './components/ui';
import { Feedback, Tour, Welcome } from './components/Onboarding';
import { NewTopic } from './pages/NewTopic';
import { SourcesPage, TermsPage, TopicOverview } from './pages/TopicPages';
import { ItemDetail, LibraryPage, DEFAULT_KEYS } from './pages/ItemPages';
import { RawUpdatesPage, AiUpdatesPage, FolderPage } from './pages/UpdatesPages';
import { RunDetail, RunsPage } from './pages/RunPages';
import { Dashboard, LogsPage, NotificationsPage, RecyclePage } from './pages/MaintPages';
import { SettingsPage } from './pages/Settings';
import { HelpPage } from './pages/Help';
import { ModelPage } from './pages/ModelPage';
import { SiteMapPage } from './pages/SiteMapPage';
import { DigestPage } from './pages/DigestPage';
import { ImportPage } from './pages/ImportPage';
import { WorkspacePage } from './pages/WorkspacePage';
import { ls } from './lib/format';

export function App() {
  const { view, state, slow, dialog, back, canGoBack, openTarget, topics, toast } = useApp();
  const [feedback, setFeedback] = useState(false);
  const [welcome, setWelcome] = useState(false);
  const [tour, setTour] = useState(false);

  useEffect(() => { if (state && (state.settings.welcome.showOnStart && !ls.get('welcomeSeen', false))) setWelcome(true); }, [state?.version]); // eslint-disable-line
  // settings carried over from an older version's file (once per source file)
  useEffect(() => {
    const f = state?.settingsMigratedFrom; if (!f || ls.get('migratedNotice', '') === f) return;
    ls.set('migratedNotice', f);
    toast('success', `已沿用旧版本的设置（${f}），设置文件现保存在系统用户文件夹，所有版本共用`, { category: '设置', target: { view: 'settings', params: { section: 'data' } } as any });
  }, [state?.settingsMigratedFrom]); // eslint-disable-line
  // first start of a new version with no tasks: earlier versions found on this computer are offered for import (once)
  useEffect(() => {
    if (!state || topics.length || ls.get('importOffered', false)) return;
    GET<{ path: string; tasks: number }[]>('/api/import/candidates?kind=tasks').then((c) => {
      if (!c.length) return; ls.set('importOffered', true);
      const n = c.reduce((a, x) => a + x.tasks, 0);
      toast('info', `在本机发现旧版本的任务（${n} 个），点击导入`, { category: '导入', target: { view: 'import-tasks' } });
    }).catch(() => {});
  }, [state?.version, topics.length]); // eslint-disable-line
  useEffect(() => {
    const h = (e: Event) => openTarget((e as CustomEvent).detail); // desktop notification / tray clicks
    window.addEventListener('nm-open-target', h); return () => window.removeEventListener('nm-open-target', h);
  }, [openTarget]);
  useEffect(() => {
    const t = () => setTour(true); const w = () => setWelcome(true);
    window.addEventListener('nm-tour', t); window.addEventListener('nm-welcome', w);
    return () => { window.removeEventListener('nm-tour', t); window.removeEventListener('nm-welcome', w); };
  }, []);
  useEffect(() => {
    const backKey = state?.settings.shortcuts?.back || DEFAULT_KEYS.back;
    const h = (e: KeyboardEvent) => { if ((e.target as HTMLElement).closest('input,textarea,select,[contenteditable]')) return; if (e.key === backKey && canGoBack) { e.preventDefault(); back(); } };
    document.addEventListener('keydown', h); return () => document.removeEventListener('keydown', h);
  }, [state?.settings.shortcuts, canGoBack, back]);

  const p = view.params || {}; const tid = view.topicId;
  const key = `${view.name}-${tid}-${JSON.stringify(p)}`;
  let page: React.ReactNode;
  switch (view.name) {
    case 'new-topic': page = <NewTopic key={key} manual={p.manual} />; break;
    case 'wizard': page = <NewTopic key={key} topicId={tid} startStep={p.step} />; break;
    case 'workspace': page = <WorkspacePage key={key} topicId={tid!} />; break;
    case 'sitemap': page = <SiteMapPage key={key} topicId={tid!} params={view.params} />; break;
    case 'topic': page = <TopicOverview key={key} topicId={tid!} />; break;
    case 'terms': page = <TermsPage key={key} topicId={tid!} />; break;
    case 'sources': page = <SourcesPage key={key} topicId={tid!} />; break;
    case 'library': page = <LibraryPage key={`library-${tid}`} topicId={tid} params={p} />; break;
    case 'updates': page = <RawUpdatesPage key={key} topicId={tid} params={p} />; break;
    case 'ai-updates': page = <AiUpdatesPage key={key} topicId={tid} params={p} />; break;
    case 'digest': page = <DigestPage key={key} topicId={tid} params={p} />; break;
    case 'folder': page = <FolderPage key={key} topicId={tid} params={p} />; break;
    case 'item': page = <ItemDetail key={`item-${tid}`} params={p} />; break;
    case 'runs': page = <RunsPage key={key} topicId={tid} />; break;
    case 'run': page = <RunDetail key={key} params={p} />; break;
    case 'notifications': page = <NotificationsPage />; break;
    case 'logs': page = <LogsPage topicId={tid} />; break;
    case 'recycle': page = <RecyclePage />; break;
    case 'import': case 'import-tasks': page = <ImportPage key={key} kind="tasks" />; break;
    case 'import-settings': page = <ImportPage key={key} kind="settings" />; break;
    case 'settings': page = <SettingsPage params={p} />; break;
    case 'help': page = <HelpPage params={p} />; break;
    case 'model': page = <ModelPage />; break;
    default: page = <Dashboard />;
  }
  return (
    <div className="app">
      <Sidebar onFeedback={() => setFeedback(true)} />
      <main className="main">{page}</main>
      <Toasts />
      {slow && <div className="loading-hint">正在加载…</div>}
      {feedback && <Feedback onClose={() => setFeedback(false)} />}
      {welcome && <Welcome onClose={() => setWelcome(false)} onTour={() => setTour(true)} />}
      {tour && <Tour onClose={() => setTour(false)} />}
      {dialog}
    </div>
  );
}
