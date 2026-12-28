import React, { useEffect, useState } from 'react';
import { api, on, quietly } from '../../lib/api';
import { fmtTime } from '../../lib/format';
import { useApp } from '../../app/ctx';
import DataTable from '../../ui/DataTable';
import { RunCtl } from '../../ui/copy';
import { StepList } from './TaskDetail';
import { STEP_LABEL, TASK_ST, isLive, pctOf } from './taskState';

// PPT 处理的任务清单（v4.5）：每个 PPT 一行，显示做到第几步；各自暂停、中止、继续、查看结果。
const CAT = { cat: 'PPT 处理' };
const OPEN = { set: new Set() }; // 展开的任务（切换页面后仍展开）

/** 任务清单：任务状态变化时重新读取，执行中的进度跟着任务中心走 */
export function useTasks(archived = false) {
  const [tasks, setTasks] = useState([]);
  useEffect(() => {
    let timer = null, off = false;
    const load = () => quietly(() => api.ptaskList(archived)).then((l) => { if (!off) setTasks(l); }).catch(() => {});
    const soon = () => { if (!timer) timer = setTimeout(() => { timer = null; load(); }, 150); };
    load();
    const offs = [on('pptProc', (d) => { if (d.tick) setTasks((l) => l.map((t) => (t.id === d.tick ? { ...t, log: d.log } : t))); else soon(); }), on('pptFix', soon), on('jobs', (d) => { if (d.changed) soon(); else { const m = new Map((d.live || []).map((j) => [j.id, j])); setTasks((l) => l.map((t) => { const j = t.job && m.get(t.job); return j ? { ...t, status: j.status, done: j.done, total: j.total, label: j.label } : t; })); } })];
    return () => { off = true; clearTimeout(timer); offs.forEach((f) => f()); };
  }, []);
  return tasks;
}

/** ① 翻译 → ② AI 校验 → …：做完的、正在做的、还没做的 */
export function Steps({ t }) {
  return <span className="pt-steps">{t.steps.map((k, i) => { const x = t.log.find((q) => q.k === k) || {}; const s = { done: 'ok', failed: 'bad', running: 'now', choose: 'now', stopped: 'now' }[x.status] || ''; return <React.Fragment key={k}>{i > 0 && <i>→</i>}<span className={`pt-step ${s}`}>{s === 'ok' ? '✓ ' : ''}{STEP_LABEL[k]}</span></React.Fragment>; })}</span>;
}

/** 未归档 / 已归档 */
export const ArcTabs = ({ on: arc, onChange }) => <div className="seg small arc-tabs"><button className={!arc ? 'on' : ''} onClick={() => onChange(false)}>未归档</button><button className={arc ? 'on' : ''} onClick={() => onChange(true)}>📦 已归档</button></div>;
const canArc = (t) => ['done', 'failed', 'stopped'].includes(t.status);

export default function TasksView(p) {
  const [arc, setArc] = useState(false); const tabs = <ArcTabs on={arc} onChange={setArc} />;
  return arc ? <Archived {...p} tabs={tabs} /> : <List {...p} tabs={tabs} />;
}
function Archived(p) { return <List {...p} tasks={useTasks(true)} arc />; }

function List({ tasks, again, onResult, onFix, tabs, arc = false }) {
  const app = useApp();
  const [sel, setSel] = useState(() => new Set()); const [open, setOpen] = useState(OPEN.set);
  const run = (p) => p.catch((e) => app.toast(e.message, 'error', CAT));
  const act = (t, a) => run(api.jobsAct([t.job], a));
  const flip = (id) => { const n = new Set(OPEN.set); if (n.has(id)) n.delete(id); else n.add(id); OPEN.set = n; setOpen(n); };
  const cols = [
    { key: 'title', label: '文件', sort: (t) => t.title, className: 'pt-file', render: (t) => <span className="pt-title" title={t.files.join('\n')} onClick={() => flip(t.id)}><button className="icon-btn tiny" title={open.has(t.id) ? '收起' : '展开每一步'}>{open.has(t.id) ? '▾' : '▸'}</button>{t.title}{again.has(t.id) && <span className="tag tiny">上次结果</span>}</span> },
    { key: 'steps', label: '步骤', filterList: (t) => t.steps.map((k) => STEP_LABEL[k]), sort: (t) => t.steps.join(), render: (t) => <Steps t={t} /> },
    { key: 'status', label: '状态', filterValue: (t) => TASK_ST[t.status][0], sort: (t) => TASK_ST[t.status][0], render: (t) => (
      <div className="pt-state"><span className={`status s-${TASK_ST[t.status][1]}`}>{TASK_ST[t.status][0]}</span>
        {['running', 'paused', 'pausing'].includes(t.status) && <><div className="pp-prog-bar"><i style={{ width: `${pctOf(t)}%` }} /></div><span className="muted small ellipsis" title={t.label}>{t.label}</span></>}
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
      {t.status === 'done' && t.log.some((x) => x.bad) && <button className="btn tiny primary" onClick={() => run(api.ptaskResume(t.id))}>↻ 重做没完成的页</button>}
      {t.out && <button className="btn tiny ghost" title="在资源管理器中显示" disabled={!t.exists} onClick={() => api.showItem(t.out)}>📂</button>}
      {t.draft && <button className="btn tiny" title={t.draft} onClick={() => api.openPath(t.draft)}>打开翻译稿</button>}
      {t.out && <button className="btn tiny" title={t.out} disabled={!t.exists} onClick={() => api.openPath(t.out)}>打开{t.draft ? '最终稿' : ''}</button>}
      {!isLive(t) && t.files.length > 0 && <button className="btn tiny" onClick={() => run(api.ptaskRedo(t.id))}>↻ 重新执行</button>}
      {(arc || canArc(t)) && <button className="btn tiny" onClick={() => archive([t.id])}>{arc ? '取消归档' : '📦 归档'}</button>}
    </> },
  ];
  const archive = async (ids) => { try { await api.ptaskArchive({ tasks: ids }, !arc); setSel(new Set()); } catch (e) { app.toast(e.message, 'error', CAT); } };
  const ended = tasks.filter(canArc).map((t) => t.id), picked = arc ? [...sel] : ended.filter((id) => sel.has(id));
  const live = [...sel].map((id) => tasks.find((t) => t.id === id)).filter((t) => t && isLive(t) && t.job), idle = [...sel].filter((id) => { const t = tasks.find((x) => x.id === id); return t && !isLive(t); });
  const del = async () => { if (!confirm(`删除 ${idle.length} 个任务？（移到回收站，可还原；生成的文件不受影响）`)) return; try { await api.ptaskRemove(idle); setSel(new Set()); } catch (e) { app.toast(e.message, 'error', CAT); } };
  return (
    <div className="tab-body pad flex-col">
      <DataTable id="procTasks" sessionKey={arc ? 'procTasksArc' : 'procTasks'} toolbar={tabs} columns={cols} rows={tasks} rowKey={(t) => t.id} defaultSort={{ k: 'at', d: -1 }} empty={arc ? '还没有归档的任务' : '没有未归档的任务'} expand={(t) => (open.has(t.id) ? <StepList t={t} /> : null)} selectable selected={sel} onSelect={setSel}
        actions={<><button className="btn small" disabled={!picked.length} onClick={() => archive(picked)}>{arc ? '取消归档所选' : '📦 归档所选'}</button>{!arc && <button className="btn small" disabled={!ended.length} onClick={() => archive(ended)}>归档全部已结束（{ended.length}）</button>}
          <button className="btn small" disabled={!live.length} onClick={() => run(api.jobsAct(live.map((t) => t.job), 'stop'))}>⏹ 中止所选</button><button className="btn small" disabled={!idle.length} onClick={del}>删除所选</button></>} />
    </div>
  );
}
