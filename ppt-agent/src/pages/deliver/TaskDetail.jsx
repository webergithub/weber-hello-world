import React, { useEffect, useState } from 'react';
import { api, on, quietly } from '../../lib/api';
import { fmtClock, fmtSecs, fmtTime } from '../../lib/format';
import { useApp } from '../../app/ctx';
import { RunCtl } from '../../ui/copy';
import DataTable from '../../ui/DataTable';
import { STEP_LABEL, TASK_ST, isLive, pctOf } from './taskState';

// 一个 PPT 处理任务的详情（v4.7）：每一步的进展、用时、设置与结果。任务清单里展开时、点“开始处理”后的详情页都用它。
const LABEL = { prep: '读取 PPT', ...STEP_LABEL, save: '保存最终稿' };
const ST = { wait: ['未开始', 'pending'], running: ['进行中', 'running'], choose: ['等你选用', 'choose'], done: ['完成', 'done'], failed: ['失败', 'failed'], stopped: ['已中止', 'pending'] };
const PAGE_ST = { queued: '等待中', running: '校验中', done: '有新版', same: '不用改', failed: '失败', stopped: '未完成' };
const CAT = { cat: 'PPT 处理' };

/** AI 校验逐页的情况（4.8 以前做的任务，没有逐页的记录） */
function FixPages({ id }) {
  const [r, setR] = useState(null);
  useEffect(() => {
    let off = false, timer = null; const load = () => quietly(() => api.fixGet(id)).then((x) => { if (!off) setR(x); }).catch(() => {});
    load(); const un = on('pptFix', (d) => { if ((d.run && d.run !== id) || timer) return; timer = setTimeout(() => { timer = null; load(); }, 300); });
    return () => { off = true; clearTimeout(timer); un(); };
  }, [id]);
  if (!r) return null;
  return <ul className="td-pages">{r.pages.map((p) => <li key={p.id}><b>第 {p.no} 页</b><span className={`tag tiny ${p.status === 'done' ? 'ok' : p.status === 'failed' ? 'warn' : ''}`}>{PAGE_ST[p.status]}</span><span className="muted small ellipsis" title={p.error || p.summary}>{p.error || p.summary}</span></li>)}</ul>;
}

function Step({ x, no, t, now, paged, on }) { // on = 正在做这一步的那一页是什么时候开始的
  const paused = x.status === 'running' && ['paused', 'pausing'].includes(t.status);
  const ms = x.ms != null ? x.ms + (x.status === 'running' && on ? now - on : 0) : x.start ? (x.end || now) - x.start : 0;
  return (
    <li className={`td-step ${x.status}`} data-step={x.k}>
      <span className="td-no">{x.status === 'done' ? '✓' : x.status === 'failed' ? '!' : no}</span>
      <div className="td-main">
        <div className="td-h"><b>{x.k === 'save' && !t.draft ? '保存结果' : LABEL[x.k]}</b><span className={`status s-${ST[x.status][1]}`}>{paused ? '已暂停' : ST[x.status][0]}</span>{x.set && <span className="muted small ellipsis" title={x.set}>{x.set}</span>}<span className="spacer" />{x.start && <span className="muted small nowrap">{fmtClock(x.start)} · 用时 {fmtSecs(ms)}</span>}</div>
        {x.status === 'running' && <div className="td-now"><div className="pp-prog-bar"><i style={{ width: `${Math.round(100 * x.pct)}%` }} /></div><span className="small">{Math.round(100 * x.pct)}%</span><span className="muted small ellipsis" title={x.label}>{x.label}</span></div>}
        {x.error && <div className="danger-fg small">{x.error}</div>}
        {x.facts.length > 0 && <ul className="td-facts">{x.facts.map((f, i) => <li key={i}>{f}</li>)}</ul>}
        {x.out && <div className="row small td-out"><span>📄</span><span className="ellipsis" title={x.out.path}>{x.out.name}</span><button className="btn tiny" onClick={() => api.openPath(x.out.path)}>打开</button><button className="btn tiny ghost" title="在资源管理器中显示" onClick={() => api.showItem(x.out.path)}>📂</button></div>}
        {(x.lines.length > 0 || (!paged && x.k === 'fix' && t.fix && x.status !== 'wait')) && <details open={x.status === 'running' || undefined}><summary className="small">处理详情</summary>
          {x.lines.length > 0 && <ul className="td-lines">{x.lines.map(([at, s], i) => <li key={i}><span className="muted">{fmtClock(at)}</span> {s}</li>)}</ul>}
          {!paged && x.k === 'fix' && t.fix && <FixPages id={t.fix} />}
        </details>}
      </div>
    </li>
  );
}

const CELL = { wait: ['○', '未开始'], running: ['✱', '进行中'], done: ['✓', '完成'], part: ['!', '部分完成'], failed: ['!', '失败'], stopped: ['○', '已中止'] };
const Cell = ({ c, now, paused, dead }) => {
  const s = c.s === 'running' && dead ? 'stopped' : c.s, text = s === 'running' ? `${paused ? '已暂停' : c.label || '进行中'} · ${fmtSecs((now || c.a) - c.a)}` : c.error || c.note || (s === 'wait' ? '' : CELL[s][1]);
  return <span className={`td-cell ${s}`} title={[CELL[s][1], c.error, c.note, c.b && `用时 ${fmtSecs(c.b - c.a)}`].filter(Boolean).join('\n')}><i>{CELL[s][0]}</i><span className="ellipsis">{text}</span></span>;
};
/** 每一页的进度（v4.9）：一页一行，一步一列；进行中的那一页随事件更新 */
function usePages(id) {
  const [l, setL] = useState([]);
  useEffect(() => {
    let off = false, timer = null; const load = () => quietly(() => api.ptaskPages(id)).then((x) => { if (!off) setL(x); }).catch(() => {});
    load(); const un = on('pptProc', (d) => { if (d.tick === id && d.page) setL((x) => x.map((p) => (p.no === d.page.no ? d.page : p))); else if (!d.tick && !timer) timer = setTimeout(() => { timer = null; load(); }, 200); });
    return () => { off = true; clearTimeout(timer); un(); };
  }, [id]);
  return l;
}
function PageList({ t, pages, now }) {
  const dead = !isLive(t), paused = ['paused', 'pausing'].includes(t.status);
  const cols = [
    { key: 'no', label: '页', className: 'nowrap', sort: (p) => p.no, render: (p) => `第 ${p.no} 页` },
    { key: 'title', label: '标题', className: 'td-ptitle', sort: (p) => p.title, render: (p) => <span className="ellipsis" title={[p.title, p.src].filter(Boolean).join('\n')}>{p.title || p.src || '（无标题）'}</span> },
    ...t.steps.map((k) => ({ key: k, label: STEP_LABEL[k], filterValue: (p) => CELL[p.cells[k].s === 'running' && dead ? 'stopped' : p.cells[k].s][1], sort: (p) => p.cells[k].s, render: (p) => <Cell c={p.cells[k]} now={now} paused={paused} dead={dead} /> })),
  ];
  return <DataTable rows={pages} columns={cols} rowKey={(p) => p.no} rowClass={(p) => (!dead && t.steps.some((k) => p.cells[k].s === 'running') ? 'td-on' : '')} />;
}

/** 每一步 + 每一页 */
export function StepList({ t }) {
  const pages = usePages(t.id);
  const [now, setNow] = useState(Date.now()); const live = isLive(t) && t.status !== 'queued';
  useEffect(() => { if (!live) return undefined; const h = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(h); }, [live]);
  return (
    <div className={`td-cols ${pages.length ? 'two' : ''}`}>
      <ol className="td-steps">{t.log.map((x, i) => <Step key={x.k} x={x} no={i + 1} t={t} now={now} paged={pages.length > 0} on={(pages.map((p) => p.cells[x.k]).find((c) => c && c.s === 'running') || {}).a} />)}</ol>
      {pages.length > 0 && <PageList t={t} pages={pages} now={now} />}
    </div>
  );
}

/** 处理详情页 */
export default function TaskDetail({ t, onBack, onList, onResult, onFix }) {
  const app = useApp(); const run = (p) => p.catch((e) => app.toast(e.message, 'error', CAT));
  if (!t) return <div className="muted pad">正在读取…</div>;
  const live = isLive(t), act = (a) => run(api.jobsAct([t.job], a)), pct = t.status === 'done' ? 100 : pctOf(t);
  return (
    <div className="tab-body pad td-page">
      <div className="td-top">
        <button className="btn small" onClick={onBack}>← 返回处理</button>
        <b className="ellipsis" title={t.files.join('\n')}>{t.title}</b><span className={`status s-${TASK_ST[t.status][1]}`}>{TASK_ST[t.status][0]}</span><span className="muted small nowrap">{fmtTime(t.at)}</span>
        <div className="spacer" />
        {['running', 'pausing', 'paused', 'stopping'].includes(t.status) && t.job && <RunCtl job={{ paused: ['paused', 'pausing'].includes(t.status), cancelling: t.status === 'stopping' }} onPause={() => act('pause')} onResume={() => act('resume')} onStop={() => act('stop')} />}
        {t.status === 'queued' && <button className="btn small" onClick={() => act('stop')}>⏹ 取消</button>}
        {['stopped', 'failed'].includes(t.status) && <button className="btn small primary" onClick={() => run(api.ptaskResume(t.id))}>▶ 继续</button>}
        {t.status === 'done' && t.log.some((x) => x.bad) && <button className="btn small primary" onClick={() => run(api.ptaskResume(t.id))}>↻ 重做没完成的页</button>}
        {t.fix && t.status !== 'choose' && !live && <button className="btn small" onClick={() => onFix(t)}>🪄 新旧对照</button>}
        {t.status === 'choose' && <button className="btn small primary" onClick={() => onFix(t)}>🪄 选用新版（{t.fixStat ? t.fixStat.changed : 0} 页）</button>}
        {t.draft && <button className="btn small" title={t.draft} onClick={() => api.openPath(t.draft)}>打开翻译稿</button>}
        {t.out && !live && <button className="btn small" title={t.out} disabled={!t.exists} onClick={() => api.openPath(t.out)}>打开{t.draft ? '最终稿' : ''}</button>}
        {t.history && t.status === 'done' && <button className="btn small primary" onClick={() => onResult(t)}>查看结果</button>}
        <button className="btn small ghost" onClick={onList}>📋 全部任务</button>
      </div>
      <div className="td-all"><div className="pp-prog-bar"><i style={{ width: `${pct}%` }} /></div><b className="small">{pct}%</b></div>
      {t.note && <div className="muted small">{t.note}</div>}
      <StepList t={t} />
    </div>
  );
}
