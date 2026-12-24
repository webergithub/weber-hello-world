import LoadLine from '../../ui/LoadLine';
import { useLoadProgress } from '../../lib/lastNums';
import React, { useEffect, useMemo, useState } from 'react';
import EtaLine from '../../ui/Eta';
import Notice from '../../ui/Notice';
import { api, setBusyTab } from '../../lib/api';
import { fmtSize, fmtTime, THEME_LABEL, ACTION_LABEL, STATUS_LABEL, isActive, KIND_LABEL, unitOf, doneOf } from '../../lib/format';
import { useApp } from '../../app/ctx';
import { useLive } from '../../lib/liveStore';
import SlideWorkspace from '../viewer/SlideWorkspace';
import LogView from '../system/LogView';
import { ReparseDialog } from './TaskMonitor';
import DataTable from '../../ui/DataTable';
import { RecycleButton } from '../system/Recycle';
import { CompareButton } from '../viewer/CompareView';
import { StatCards } from '../../ui/DrillDialog';
import TagList from '../../ui/TagList';
import DirTree from './DirTree';
import SubtaskPanel from './SubtaskPanel';
import RefreshBar from '../../ui/RefreshBar';
import { usePageData } from '../../lib/usePageData';

// 每个任务上次所在的页签：从文件详情等页面返回时恢复
const TAB_MEMO = new Map();

// “← 返回”提示回到哪里（back 为打开任务前的视图）
const BACK_LABEL = { monitor: '全部任务与历史', alllib: '所有资料库', analytics: '总览分析', search: '智能搜索', notices: '通知管理', file: '文件详情', task: '任务概览', tmonitor: '解析过程' };

export default function TaskView({ taskId, back, onBack }) {
  const app = { ...useApp(), ...useLive() }; // v3.23：实时任务 / 进度来自 liveStore
  const [tab, setTabState] = useState(() => TAB_MEMO.get(taskId) || 'tree');
  setBusyTab(tab); // 加载提示只在这个页签显示
  const setTab = (t) => { TAB_MEMO.set(taskId, t); setTabState(t); };
  const [focusFile, setFocusFile] = useState(null);
  const [dupes, setDupes] = useState(null);
  // v3.25：文件清单分块到达时逐步显示（第一块很快），加载中显示进度
  const prog = useLoadProgress();
  // v3.34：先显示上次保存的清单（按任务分别保存，切换任务时不会串）
  const pd = usePageData(`task.${taskId}`, ({ part }) => { prog.start(); return api.taskDetail(taskId, { onPage: (d, i) => { prog.update(i); if (d && !i.done) part(d); } }).finally(() => prog.stop()); }, { deps: [app.taskTick], ver: 'lib' });
  const data = pd.data;
  const load = () => pd.reload();
  useEffect(() => { setTabState(TAB_MEMO.get(taskId) || 'tree'); setFocusFile(null); }, [taskId]);
  // 切换任务时，新任务的数据到达前不显示上一个任务的内容
  if (!data || !data.task || data.task.id !== taskId) {
    // 新任务的数据到达前：先出框架（任务名称与状态来自侧栏的任务列表）
    const t0 = app.allTasks.find((x) => x.id === taskId);
    return (
      <div className="view">
        <div className="view-head"><div><div className="vh-title">📁 {t0 ? t0.name : `任务 #${taskId}`} {t0 && <span className={`status s-${t0.status}`}>{STATUS_LABEL[t0.status] || t0.status}</span>}</div>{t0 && <div className="muted small">{t0.dir}</div>}</div><div className="spacer" /><RefreshBar /></div>
        <div className="tab-body pad"><LoadLine p={prog} what="任务的文件清单" /></div>
      </div>
    );
  }
  const { task, stats } = data;
  const files = dedupe(data.files);
  const live = app.liveTasks[taskId];
  // 状态以全局任务列表（实时事件合并）为准，与侧栏、解析动态保持一致
  const cur = { ...task, ...(app.allTasks.find((x) => x.id === taskId) || {}) };
  // 子任务（v3.5）：总任务显示“子任务”页签；子任务显示所属总任务
  const kids = app.allTasks.filter((x) => x.parent_id === taskId);
  const parent = task.parent_id ? app.allTasks.find((x) => x.id === task.parent_id) : null;
  const curTab = (tab === 'subs' && !kids.length) || (tab === 'tree' && task.parent_id) ? 'slides' : tab;
  return (
    <div className="view">
      <div className="view-head">
        {back && <button className="btn vh-back" title={`返回${BACK_LABEL[back.type] || '上一个界面'}`} onClick={onBack}>← 返回</button>}
        <div>
          <div className="vh-title">{task.parent_id ? '🧩' : '📁'} {task.name} <span className={`status s-${cur.status}`}>{STATUS_LABEL[cur.status] || cur.status}</span>{kids.length ? <span className="tag accent">{kids.length} 个子任务</span> : null}</div>
          {parent && <div className="small">所属总任务：<span className="link" onClick={() => app.go({ type: 'task', id: parent.id })}>#{parent.id} {parent.name}</span> · 子任务 {task.part_no}</div>}
          <div className="muted small">{task.dir} · 创建于 {fmtTime(task.created_at)}{cur.message ? ' · ' + cur.message : ''}</div>
          {isActive(cur) && (
            <div className="progress-wrap">
              <div className="progress"><div style={{ width: `${cur.total ? ((kids.length ? doneOf(cur) : (live && live.done) || 0) / cur.total) * 100 : 5}%` }} /></div>
              <span className="small muted">{kids.length ? doneOf(cur) : (live && live.done) || 0}/{cur.total} {!kids.length && live && live.current ? '· ' + live.current : ''}</span>
            </div>
          )}
          {isActive(cur) && cur.eta && (
            <div className="eta-row"><EtaLine eta={cur.eta} /></div>
          )}
        </div>
        <div className="spacer" />
        {cur.status === 'pausing' ? <button className="btn" disabled>⏸ 暂停中…</button> : cur.status === 'running' || cur.status === 'pending'
          ? <><button className="btn primary" onClick={() => api.pauseTask(taskId).then(app.refreshTasks)} title="暂停后可从断点继续">⏸ 暂停</button><button className="btn" onClick={() => api.cancelTask(taskId)}>取消任务</button></>
          : <>{['paused', 'interrupted'].includes(cur.status) && <button className="btn primary" onClick={() => app.startParse(taskId, 'resume')}>{kids.length ? '▶ 继续未完成的子任务' : '▶ 从断点继续'}</button>}<button className={`btn ${cur.status === 'draft' ? 'primary' : ''}`} onClick={() => app.startParse(taskId)}>{cur.status === 'draft' ? '▶ 开始解析' : task.parent_id ? '↻ 重新处理' : '↻ 重新扫描'}</button></>}
        {!task.parent_id && task.watch && task.run_started && !['running', 'pending', 'pausing'].includes(cur.status) ? <button className="btn" title="只解析新增和修改过的文档，原文件已删除的移入回收站" onClick={() => app.startParse(taskId, 'watch')}>↻ 增量扫描</button> : null}
        {!task.parent_id && <button className={`btn ${task.watch ? 'primary' : ''}`} title={`每天 ${(app.config && app.config.watch && app.config.watch.time) || ''} 定时增量扫描该任务（时间在“设置 → 定时监测更新”中修改）`}
          onClick={async () => { await api.setTaskWatch(taskId, !task.watch); app.setConfig(await api.getConfig()); app.refreshTasks(); load(); app.toast(task.watch ? '已关闭该任务的定时监测' : '已开启定时监测：每天定时增量扫描该任务'); }}>📡 监测更新：{task.watch ? '开' : '关'}</button>}
        <button className="btn ghost" onClick={() => app.go({ type: 'monitor', tab: 'live', taskId })}>⚙️ 解析动态</button>
        <RefreshBar />
      </div>
      {prog.loading && !pd.at && <div className="pad-x"><LoadLine p={prog} what="任务的文件清单" /></div>}
      {task.status === 'draft' && <Notice id={`draft-${task.id}`}>任务尚未开始：在“📂 目录”中勾选文件夹后“▶ 分析所选”，或点击右上角“开始解析”解析全部。</Notice>}
      {(stats.skipped || 0) + (stats.duplicate || 0) > 0 && task.status !== 'running' && (
        <Notice id={`dupes-${task.id}-${(stats.skipped || 0) + (stats.duplicate || 0)}`}>有 <b>{(stats.skipped || 0) + (stats.duplicate || 0)}</b> 个文件与解析历史记录信息完全一致（名称、修改时间、大小、作者），未重复解析。
          <button className="btn small" onClick={() => setDupes(files.filter((f) => f.action === 'skipped' || f.action === 'duplicate'))}>选择是否重新解析…</button></Notice>
      )}
      {dupes && <ReparseDialog files={dupes} onClose={() => setDupes(null)} />}
      <div className="tabs">
        {!task.parent_id && <button className={curTab === 'tree' ? 'on' : ''} onClick={() => setTab('tree')}>📂 目录</button>}
        {kids.length > 0 && <button className={curTab === 'subs' ? 'on' : ''} onClick={() => setTab('subs')}>🧩 子任务（{kids.length}）</button>}
        <button className={curTab === 'slides' ? 'on' : ''} onClick={() => setTab('slides')}>页面视图（原始页 · 备注 · Markdown）</button>
        <button className={curTab === 'files' ? 'on' : ''} onClick={() => setTab('files')}>文件清单与统计（{files.length}）</button>
        <button className={curTab === 'log' ? 'on' : ''} onClick={() => setTab('log')}>运行日志</button>
      </div>
      <div className="tab-body">
        {curTab === 'tree' && <DirTree task={cur} />}
        {curTab === 'subs' && <SubtaskPanel task={task} />}
        {curTab === 'slides' && <SlideWorkspace key={`ws-${taskId}`} files={files.filter((f) => f.id && f.status !== 'recycled')} initialFileId={focusFile} emptyText="该任务尚未解析出 PPT" />}
        {curTab === 'files' && <FilesStats files={files} stats={stats} task={task} title={`#${task.id} ${task.name}`} onOpen={(id) => { setFocusFile(id); setTab('slides'); }} />}
        {curTab === 'log' && <LogView taskId={taskId} />}
      </div>
    </div>
  );
}


function dedupe(rows) {
  // 同一文件在一次任务中只显示最后一次处理结果
  const m = new Map();
  for (const r of rows) m.set(r.link_path, r);
  return [...m.values()];
}

export function FilesStats({ files, stats, onOpen, title = '', task = null }) {
  const app = { ...useApp(), ...useLive() }; // v3.23：实时任务 / 进度来自 liveStore
  const [q, setQ] = useState('');
  const [act, setAct] = useState('');
  const [sel, setSel] = useState(() => new Set());
  const rows = useMemo(() => {
    const f = q.trim().toLowerCase();
    return files.filter((r) => (!act || r.action === act) && (!f || (r.link_path || '').toLowerCase().includes(f) || (r.tags || []).join(' ').toLowerCase().includes(f)));
  }, [files, q, act]);
  const ok = (r) => r.status === 'parsed';
  const byAct = (a) => (r) => r.action === a;
  // 每个统计数字都可点击下钻：[名称, 数值, 筛选条件, 突出显示的列]
  const cards = [
    ['文件总数', stats.files, () => true], ['本次解析', stats.parsed || 0, byAct('parsed')], ['已解析过·跳过', stats.skipped || 0, byAct('skipped')], ['重复文件', stats.duplicate || 0, byAct('duplicate')], ['失败', stats.failed || 0, byAct('failed')],
    ['页面总数', stats.slides, ok, ['slide_count']], ['含备注页', stats.notes, (r) => ok(r) && r.notes_count > 0, ['notes_count']], ['视频', stats.videos, (r) => ok(r) && r.video_count > 0, ['video_count']], ['含字幕页', stats.subtitles, (r) => ok(r) && r.subtitle_count > 0, ['subtitle_count']],
    ['黑底页 / 白底页', `${stats.dark} / ${stats.light}`, (r) => ok(r) && r.kind !== 'word', ['dark_slides', 'light_slides']], ['隐藏页', stats.hidden, (r) => ok(r) && r.hidden_count > 0, ['hidden_count']], ['文件总大小', fmtSize(stats.size), () => true], ...(task && task.bytes_total ? [['已处理 / 本轮总大小', `${fmtSize(task.bytes_done || 0)} / ${fmtSize(task.bytes_total)}`, () => true]] : []),
  ];
  const drill = (k, pick, show) => app.drill({ key: `task-${title}-${k}`, title: `${title ? `${title} · ` : ''}${k}`, rows: files.filter(pick), show, sort: k === '文件总大小' ? { k: 'size', d: -1 } : show ? { k: show[0], d: -1 } : undefined });
  const columns = [
    { key: 'action', label: '状态', sort: (r) => ACTION_LABEL[r.action] || r.action, render: (r) => <span className={`tag act-${r.action}`}>{ACTION_LABEL[r.action] || r.action}</span> },
    { key: 'name', label: '文件名', sort: (r) => r.name || r.link_path, render: (r) => <span className="link" onClick={() => r.id && onOpen(r.id)} title={r.link_path}>{r.name || r.link_path}</span> },
    { key: 'kind', label: '类型', sort: (r) => r.kind || 'ppt', render: (r) => KIND_LABEL[r.kind || 'ppt'] },
    { key: 'dir', label: '目录', className: 'muted small ellipsis', render: (r) => <span title={r.dir}>{r.dir}</span> },
    { key: 'slide_count', label: '页数/节数', sort: (r) => r.slide_count || 0, render: (r) => (r.slide_count ? `${r.slide_count} ${unitOf(r)}` : '') },
    { key: 'size', label: '大小', sort: (r) => r.size || 0, render: (r) => fmtSize(r.size), className: 'nowrap' },
    { key: 'author', label: '作者' },
    { key: 'mtime', label: '修改时间', sort: (r) => r.mtime || 0, render: (r) => fmtTime(r.mtime), className: 'small nowrap' },
    { key: 'theme', label: '底色', render: (r) => (r.theme && r.kind !== 'word' ? <span className={`tag theme-${r.theme}`}>{THEME_LABEL[r.theme]}</span> : '') },
    { key: 'dark_slides', label: '黑底页', sort: (r) => r.dark_slides || 0, hidden: true },
    { key: 'notes_count', label: '含备注页', sort: (r) => r.notes_count || 0, hidden: true },
    { key: 'video_count', label: '视频', sort: (r) => r.video_count || 0, render: (r) => r.video_count || '' },
    { key: 'category', label: '分类' },
    { key: 'tags', label: '标签（20 个）', sort: (r) => (r.tags || []).join(' '), filterList: (r) => r.tags || [], className: 'tags-cell', render: (r) => <TagList tags={r.tags} manual={r.manual_tags} /> },
    { key: 'message', label: '说明', sort: (r) => r.error || r.message, className: 'small muted', render: (r) => r.error || r.message },
    { key: 'at', label: '处理时间', sort: (r) => r.at || 0, render: (r) => fmtTime(r.at), className: 'small nowrap', hidden: true },
    { key: 'ops', label: '操作', nosort: true, className: 'nowrap', render: (r) => (
      <>
        {r.path && <><button className="btn tiny ghost" title="在资源管理器中显示并选中该文件" onClick={() => { api.showItem(r.path); }}>📂</button><button className="btn tiny" onClick={() => api.openPath(r.path)}>打开</button></>}
        {r.md_path && <button className="btn tiny" onClick={() => api.openPath(r.md_path)}>MD</button>}
      </>
    ) },
  ];
  return (
    <div className="files-stats">
      <StatCards cards={cards} onDrill={drill} />
      <div className="chips">
        {Object.entries(stats.byCategory || {}).map(([k, v]) => <span key={k} className="chip drill" onClick={() => drill(`主题分类·${k}`, (r) => ok(r) && (r.category || '其他') === k)}>{k} {v}</span>)}
        {Object.entries(stats.byExt || {}).map(([k, v]) => <span key={k} className="chip ghost drill" onClick={() => drill(`${k} 文件`, (r) => (r.ext || (r.link_path || '').replace(/^.*(\.[^.\\/]+)$/, '$1')) === k)}>{k} × {v}</span>)}
      </div>
      <DataTable id="taskFiles" columns={columns} rows={rows} rowKey={(r, i) => r.link_path || i} rowClass={(r) => `row-${r.action}`} defaultSort={{ k: 'name', d: 1 }} empty="没有匹配的文件"
        selectable selected={sel} onSelect={setSel} selectableRow={(r) => r.id && r.status !== 'recycled'}
        actions={<><button className="btn small" disabled={!rows.some((r) => sel.has(r.link_path) && r.id && ['parsed', 'duplicate'].includes(r.status))} onClick={() => { const pick = rows.filter((r) => sel.has(r.link_path) && r.id && ['parsed', 'duplicate'].includes(r.status)); api.wikiQueueAdd(pick.map((r) => ({ type: 'file', id: r.id, taskId: task.id }))).then((q) => { app.toast(`已加入待炼化队列：${pick.length} 个文件（队列共 ${q.total} 份资料）`, 'info', { cat: 'LLMWiki', label: '去炼丹', link: { type: 'view', view: { type: 'llmwiki', tab: 'ingest' } } }); setSel(new Set()); app.go({ type: 'llmwiki', tab: 'ingest' }); }).catch((e) => app.toast(e.message, 'error')); }}>⚗ 炼丹所选</button><CompareButton ids={rows.filter((r) => sel.has(r.link_path) && r.id && r.status !== 'failed').map((r) => r.id)} /><RecycleButton ids={rows.filter((r) => sel.has(r.link_path) && r.id).map((r) => r.id)} done={() => setSel(new Set())} /></>}
        toolbar={(
          <>
            <input className="input" placeholder="按路径 / 标签过滤" value={q} onChange={(e) => setQ(e.target.value)} />
            <select className="input" value={act} onChange={(e) => setAct(e.target.value)}>
              <option value="">全部状态</option>{Object.entries(ACTION_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </>
        )} />
    </div>
  );
}
