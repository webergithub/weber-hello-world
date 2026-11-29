import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FeedEvent, GET, POST, Run } from '../api';
import { useApp, useEvent } from '../store';
import { DataTable, Col } from '../components/DataTable';
import { BackButton, Empty, PageHelp, RunStatus, Stat } from '../components/ui';
import { RUN_TYPE, fmtDuration, fmtTime } from '../lib/format';
import { useTopic } from './TopicPages';

export function RunsPage({ topicId }: { topicId?: number }) {
  const t = useTopic(topicId); const { go, runs: live } = useApp();
  const [rows, setRows] = useState<Run[]>([]);
  const load = () => GET<Run[]>(`/api/runs${topicId ? `?topicId=${topicId}` : ''}`).then(setRows);
  useEffect(() => { load(); }, [topicId]); // eslint-disable-line
  useEvent('run.progress', (r: Run) => { if (!topicId || r.topic_id === topicId) setRows((cur) => (cur.some((x) => x.id === r.id) ? cur.map((x) => (x.id === r.id ? r : x)) : [r, ...cur])); });
  void live;
  const cols: Col<Run>[] = [
    { key: 'id', title: '#', width: 56, type: 'number' },
    { key: 'type', title: '类型', width: 90, value: (r) => RUN_TYPE[r.type] },
    { key: 'trigger', title: '触发', width: 70, value: (r) => (r.trigger === 'schedule' ? '定时' : '手动') },
    { key: 'status', title: '状态', width: 90, render: (r) => <RunStatus s={r.status} /> },
    { key: 'progress', title: '进度', width: 110, value: (r) => `${r.progress.done || 0}/${r.progress.total || r.source_ids.length}`, render: (r) => <div><div className="small">{r.progress.done || 0} / {r.progress.total || r.source_ids.length}</div><div className="progress"><i style={{ width: `${((r.progress.done || 0) / (r.progress.total || 1)) * 100}%` }} /></div></div> },
    { key: 'newItems', title: '新内容', width: 70, type: 'number', value: (r) => r.stats.newItems || 0 },
    { key: 'changed', title: '页面更新', width: 80, type: 'number', value: (r) => r.stats.changed || 0 },
    { key: 'pages', title: '页面', width: 64, type: 'number', value: (r) => r.stats.pages || 0 },
    { key: 'docs', title: '文档', width: 64, type: 'number', value: (r) => r.stats.docs || 0 },
    { key: 'errors', title: '错误', width: 64, type: 'number', value: (r) => r.stats.errors || 0 },
    { key: 'started_at', title: '开始', width: 130, type: 'date', render: (r) => fmtTime(r.started_at) },
    { key: 'dur', title: '耗时', width: 80, value: (r) => fmtDuration(r.started_at, r.finished_at) },
  ];
  return (
    <div className="page fill">
      <div className="page-head"><BackButton /><h1>{topicId ? '运行记录' : '全部运行记录'}</h1><span className="sub">{t?.name}</span></div>
      <DataTable id={`runs-${topicId ? 't' : 'all'}`} rows={rows} columns={cols} rowKey={(r) => r.id} defaultSort={{ key: 'id', dir: 'desc' }}
        onOpen={(r) => go({ name: 'run', topicId: r.topic_id ?? undefined, params: { id: r.id } }, { remember: true })}
        empty={<Empty icon="⏱" title="还没有运行记录" />} />
      <PageHelp title="运行记录" guideAnchor="运行与进度">
        <ul><li>每次建立基线、检查更新（手动或定时）都会留下一条记录。</li><li>点击一行查看实时进度、过程明细与产出。</li></ul>
      </PageHelp>
    </div>
  );
}

export function RunDetail({ params }: { params: Record<string, any> }) {
  const { go, toast } = useApp(); const id = Number(params.id);
  const [run, setRun] = useState<Run | null>(null);
  const [feed, setFeed] = useState<FeedEvent[]>([]);
  const [filter, setFilter] = useState<'all' | 'result' | 'warn'>('all');
  const [follow, setFollow] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { GET<Run>(`/api/runs/${id}`).then((r) => { setRun(r); setFeed(r.feed || []); }); }, [id]);
  useEvent('run.progress', (r: Run) => { if (r.id === id) setRun((cur) => ({ ...cur, ...r })); });
  useEvent('run.feed', (e: FeedEvent) => { if (e.runId === id) setFeed((f) => (f.some((x) => x.seq === e.seq) ? f : [...f.slice(-399), e])); });
  const shown = useMemo(() => feed.filter((e) => filter === 'all' || (filter === 'result' ? ['ok', 'new', 'ai'].includes(e.level) : ['warn', 'error'].includes(e.level))), [feed, filter]);
  useEffect(() => { if (follow && box.current) box.current.scrollTop = box.current.scrollHeight; }, [shown, follow]);
  if (!run) return <div className="page"><div className="muted">正在加载…</div></div>;
  const act = async (a: string) => { try { setRun(await POST(`/api/runs/${id}/${a}`)); } catch (e: any) { toast('error', e.message); } };
  const p = run.progress; const pct = ((p.done || 0) / (p.total || run.source_ids.length || 1)) * 100;
  const active = ['running', 'pausing', 'cancelling', 'queued'].includes(run.status);
  const s = run.stats;
  return (
    <div className="page fill">
      <div className="page-head">
        <BackButton /><h1>{RUN_TYPE[run.type]} #{run.id}</h1><RunStatus s={run.status} /><span className="sub">{run.trigger === 'schedule' ? '定时触发' : '手动'} · 开始 {fmtTime(run.started_at || run.queued_at)} · 耗时 {fmtDuration(run.started_at, run.finished_at)}</span>
        <span className="spacer" />
        {(run.status === 'running' || run.status === 'queued') && <button className="btn" onClick={() => act('pause')}>⏸ 暂停</button>}
        {(run.status === 'paused' || run.status === 'failed') && <button className="btn primary" onClick={() => act('resume')}>▶ 继续</button>}
        {active || run.status === 'paused' ? <button className="btn danger" onClick={() => act('cancel')} disabled={run.status === 'cancelling'}>■ 中止</button> : null}
      </div>
      <div className="card" style={{ marginBottom: 12 }}>
        <div className="row" style={{ marginBottom: 6 }}><b>{p.done || 0} / {p.total || run.source_ids.length} 个监测源</b><span className="muted">{active ? `${p.stage || '准备中'} · ${p.sourceName || ''}` : p.stage}</span></div>
        <div className="progress"><i style={{ width: `${pct}%` }} /></div>
        {active && p.current && <div className="small muted ellipsis" style={{ marginTop: 6 }}>当前：{p.current}</div>}
        {run.error && <div className="small" style={{ color: 'var(--warn)', marginTop: 6 }}>{run.error}</div>}
      </div>
      <div className="stats" style={{ marginBottom: 12 }}>
        {run.type === 'baseline' ? <>
          <Stat k="页面" v={s.pages || 0} onClick={() => go({ name: 'library', topicId: run.topic_id ?? undefined }, { remember: true })} />
          <Stat k="文章" v={s.articles || 0} onClick={() => go({ name: 'library', topicId: run.topic_id ?? undefined, params: { kind: 'article' } }, { remember: true })} />
          <Stat k="文档" v={s.docs || 0} onClick={() => go({ name: 'library', topicId: run.topic_id ?? undefined, params: { kind: 'doc' } }, { remember: true })} />
        </> : <>
          <Stat k="新内容" v={s.newItems || 0} mc="var(--ok)" onClick={() => go({ name: 'updates', topicId: run.topic_id ?? undefined, params: { runId: run.id } }, { remember: true })} />
          <Stat k="页面更新" v={s.changed || 0} onClick={() => go({ name: 'updates', topicId: run.topic_id ?? undefined, params: { runId: run.id } }, { remember: true })} />
          <Stat k="已过滤（未命中词）" v={s.filtered || 0} mc="var(--m-maint)" onClick={() => setFilter('all')} />
        </>}
        <Stat k="错误" v={s.errors || 0} mc="var(--danger)" onClick={() => setFilter('warn')} />
      </div>
      <div className="row" style={{ marginBottom: 6 }}>
        <b>过程明细</b>
        <div className="seg">{(['all', 'result', 'warn'] as const).map((k) => <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{{ all: '全部', result: '仅结果', warn: '警告/错误' }[k]}</button>)}</div>
        <label className="check small"><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />跟随最新</label>
        <span className="muted small">{shown.length} 条{feed.length >= 400 ? '（保留最近 400 条，完整记录见运行日志）' : ''}</span>
      </div>
      <div className="feed" ref={box}>
        {shown.map((e) => (
          <div key={e.seq} className={`feed-row ${e.level}`}>
            <span className="t">{fmtTime(e.time, false).slice(6)}</span>
            <span className={`lv ${e.level}`}>{{ info: '信息', ok: '完成', new: '新', ai: 'AI', warn: '警告', error: '错误' }[e.level] || e.level}</span>
            <span className="muted nowrap">{e.source}</span>
            <span className="grow">{e.message}</span>
            {e.url && <a className="small ellipsis" style={{ maxWidth: 380 }} href={e.url} target="_blank" rel="noreferrer" title={e.url}>{e.url}</a>}
          </div>
        ))}
        {!shown.length && <div className="empty small">{active ? '等待过程事件…' : '本次运行的过程明细已不在内存中（应用重启后清空），可在运行日志中查看。'}</div>}
      </div>
      <PageHelp title="运行进度" guideAnchor="运行与进度">
        <ul><li>暂停 / 中止立即生效（会中断正在进行的下载）；继续时从未完成的监测源接着处理，已采集的内容不会重复下载。</li><li>统计卡片可点击查看产出。</li><li>“过程明细”实时显示每一步：下载、文档、AI 摘要、截图、新内容。</li></ul>
      </PageHelp>
    </div>
  );
}
