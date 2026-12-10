import React, { createContext, useContext, useState } from 'react';
import { useApp } from '../store';
import { POST, Topic } from '../api';
import { ls, ago } from '../lib/format';
import { Popover, usePopover } from './ui';
import { useFolderCounts, useNewFolder } from '../pages/UpdatesPages';

type Fold = Record<string, boolean>;
const SbCtx = createContext<any>(null);


export function Sidebar({ onFeedback }: { onFeedback: () => void }) {
  const { state, topics, view, go, toggle, toast } = useApp();
  const [collapsed, setCollapsed] = useState(() => ls.get('sb.collapsed', false));
  const [fold, setFold] = useState<Fold>(() => ls.get('sb.fold', {}));
  const [width, setWidth] = useState(() => ls.get('sb.width', 268));
  const [listH, setListH] = useState(() => ls.get('sb.listH', 0));
  const [openTopic, setOpenTopic] = useState<number | null>(() => ls.get('sb.openTopic', null));
  const addMenu = usePopover();

  const setF = (k: string) => { const n = { ...fold, [k]: !fold[k] }; setFold(n); ls.set('sb.fold', n); };
  const setCol = (v: boolean) => { setCollapsed(v); ls.set('sb.collapsed', v); };
  const isOn = (name: string, topicId?: number) => view.name === name && (topicId === undefined ? view.topicId === undefined : view.topicId === topicId);

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault(); const x0 = e.clientX; const w0 = width;
    const move = (ev: MouseEvent) => setWidth(Math.max(210, Math.min(420, w0 + ev.clientX - x0)));
    const up = (ev: MouseEvent) => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); ls.set('sb.width', Math.max(210, Math.min(420, w0 + ev.clientX - x0))); };
    document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
  };
  const startGrip = (e: React.MouseEvent) => {
    e.preventDefault(); const y0 = e.clientY; const el = (e.currentTarget as HTMLElement).previousElementSibling as HTMLElement; const h0 = el.offsetHeight;
    const move = (ev: MouseEvent) => setListH(Math.max(70, h0 + ev.clientY - y0));
    const up = (ev: MouseEvent) => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); ls.set('sb.listH', Math.max(70, h0 + ev.clientY - y0)); };
    document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
  };

  const clickTopic = (t: Topic) => {
    if (openTopic === t.id && view.topicId === t.id) { setOpenTopic(null); ls.set('sb.openTopic', null); return; }
    setOpenTopic(t.id); ls.set('sb.openTopic', t.id); go({ name: 'topic', topicId: t.id });
  };
  const checkAll = async () => {
    try { const r = await POST('/api/runs', { type: 'check' }); go({ name: 'run', params: { id: r.id } }); } catch (e: any) { toast('warn', e.message); }
  };

  const dotOf = (t: Topic) => t.run_status === 'running' ? 'run' : !t.source_count ? 'wait' : t.ready_count < t.source_count ? 'wait' : 'ok';
  const autoH = topics.length > 3 ? (listH || 3 * 66) : undefined;

  return (
    <SbCtx.Provider value={{ collapsed, isOn, go, fold, setF }}>
    <aside className={`sidebar ${collapsed ? 'collapsed' : ''}`} style={{ '--sbw': `${width}px` } as any}>
      <div className="sb-head">
        <div className="sb-logo">📡</div>
        {!collapsed && <div className="sb-title"><b>业界动态监测</b><span>v{state?.version || __APP_VERSION__}</span></div>}
        {!collapsed && <button className={`icon-btn ${view.name === 'help' ? 'on' : ''}`} title="帮助" style={{ width: 'auto', padding: '0 8px', fontSize: 12 }} onClick={() => toggle('help')} data-tour="help">{view.name === 'help' ? '收起' : '❓ 帮助'}</button>}
        <button className="icon-btn" title={collapsed ? '展开侧栏' : '收起侧栏'} onClick={() => setCol(!collapsed)}>{collapsed ? '»' : '«'}</button>
      </div>
      <div style={{ padding: '0 10px 4px' }} data-tour="new-topic">
        {collapsed ? <button className="icon-btn on" title="新建监测主题" onClick={() => go({ name: 'new-topic' })}>＋</button> : (
          <div className="btn-split">
            <button className="btn primary" onClick={() => go({ name: 'new-topic' })}>＋ 新建监测主题</button>
            <button className="btn primary" onClick={addMenu.open}>▾</button>
            <Popover anchor={addMenu.anchor} onClose={addMenu.close} width={220}>
              <div className="menu-item" onClick={() => { addMenu.close(); go({ name: 'new-topic' }); }}>🔑 从关键词新建（AI 解析）</div>
              <div className="menu-item" onClick={() => { addMenu.close(); go({ name: 'new-topic', params: { manual: true } }); }}>✍ 手工新建（不使用 AI）</div>
              <div className="menu-item" onClick={() => { addMenu.close(); go({ name: 'import-tasks' }); }}>📥 导入历史任务（任务文件夹）…</div>
              <div className="menu-item muted">📥 批量导入关键词 <span className="wip">建设中</span></div>
            </Popover>
          </div>
        )}
      </div>
      <div className="sb-scroll">
        <Section k="topics" icon="🎯" title="监测主题" mc="var(--m-topic)" chip={<span className="cnt muted" style={{ fontWeight: 400 }}>{topics.length}</span>} tour="topics">
          <div className="topic-list" style={{ maxHeight: collapsed ? undefined : autoH }}>
            {topics.map((t) => collapsed ? (
              <div key={t.id} className={`sb-item ${view.topicId === t.id ? 'active' : ''}`} title={t.name} onClick={() => clickTopic(t)}><span className="ic"><span className={`dot ${dotOf(t)}`} /></span></div>
            ) : (
              <div key={t.id}>
                <div className={`topic-card ${view.topicId === t.id ? 'active' : ''}`} onClick={() => clickTopic(t)}>
                  <div className="row1"><span className={`dot ${dotOf(t)}`} /><span className="name" title={t.name}>{t.name}</span>{t.unread_count > 0 && <span className="badge" title="未读新动态">{t.unread_count}</span>}</div>
                  <div className="meta">{t.term_count} 词 · {t.ready_count}/{t.source_count} 源 · 检查 {ago(t.last_checked)}</div>
                  <div className="mini-bar"><i style={{ width: `${t.source_count ? (t.ready_count / t.source_count) * 100 : 0}%` }} /></div>
                </div>
                {openTopic === t.id && (
                  <div className="scoped" data-tour="scoped">
                    <Item icon="🧭" label="任务向导" name="wizard" topicId={t.id} mc="var(--m-topic)" />
                    <Item icon="📋" label="概览" name="topic" topicId={t.id} mc="var(--m-topic)" />
                    <Item icon="🏛" label="全景图" name="panorama" topicId={t.id} mc="var(--m-topic)" title="业务与技术全景图" />
                    <Item icon="🔤" label="跟踪词" name="terms" topicId={t.id} cnt={t.term_count} mc="var(--m-topic)" />
                    <Item icon="🌐" label="监测范围" name="sources" topicId={t.id} cnt={t.source_count} mc="var(--m-topic)" />
                    <Item icon="🗺" label="网站结构" name="sitemap" topicId={t.id} badge={t.site_badge} mc="var(--m-topic)" />
                    <Item icon="📚" label="基线资料库" name="library" topicId={t.id} cnt={t.baseline_count} mc="var(--m-topic)" />
                    <UpdatesGroup topicId={t.id} t={t} mc="var(--m-topic)" />
                    <Item icon="⏱" label="运行记录" name="runs" topicId={t.id} mc="var(--m-topic)" />
                    <Item icon="🗂" label="任务空间" name="workspace" topicId={t.id} mc="var(--m-topic)" />
                  </div>
                )}
              </div>
            ))}
            {!topics.length && !collapsed && <div className="muted small" style={{ padding: '6px 10px' }}>还没有监测主题</div>}
          </div>
          {!collapsed && topics.length > 3 && <div className="grip" onMouseDown={startGrip} onDoubleClick={() => { setListH(0); ls.set('sb.listH', 0); }} title="拖动调整高度，双击恢复" />}
        </Section>
        <Section k="overview" icon="📊" title="总览" mc="var(--m-overview)" tour="overview">
          <Item icon="📊" label="仪表盘" name="dashboard" mc="var(--m-overview)" />
          <UpdatesGroup mc="var(--m-overview)" t={{ unread_count: topics.reduce((a, x) => a + x.unread_count, 0), update_count: topics.reduce((a, x) => a + x.update_count, 0), ai_relevant_unread: topics.reduce((a, x) => a + (x.ai_relevant_unread || 0), 0), ai_relevant_count: topics.reduce((a, x) => a + (x.ai_relevant_count || 0), 0), ai_pending: topics.reduce((a, x) => a + (x.ai_pending || 0), 0) }} />
          <Item icon="📚" label="要闻汇编" name="compile" mc="var(--m-overview)" title="多选主题与每日要闻，生成每周要闻等" />
          <Item icon="🗃" label="全部资料库" name="library" mc="var(--m-overview)" />
          <Item icon="⏱" label="全部运行记录" name="runs" mc="var(--m-overview)" />
        </Section>
        <Section k="tools" icon="🛠" title="工具" mc="var(--m-tool)">
          <Item icon="▶" label="立即检查全部" onClick={checkAll} mc="var(--m-tool)" tour="check-all" />
          <Item icon="🔌" label="模型连接" name="model" mc="var(--m-tool)" tour="model" />
          <Item icon="🕘" label={`定时任务 ${state?.settings.schedule.enabled ? state.settings.schedule.time : '（关）'}`} onClick={() => toggle('settings', { section: 'schedule' })} mc="var(--m-tool)" />
          <Item icon="🧠" label="趋势分析" mc="var(--m-tool)" wip onClick={() => toast('info', '趋势分析（跨来源话题聚类、热度曲线）正在建设中')} />
        </Section>
        <Section k="maint" icon="🧰" title="维护" mc="var(--m-maint)" tour="maint">
          <Item icon="🔔" label="通知管理" name="notifications" badge={state?.unread} mc="var(--m-maint)" />
          <Item icon="📜" label="运行日志" name="logs" mc="var(--m-maint)" />
          <Item icon="🗑" label="回收站" name="recycle" mc="var(--m-maint)" />
          <Item icon="⚙" label="导入历史设置" name="import-settings" mc="var(--m-maint)" />
          <Item icon="📥" label="导入历史任务" name="import-tasks" mc="var(--m-maint)" />
        </Section>
      </div>
      <div className="sb-bottom">
        {!collapsed && <div className="sb-user"><span className="avatar">👤</span><span>本地用户</span></div>}
        <button className="icon-btn" title="反馈" onClick={onFeedback}>💬</button>
        <button className={`icon-btn ${view.name === 'settings' ? 'on' : ''}`} title={view.name === 'settings' ? '收起设置' : '设置'} onClick={() => toggle('settings')} data-tour="settings">⚙</button>
      </div>
      {!collapsed && <div className="sb-resize" onMouseDown={startResize} />}
    </aside>
    </SbCtx.Provider>
  );
}

function Item({ icon, label, name, topicId, cnt, badge, mc, onClick, wip, tour, params, on, sub, title }: { icon: string; label: string; name?: string; topicId?: number; cnt?: React.ReactNode; badge?: number; mc?: string; onClick?: () => void; wip?: boolean; tour?: string; params?: Record<string, any>; on?: boolean; sub?: boolean; title?: string }) {
  const { collapsed, isOn, go } = useContext(SbCtx);
  const active = on ?? (name ? isOn(name, topicId) : false);
  return (
    <div className={`sb-item ${active ? 'active' : ''} ${sub ? 'sub' : ''}`} style={{ '--mc': mc } as any} title={title || label} data-tour={tour}
      onClick={onClick || (() => name && go({ name, topicId, params }))}>
      <span className="ic">{icon}</span>
      {!collapsed && <><span className="lbl">{label}{wip && <span className="wip">建设中</span>}</span>{badge ? <span className="badge">{badge}</span> : cnt !== undefined ? <span className="cnt">{cnt}</span> : null}</>}
    </div>
  );
}
function Section({ k, icon, title, mc, chip, children, tour }: { k: string; icon: string; title: string; mc: string; chip?: React.ReactNode; children: React.ReactNode; tour?: string }) {
  const { collapsed, fold, setF } = useContext(SbCtx);
  return (
    <div className="sb-section" style={{ '--mc': mc } as any} data-tour={tour}>
      {!collapsed && <div className="sb-sec-head" onClick={() => setF(k)}><span className="chip">{icon}</span>{title}{chip}<span className="caret">{fold[k] ? '▸' : '▾'}</span></div>}
      {(!fold[k] || collapsed) && children}
    </div>
  );
}


type Counts = { unread_count: number; update_count: number; ai_relevant_unread: number; ai_relevant_count: number; ai_pending: number };
/** 新动态 as a foldable group: 原始新动态信息汇总 / AI 识别新动态 / folders (收藏夹) / ＋ 新建文件夹 */
function UpdatesGroup({ topicId, t, mc }: { topicId?: number; t: Counts; mc: string }) {
  const { collapsed, fold, setF, go } = useContext(SbCtx);
  const { view, folders } = useApp();
  const counts = useFolderCounts(topicId, folders, t.update_count, view.name);
  const newFolder = useNewFolder();
  const k = `upd-${topicId ?? 'all'}`; const open = !fold[k];
  const here = (n: string) => view.name === n && view.topicId === topicId;
  const inGroup = ['updates', 'ai-updates', 'digest', 'folder'].some(here);
  return (
    <>
      <div className={`sb-item ${inGroup && !open ? 'active' : ''}`} style={{ '--mc': mc } as any} title={topicId ? '新动态' : '全部新动态'}
        onClick={() => { if (!open) { setF(k); if (!inGroup) go({ name: 'updates', topicId }); } else if (!inGroup) go({ name: 'updates', topicId }); else setF(k); }}>
        <span className="ic">🆕</span>
        {!collapsed && <><span className="lbl">{topicId ? '新动态' : '全部新动态'}</span>{t.unread_count ? <span className="badge">{t.unread_count}</span> : <span className="cnt">{t.update_count}</span>}<span className="caret">{open ? '▾' : '▸'}</span></>}
      </div>
      {open && <>
        <Item sub icon="📰" label="原始新动态信息汇总" name="updates" topicId={topicId} badge={t.unread_count} cnt={t.update_count} mc={mc} />
        <Item sub icon="🗞" label="每日要闻" name="digest" topicId={topicId} mc={mc} title="按天总结的要闻卡片，可导出 HTML / Word / PPT / Markdown / Excel" />
        <Item sub icon="🤖" label="AI 识别新动态" name="ai-updates" topicId={topicId} badge={t.ai_relevant_unread} cnt={t.ai_relevant_count} mc={mc} title={`AI 识别为强相关 ${t.ai_relevant_count} 条${t.ai_pending ? `，未识别 ${t.ai_pending} 条` : ''}`} />
        {folders.map((f) => <Item key={f.id} sub icon={f.icon} label={f.name} name="folder" topicId={topicId} params={{ folderId: f.id }} on={here('folder') && Number(view.params?.folderId) === f.id} cnt={counts[f.id] ?? ''} mc={mc} />)}
        {!collapsed && <div className="sb-item sub add" onClick={() => newFolder(topicId)} title="新建文件夹"><span className="ic">＋</span><span className="lbl muted">新建文件夹</span></div>}
      </>}
    </>
  );
}
