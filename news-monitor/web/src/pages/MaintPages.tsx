import React, { useEffect, useMemo, useRef, useState } from 'react';
import { GET, LogEntry, Notice, POST, Topic, api } from '../api';
import { useApp, useEvent } from '../store';
import { DataTable, Col } from '../components/DataTable';
import { Empty, PageHelp, Stat } from '../components/ui';
import { ago, fmtTime } from '../lib/format';

// ---------------------------------------------------------------- dashboard
export function Dashboard() {
  const { go, state, topics } = useApp();
  const [stats, setStats] = useState<{ topics: Topic[]; days: { day: string; n: number }[]; generatedAt: string } | null>(null);
  const load = () => GET('/api/stats').then(setStats);
  useEffect(() => { load(); }, [topics]); // eslint-disable-line
  if (!stats) return <div className="page"><div className="muted">正在加载…</div></div>;
  const sum = (k: keyof Topic) => stats.topics.reduce((a, t) => a + (Number(t[k]) || 0), 0);
  const days: { day: string; n: number }[] = [];
  for (let i = 13; i >= 0; i--) { const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10); days.push({ day: d, n: stats.days.find((x) => x.day === d)?.n || 0 }); }
  const max = Math.max(1, ...days.map((d) => d.n));
  const cols: Col<Topic>[] = [
    { key: 'name', title: '主题', width: 220, render: (r) => <b>{r.name}</b> },
    { key: 'term_count', title: '跟踪词', width: 70, type: 'number', render: (r) => <a onClick={(e) => { e.stopPropagation(); go({ name: 'terms', topicId: r.id }, { remember: true }); }}>{r.term_count}</a> },
    { key: 'source_count', title: '监测源', width: 80, type: 'number', render: (r) => <a onClick={(e) => { e.stopPropagation(); go({ name: 'sources', topicId: r.id }, { remember: true }); }}>{r.ready_count}/{r.source_count}</a> },
    { key: 'baseline_count', title: '基线内容', width: 80, type: 'number', render: (r) => <a onClick={(e) => { e.stopPropagation(); go({ name: 'library', topicId: r.id }, { remember: true }); }}>{r.baseline_count}</a> },
    { key: 'doc_count', title: '文档', width: 64, type: 'number', render: (r) => <a onClick={(e) => { e.stopPropagation(); go({ name: 'library', topicId: r.id, params: { kind: 'doc' } }, { remember: true }); }}>{r.doc_count}</a> },
    { key: 'update_count', title: '新动态', width: 70, type: 'number', render: (r) => <a onClick={(e) => { e.stopPropagation(); go({ name: 'updates', topicId: r.id }, { remember: true }); }}>{r.update_count}</a> },
    { key: 'unread_count', title: '未读', width: 60, type: 'number', render: (r) => (r.unread_count ? <a onClick={(e) => { e.stopPropagation(); go({ name: 'updates', topicId: r.id, params: { unread: true } }, { remember: true }); }}><span className="badge">{r.unread_count}</span></a> : 0) },
    { key: 'last_checked', title: '最近检查', width: 120, type: 'date', render: (r) => ago(r.last_checked) },
  ];
  return (
    <div className="page">
      <div className="page-head"><h1>仪表盘</h1><span className="sub">统计时间 {fmtTime(stats.generatedAt)} · 下次定时检查 {state?.schedule.next ? fmtTime(state.schedule.next) : '未开启'}</span><span className="spacer" /><button className="btn sm" onClick={load}>↻ 刷新</button></div>
      {!stats.topics.length ? (
        <Empty icon="📡" title="开始你的第一个监测主题"><button className="btn primary lg" onClick={() => go({ name: 'new-topic' })}>＋ 新建监测主题</button></Empty>
      ) : <>
        <div className="stats" style={{ '--mc': 'var(--m-overview)' } as any}>
          <Stat k="监测主题" v={stats.topics.length} unit="个" mc="var(--m-overview)" onClick={() => go({ name: 'topic', topicId: stats.topics[0].id })} />
          <Stat k="监测源" v={`${sum('ready_count')}/${sum('source_count')}`} unit="已建基线" mc="var(--m-overview)" onClick={() => go({ name: 'library' }, { remember: true })} />
          <Stat k="基线内容" v={sum('baseline_count')} unit="项" mc="var(--m-overview)" onClick={() => go({ name: 'library' }, { remember: true })} />
          <Stat k="公开文档" v={sum('doc_count')} unit="份" mc="var(--m-overview)" onClick={() => go({ name: 'library', params: { kind: 'doc' } }, { remember: true })} />
          <Stat k="新动态" v={sum('update_count')} unit="条" mc="var(--ok)" onClick={() => go({ name: 'updates' }, { remember: true })} />
          <Stat k="未读" v={sum('unread_count')} unit="条" mc="var(--danger)" onClick={() => go({ name: 'updates', params: { unread: true } }, { remember: true })} />
        </div>
        <div className="section-rule" style={{ '--mc': 'var(--m-overview)' } as any}>近 14 天新动态</div>
        <div className="card">
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, height: 150 }}>
            {days.map((d) => (
              <div key={d.day} className="chart-col" title={`${d.day}：${d.n} 条`} onClick={() => go({ name: 'updates', params: { day: d.day } }, { remember: true })}>
                <span className="small muted">{d.n || ''}</span>
                <i style={{ height: `${(d.n / max) * 100}px` }} />
                <span className="small muted">{d.day.slice(5)}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="section-rule" style={{ '--mc': 'var(--m-overview)' } as any}>各主题</div>
        <div style={{ height: 320, display: 'flex' }}>
          <DataTable id="dash-topics" rows={stats.topics} columns={cols} rowKey={(r) => r.id} onOpen={(r) => go({ name: 'topic', topicId: r.id }, { remember: true })} />
        </div>
      </>}
      <PageHelp title="仪表盘" guideAnchor="仪表盘">
        <ul><li>所有主题的汇总；每个数字、每根柱子都可点击，进入对应的清单。</li><li>柱状图按“发现日期”统计新动态。</li></ul>
      </PageHelp>
    </div>
  );
}

// ---------------------------------------------------------------- notifications
export function NotificationsPage() {
  const { openTarget, refresh } = useApp();
  const [rows, setRows] = useState<Notice[]>([]);
  const load = () => GET<Notice[]>('/api/notifications').then(setRows);
  useEffect(() => { load(); }, []);
  useEvent('notification', () => load()); useEvent('notifications.changed', () => load());
  const mark = async (ids: number[] | 'all') => { await POST('/api/notifications/read', ids === 'all' ? { all: true } : { ids }); load(); refresh(); };
  const cols: Col<Notice>[] = [
    { key: 'read', title: '状态', width: 64, value: (r) => (r.read ? '已读' : '未读'), render: (r) => (r.read ? <span className="muted small">已读</span> : <span className="st st-run">未读</span>) },
    { key: 'time', title: '时间', width: 130, type: 'date', render: (r) => fmtTime(r.time) },
    { key: 'category', title: '类别', width: 90 },
    { key: 'level', title: '级别', width: 70, value: (r) => ({ info: '信息', success: '成功', warn: '警告', error: '错误' } as any)[r.level] || r.level },
    { key: 'topic_name', title: '主题', width: 140 },
    { key: 'message', title: '消息', width: 520, render: (r) => <span className={r.target?.view ? '' : 'muted'}>{r.message}{r.target?.view ? ' →' : ''}</span> },
  ];
  return (
    <div className="page fill">
      <div className="page-head"><h1>通知管理</h1><span className="sub">所有提示消息都会保存在这里，点击可跳转到相关页面</span></div>
      <DataTable id="notifications" rows={rows} columns={cols} rowKey={(r) => r.id} selectable defaultSort={{ key: 'time', dir: 'desc' }} rowClass={(r) => (r.read ? '' : 'unread')}
        onOpen={(r) => { if (!r.read) mark([r.id]); openTarget(r.target); }}
        bulk={(sel, clear) => <><button className="btn xs" onClick={() => { mark(sel.map((r) => r.id)); clear(); }}>标为已读</button><button className="btn xs danger" onClick={async () => { await POST('/api/notifications/delete', { ids: sel.map((r) => r.id) }); clear(); load(); refresh(); }}>删除</button></>}
        toolbarRight={<button className="btn sm" onClick={() => mark('all')} disabled={!rows.some((r) => !r.read)}>全部标为已读</button>}
        empty={<Empty icon="🔔" title="暂无通知" />} />
      <PageHelp title="通知管理" guideAnchor="通知与日志">
        <ul><li>新动态、基线完成、检查完成、操作提示都会记录在这里。</li><li>点击一行跳转到对应内容（新动态详情、运行进度等）并标为已读。</li></ul>
      </PageHelp>
    </div>
  );
}

// ---------------------------------------------------------------- logs
export function LogsPage({ topicId }: { topicId?: number }) {
  const { state, topics, confirm } = useApp();
  const [level, setLevel] = useState('info'); const [q, setQ] = useState(''); const [scope, setScope] = useState<number | ''>(topicId ?? '');
  const [rows, setRows] = useState<LogEntry[]>([]); const [follow, setFollow] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  const qs = `level=${level}&q=${encodeURIComponent(q)}&topicId=${scope}`;
  const load = () => GET<LogEntry[]>(`/api/log?${qs}`).then(setRows);
  useEffect(() => { const t = setTimeout(load, 200); return () => clearTimeout(t); }, [qs]); // eslint-disable-line
  useEvent('log', (e: LogEntry) => {
    const lv = ['debug', 'info', 'warn', 'error'];
    if (level && lv.indexOf(e.level) < lv.indexOf(level)) return; if (scope && e.topicId !== scope) return; if (q && !JSON.stringify(e).includes(q)) return;
    setRows((r) => [...r.slice(-1999), e]);
  });
  useEffect(() => { if (follow && box.current) box.current.scrollTop = box.current.scrollHeight; }, [rows, follow]);
  const counts = useMemo(() => { const c: Record<string, number> = {}; for (const r of rows) c[r.level] = (c[r.level] || 0) + 1; return c; }, [rows]);
  const topicName = (id?: number) => topics.find((t) => t.id === id)?.name;
  return (
    <div className="page fill">
      <div className="page-head"><h1>运行日志</h1><span className="sub" title={state?.logFile?.fallbackFrom ? `应用目录不可写（${state.logFile.fallbackFrom}），已改写到数据目录` : ''}>{state?.logFile?.file}</span></div>
      <div className="dt-toolbar">
        <div className="seg">{[['info', '信息+'], ['warn', '警告+'], ['error', '错误'], ['', '全部（含详细）']].map(([k, l]) => <button key={k} className={level === k ? 'on' : ''} onClick={() => setLevel(k)}>{l}</button>)}</div>
        <span className="muted small">错误 {counts.error || 0} · 警告 {counts.warn || 0} · 信息 {counts.info || 0}</span>
        <input className="input sm" placeholder="关键词…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 200 }} />
        <select className="input sm" value={scope} onChange={(e) => setScope(e.target.value ? Number(e.target.value) : '')}><option value="">所有主题</option>{topics.map((t) => <option key={t.id} value={t.id}>仅：{t.name}</option>)}</select>
        <label className="check small"><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />自动滚动</label>
        <span className="grow" />
        <button className="btn sm" onClick={() => (window.desktop ? window.desktop.revealLog() : POST('/api/reveal', { path: '@log' }))} title={state?.logFile?.file}>📂 打开日志位置</button>
        <a className="btn sm" href={`/api/log/export?filtered=1&${qs}`}>导出筛选结果</a>
        <a className="btn sm" href="/api/log/export">导出全部</a>
        <button className="btn sm danger" onClick={async () => { if (await confirm('清空日志文件？', { danger: true })) { await api('DELETE', '/api/log'); load(); } }}>清空</button>
      </div>
      <div className="feed" ref={box}>
        {rows.map((e, i) => (
          <div key={i} className={`feed-row ${e.level}`}>
            <span className="t">{fmtTime(e.time)}</span><span className={`lv ${e.level}`}>{e.level}</span><span className="muted nowrap">{e.module}</span>
            {e.topicId && <span className="tag">{topicName(e.topicId) || `主题 ${e.topicId}`}</span>}
            <span className="grow pre">{e.message}</span>
          </div>
        ))}
        {!rows.length && <div className="empty small">没有符合条件的日志</div>}
      </div>
      <PageHelp title="运行日志" guideAnchor="通知与日志">
        <ul><li>按级别、关键词、主题筛选；新日志实时追加。</li><li>“导出筛选结果”只导出当前筛选的行，“导出全部”导出整个日志文件。</li><li>逐条下载等细节为 debug 级别，仅在文件中保存，可导出查看。</li></ul>
      </PageHelp>
    </div>
  );
}

// ---------------------------------------------------------------- recycle bin
type Bin = { id: number; name: string; deleted_at: string; kind: 'topic' | 'source' | 'term'; topic_name: string | null };
export function RecyclePage() {
  const { refreshTopics, confirm, toast } = useApp();
  const [rows, setRows] = useState<Bin[]>([]);
  const load = () => GET<Bin[]>('/api/recycle').then(setRows);
  useEffect(() => { load(); }, []);
  const cols: Col<Bin>[] = [
    { key: 'kind', title: '类型', width: 80, value: (r) => ({ topic: '主题', source: '监测源', term: '跟踪词' })[r.kind] },
    { key: 'name', title: '名称', width: 420 }, { key: 'topic_name', title: '所属主题', width: 160 },
    { key: 'deleted_at', title: '删除时间', width: 140, type: 'date', render: (r) => fmtTime(r.deleted_at) },
  ];
  const items = (sel: Bin[]) => sel.map((r) => ({ kind: r.kind, id: r.id }));
  return (
    <div className="page fill">
      <div className="page-head"><h1>回收站</h1><span className="sub">删除的主题、监测源与跟踪词先放在这里，可恢复</span></div>
      <DataTable id="recycle" rows={rows} columns={cols} rowKey={(r) => `${r.kind}-${r.id}`} selectable empty={<Empty icon="🗑" title="回收站是空的" />}
        bulk={(sel, clear) => <>
          <button className="btn xs" onClick={async () => { await POST('/api/recycle/restore', { items: items(sel) }); toast('success', `已恢复 ${sel.length} 项`); clear(); load(); refreshTopics(); }}>恢复</button>
          <button className="btn xs danger" onClick={async () => {
            if (!(await confirm(`永久删除 ${sel.length} 项？\n主题 / 监测源的已采集内容也会一并删除。`, { danger: true, ok: '继续' }))) return;
            if (!(await confirm('再次确认：永久删除后无法恢复。', { danger: true, ok: '永久删除' }))) return;
            await POST('/api/recycle/purge', { items: items(sel) }); toast('info', `已永久删除 ${sel.length} 项`); clear(); load();
          }}>永久删除</button>
        </>} />
      <PageHelp title="回收站" guideAnchor="回收站"><ul><li>勾选后“恢复”放回原处；“永久删除”需要二次确认。</li></ul></PageHelp>
    </div>
  );
}
