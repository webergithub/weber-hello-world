import React, { useEffect, useState } from 'react';
import { api, on, quietly } from '../../lib/api';
import { fmtTime } from '../../lib/format';
import { useApp } from '../../app/ctx';
import DataTable from '../../ui/DataTable';
import { RunCtl } from '../../ui/copy';

// PPT 处理的任务清单（v4.5）：每个 PPT 一行，显示做到第几步；各自暂停、中止、继续、查看结果。
const CAT = { cat: 'PPT 处理' };
export const STEP_LABEL = { translate: '翻译', convert: '黑白底互转', font: '字体统一', fix: 'AI 校验' };
const ST = { queued: ['排队中', 'pending'], running: ['处理中', 'running'], pausing: ['暂停中…', 'running'], paused: ['已暂停', 'pending'], stopping: ['正在中止…', 'pending'], choose: ['等你选用', 'choose'], done: ['完成', 'done'], failed: ['失败', 'failed'], stopped: ['已中止', 'pending'] };
export const isLive = (t) => ['queued', 'running', 'pausing', 'paused', 'stopping'].includes(t.status);

/** 任务清单：任务状态变化时重新读取，执行中的进度跟着任务中心走 */
export function useTasks() {
  const [tasks, setTasks] = useState([]);
  useEffect(() => {
    let timer = null, off = false;
    const load = () => quietly(() => api.ptaskList()).then((l) => { if (!off) setTasks(l); }).catch(() => {});
    const soon = () => { if (!timer) timer = setTimeout(() => { timer = null; load(); }, 150); };
    load();
    const offs = [on('pptProc', soon), on('pptFix', soon), on('jobs', (d) => { if (d.changed) soon(); else { const m = new Map((d.live || []).map((j) => [j.id, j])); setTasks((l) => l.map((t) => { const j = t.job && m.get(t.job); return j ? { ...t, status: j.status, done: j.done, total: j.total, label: j.label } : t; })); } })];
    return () => { off = true; clearTimeout(timer); offs.forEach((f) => f()); };
  }, []);
  return tasks;
}

/** ① 翻译 → ② AI 校验 → …：做完的、正在做的、还没做的 */
export function Steps({ t }) {
  return <span className="pt-steps">{t.steps.map((k, i) => { const s = t.status === 'done' || i < t.step ? 'ok' : i === t.step && t.status !== 'queued' ? (t.status === 'failed' ? 'bad' : 'now') : ''; return <React.Fragment key={k}>{i > 0 && <i>→</i>}<span className={`pt-step ${s}`}>{s === 'ok' ? '✓ ' : ''}{STEP_LABEL[k]}</span></React.Fragment>; })}</span>;
}

export default function TasksView({ tasks, again, onResult, onFix }) {
  const app = useApp();
  const [sel, setSel] = useState(() => new Set());
  const run = (p) => p.catch((e) => app.toast(e.message, 'error', CAT));
  const act = (t, a) => run(api.jobsAct([t.job], a));
  const pct = (t) => Math.round(100 * Math.min(1, (t.done || 0) / Math.max(1, t.total || 1)));
  const cols = [
    { key: 'title', label: '文件', sort: (t) => t.title, className: 'pt-file', render: (t) => <span title={t.files.join('\n')}>{t.title}{again.has(t.id) && <span className="tag tiny">上次结果</span>}</span> },
    { key: 'steps', label: '步骤', filterList: (t) => t.steps.map((k) => STEP_LABEL[k]), sort: (t) => t.steps.join(), render: (t) => <Steps t={t} /> },
    { key: 'status', label: '状态', filterValue: (t) => ST[t.status][0], sort: (t) => ST[t.status][0], render: (t) => (
      <div className="pt-state"><span className={`status s-${ST[t.status][1]}`}>{ST[t.status][0]}</span>
        {['running', 'paused', 'pausing'].includes(t.status) && <><div className="pp-prog-bar"><i style={{ width: `${pct(t)}%` }} /></div><span className="muted small ellipsis" title={t.label}>{t.label}</span></>}
        {t.status === 'failed' && <span className="danger-fg small ellipsis" title={t.error}>{t.error}</span>}
        {t.note && t.status === 'done' && <span className="muted small ellipsis" title={t.note}>{t.note}</span>}
      </div>) },
    { key: 'at', label: '时间', type: 'date', className: 'small nowrap', render: (t) => fmtTime(t.at) },
    { key: 'actions', label: '操作', nosort: true, nofilter: true, className: 'nowrap', render: (t) => <>
      {['running', 'pausing', 'paused', 'stopping'].includes(t.status) && t.job && <RunCtl job={{ paused: ['paused', 'pausing'].includes(t.status), cancelling: t.status === 'stopping' }} onPause={() => act(t, 'pause')} onResume={() => act(t, 'resume')} onStop={() => act(t, 'stop')} />}
      {t.status === 'queued' && <button className="btn tiny" onClick={() => act(t, 'stop')}>⏹ 取消</button>}
      {t.status === 'choose' && <button className="btn tiny primary" onClick={() => onFix(t)}>🪄 选用新版（{t.fixStat ? t.fixStat.changed : 0} 页）</button>}
      {t.history && t.status !== 'choose' && !isLive(t) && <button className={`btn tiny ${t.status === 'done' ? 'primary' : ''}`} onClick={() => onResult(t)}>查看结果</button>}
      {t.fix && t.status !== 'choose' && <button className="btn tiny" onClick={() => onFix(t)}>🪄 新旧对照</button>}
      {['stopped', 'failed'].includes(t.status) && <button className="btn tiny primary" onClick={() => run(api.ptaskResume(t.id))}>▶ 继续</button>}
      {t.out && <button className="btn tiny ghost" title="在资源管理器中显示" disabled={!t.exists} onClick={() => api.showItem(t.out)}>📂</button>}
      {t.out && <button className="btn tiny" disabled={!t.exists} onClick={() => api.openPath(t.out)}>打开</button>}
      {!isLive(t) && t.files.length > 0 && <button className="btn tiny" onClick={() => run(api.ptaskRedo(t.id))}>↻ 重新执行</button>}
    </> },
  ];
  const live = [...sel].map((id) => tasks.find((t) => t.id === id)).filter((t) => t && isLive(t) && t.job), idle = [...sel].filter((id) => { const t = tasks.find((x) => x.id === id); return t && !isLive(t); });
  const del = async () => { if (!confirm(`删除 ${idle.length} 个任务？（移到回收站，可还原；生成的文件不受影响）`)) return; try { await api.ptaskRemove(idle); setSel(new Set()); } catch (e) { app.toast(e.message, 'error', CAT); } };
  return (
    <div className="tab-body pad flex-col">
      <DataTable id="procTasks" columns={cols} rows={tasks} rowKey={(t) => t.id} defaultSort={{ k: 'at', d: -1 }} empty="还没有任务" selectable selected={sel} onSelect={setSel}
        actions={<><button className="btn small" disabled={!live.length} onClick={() => run(api.jobsAct(live.map((t) => t.job), 'stop'))}>⏹ 中止所选</button><button className="btn small" disabled={!idle.length} onClick={del}>删除所选</button></>} />
    </div>
  );
}
