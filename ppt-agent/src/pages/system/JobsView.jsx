import React, { useEffect, useState } from 'react';
import { api, on } from '../../lib/api';
import { fmtTime } from '../../lib/format';
import { useApp } from '../../app/ctx';
import DataTable from '../../ui/DataTable';
import { StatCards } from '../../ui/DrillDialog';
import { fmtSpan, fmtGuess } from '../../ui/Eta';
import { usePageData } from '../../lib/usePageData';

// 运行日志 → ⏱ 异步任务（v3.34）：后台进行的全部工作——暂停、继续、强制关闭、重新启动；已结束的记录可清除（进回收站）
export const JOB_ST = {
  running: ['进行中', 'running'], queued: ['排队中', 'pending'], pausing: ['暂停中…', 'pausing'], paused: ['已暂停', 'paused'], stopping: ['关闭中…', 'pausing'], waiting: ['等待新文档', 'cancelled'],
  done: ['已完成', 'done'], failed: ['失败', 'failed'], stopped: ['已关闭', 'cancelled'], interrupted: ['上次未完成', 'interrupted'],
};
const ACTIVE = ['running', 'queued', 'pausing', 'paused', 'stopping'];
const ORDER = Object.keys(JOB_ST);
const ACT = { pause: '暂停', resume: '继续', stop: '强制关闭', restart: '重新启动' };
const MEM = { f: '' };
const FILTERS = { active: ['进行中与排队', (r) => ACTIVE.includes(r.status)], failed: ['失败', (r) => r.status === 'failed'], open: ['已关闭与上次未完成', (r) => r.status === 'stopped' || r.status === 'interrupted'], done: ['已完成', (r) => r.status === 'done'] };
const NO_ROWS = [];

export default function JobsView() {
  const app = useApp();
  const pd = usePageData('jobs', () => api.jobsList(), { light: true, onError: (e) => app.toast(e.message, 'error', { cat: '异步任务' }) });
  const rows = (pd.data && pd.data.rows) || NO_ROWS;
  const [sel, setSel] = useState(() => new Set());
  const [f, setFS] = useState(MEM.f);
  const setF = (v) => { MEM.f = v; setFS(v); };
  // 进度实时更新：状态有变化时重新读取清单，只有进度变化时直接更新对应的行
  useEffect(() => on('jobs', (d) => {
    if (d.changed) { pd.reload(); return; }
    const m = new Map((d.live || []).map((x) => [x.id, x]));
    if (!m.size) return;
    pd.setData((v) => (v ? { ...v, rows: v.rows.map((r) => m.get(r.id) || r) } : v));
  }), []);
  // 解析任务、PPT_Agent 的进度由各自的队列提供：有进行中的任务时每 2 秒取一次
  const live = rows.some((r) => ['running', 'pausing', 'stopping'].includes(r.status));
  useEffect(() => { if (!live) return undefined; const t = setInterval(() => pd.reload(), 2000); return () => clearInterval(t); }, [live]);

  const run = async (ids, action) => {
    if (action === 'stop' && !confirm(`强制关闭${ids.length === 1 ? `「${(rows.find((r) => r.id === ids[0]) || {}).title}」` : `所选的 ${ids.length} 个任务`}？已完成的部分会保留，之后可以重新启动。`)) return;
    try {
      const r = await api.jobsAct(ids, action);
      if (r.errors.length) app.toast(r.errors.join('；'), 'error', { cat: '异步任务' });
      else if (ids.length > 1) app.toast(`已${ACT[action]} ${r.ok} 个任务`, 'info', { cat: '异步任务' });
    } catch (e) { app.toast(e.message, 'error', { cat: '异步任务' }); }
    pd.reload();
  };
  const remove = async (ids) => {
    if (!confirm(`清除 ${ids.length} 条任务记录？（移到回收站，可还原）`)) return;
    try { await api.jobsRemove(ids); setSel(new Set()); } catch (e) { app.toast(e.message, 'error', { cat: '异步任务' }); }
    pd.reload();
  };
  const cols = [
    { key: 'title', label: '任务', render: (r) => <span title={r.title}>{r.icon} {r.view ? <span className="link" onClick={() => app.go(r.view)}>{r.title}</span> : r.title}</span> },
    { key: 'kindLabel', label: '类型', className: 'nowrap' },
    { key: 'status', label: '状态', className: 'nowrap', sort: (r) => ORDER.indexOf(r.status), filterValue: (r) => (JOB_ST[r.status] || [r.status])[0], render: (r) => { const [l, c] = JOB_ST[r.status] || [r.status, 'pending']; return <span className={`status s-${c}`}>{l}</span>; } },
    { key: 'done', label: '进度', type: 'number', className: 'nowrap', sort: (r) => (r.total ? r.done / r.total : 0), filterValue: (r) => (r.total ? Math.round((r.done / r.total) * 100) : 0), render: (r) => (r.total ? <span className="job-prog"><span className="progress"><div style={{ width: `${Math.min(100, (r.done / r.total) * 100)}%` }} /></span>{r.done}/{r.total}</span> : '') },
    { key: 'label', label: '说明', className: 'small', render: (r) => (r.error ? <span className="danger" title={r.error}>{r.error}</span> : <span title={r.note || r.label}>{r.note || r.label}</span>) },
    { key: 'ms', label: '用时', type: 'number', className: 'small nowrap', render: (r) => (r.ms ? <>{fmtSpan(r.ms)}{r.eta != null && r.status === 'running' ? <span className="muted"> · 剩余{fmtGuess(r.eta)}</span> : null}</> : '') },
    { key: 'created', label: '开始时间', type: 'date', className: 'small nowrap', sort: (r) => r.started || r.created || 0, filterValue: (r) => r.started || r.created, render: (r) => fmtTime(r.started || r.created) },
    { key: 'finished', label: '结束时间', type: 'date', className: 'small nowrap', hidden: true, render: (r) => fmtTime(r.finished) },
    { key: 'ops', label: '操作', nosort: true, nofilter: true, className: 'nowrap', render: (r) => (
      <span className="job-ops">
        {r.can.pause && <button className="btn tiny" onClick={() => run([r.id], 'pause')}>⏸ 暂停</button>}
        {r.can.resume && <button className="btn tiny primary" onClick={() => run([r.id], 'resume')}>▶ 继续</button>}
        {r.can.stop && <button className="btn tiny danger-outline" onClick={() => run([r.id], 'stop')}>⏹ 强制关闭</button>}
        {r.can.restart && <button className="btn tiny" onClick={() => run([r.id], 'restart')}>↻ 重新启动</button>}
      </span>) },
  ];
  const n = (k) => rows.filter(FILTERS[k][1]).length;
  const shown = f ? rows.filter(FILTERS[f][1]) : rows;
  const picked = rows.filter((r) => sel.has(r.id));
  const can = (k) => picked.filter((r) => r.can[k]).map((r) => r.id);
  const bulk = (k, icon) => { const ids = can(k); return <button key={k} className="btn small" disabled={!ids.length} onClick={() => run(ids, k)}>{icon} {ACT[k]}{ids.length ? `（${ids.length}）` : ''}</button>; };
  const cards = Object.entries(FILTERS).map(([k, [l]]) => [l, pd.data ? n(k) : '…', () => setF(f === k ? '' : k)]);
  return (
    <div className="jobs-view">
      <StatCards cards={cards} onDrill={(k, fn) => fn()} />
      <DataTable id="bgJobs" columns={cols} rows={shown} rowKey={(r) => r.id} selectable selected={sel} onSelect={setSel} rowClass={(r) => (r.status === 'running' ? 'row-running' : '')} empty={pd.data ? '没有异步任务' : '正在读取…'}
        toolbar={f ? <span className="chip on">{FILTERS[f][0]} <span className="link" onClick={() => setF('')}>✕</span></span> : null}
        actions={<>{bulk('pause', '⏸')}{bulk('resume', '▶')}{bulk('stop', '⏹')}{bulk('restart', '↻')}<button className="btn small" disabled={!can('remove').length} onClick={() => remove(can('remove'))}>🗑 清除记录{can('remove').length ? `（${can('remove').length}）` : ''}</button></>} />
    </div>
  );
}
