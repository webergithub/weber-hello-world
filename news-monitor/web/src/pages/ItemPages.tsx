import React, { useEffect, useMemo, useState } from 'react';
import { GET, Item, POST, Source, fileUrl } from '../api';
import { useApp } from '../store';
import { DataTable, Col, Filter } from '../components/DataTable';
import { BackButton, Empty, PageHelp, SourceStatus, Tags, useDragWidth } from '../components/ui';
import { KIND_LABEL, SOURCE_TYPES, fmtSize, fmtTime, downloadCsv } from '../lib/format';
import { useList, useTopic } from './TopicPages';

const lastViewed = new Map<string, number>();
export const DEFAULT_KEYS = { prevItem: 'ArrowLeft', nextItem: 'ArrowRight', back: 'Backspace' };

function itemCols(showTopic: boolean, updates: boolean): Col<Item>[] {
  return [
    ...(updates ? [{ key: 'read', title: '状态', width: 64, value: (r: Item) => (r.read ? '已读' : '未读'), render: (r: Item) => (r.read ? <span className="muted small">已读</span> : <span className="st st-run">未读</span>) }] : []),
    { key: 'title', title: '标题', width: 360, render: (r) => <div className="title-cell cell-2" title={r.title}>{r.title || r.url}</div> },
    { key: 'kind', title: '类型', width: 80, value: (r) => KIND_LABEL[r.kind] || r.kind },
    { key: 'source_name', title: '来源', width: 160, render: (r) => <span className="cell-clip" style={{ display: 'block' }}>{r.source_name}</span> },
    ...(showTopic ? [{ key: 'topic_name', title: '主题', width: 140 }] : []),
    { key: 'matched_terms', title: '命中词', width: 160, type: 'tags', render: (r) => <Tags list={r.matched_terms} max={3} cls="t2" /> },
    { key: updates ? 'first_seen' : 'published_at', title: updates ? '发现时间' : '发布时间', width: 130, type: 'date', render: (r) => fmtTime(updates ? r.first_seen : r.published_at) },
    { key: updates ? 'published_at' : 'first_seen', title: updates ? '发布时间' : '采集时间', width: 130, type: 'date', render: (r) => fmtTime(updates ? r.published_at : r.first_seen), hidden: updates },
    { key: 'summary', title: '摘要', width: 320, render: (r) => <div className="cell-2 small muted">{r.summary}</div>, hidden: !updates },
    { key: 'screenshot_path', title: '截图', width: 56, value: (r) => (r.screenshot_path ? '有' : ''), render: (r) => (r.screenshot_path ? '🖼' : '') },
    { key: 'size', title: '大小', width: 76, type: 'number', render: (r) => fmtSize(r.size), hidden: updates },
    { key: 'url', title: '网址', width: 260, render: (r) => <span className="cell-clip small muted" style={{ display: 'block' }} title={r.url}>{r.url}</span>, hidden: true },
    { key: 'source_category', title: '来源类别', width: 100, hidden: true },
  ];
}

function useOpenItem(listId: string, topicId?: number) {
  const { go } = useApp();
  return (r: Item, visible: Item[]) => { lastViewed.set(listId, r.id); go({ name: 'item', topicId: topicId ?? r.topic_id, params: { id: r.id, list: visible.map((x) => x.id).slice(0, 2000) } }, { remember: true }); };
}

function FileButtons({ r }: { r: Item }) {
  if (!r.file_path) return null;
  return <>
    <a className="btn xs" href={fileUrl(r.file_path)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>打开文件</a>
    <button className="btn xs" title="在资源管理器中显示" onClick={(e) => { e.stopPropagation(); POST('/api/reveal', { path: r.file_path }); }}>📂</button>
  </>;
}

// ---------------------------------------------------------------- library (baseline)
export function LibraryPage({ topicId, params = {} }: { topicId?: number; params?: Record<string, any> }) {
  const t = useTopic(topicId); const { go } = useApp();
  const srcs = useList<Source>(topicId ? `/api/topics/${topicId}/sources` : '/api/sources', [t?.baseline_count]);
  const items = useList<Item>(`/api/items?scope=baseline${topicId ? `&topicId=${topicId}` : ''}`, [t?.baseline_count]);
  const [sid, setSid] = useState<number | null>(params.sourceId ?? null);
  useEffect(() => { setSid(params.sourceId ?? null); }, [params.sourceId]);
  const split = useDragWidth('library', 290);
  const listId = `library-${topicId ?? 'all'}`;
  const open = useOpenItem(listId, topicId);
  const rows = useMemo(() => (sid ? items.rows.filter((r) => r.source_id === sid) : items.rows), [items.rows, sid]);
  const counts = useMemo(() => { const m = new Map<number, number>(); for (const r of items.rows) m.set(r.source_id, (m.get(r.source_id) || 0) + 1); return m; }, [items.rows]);
  const cur = srcs.rows.find((s) => s.id === sid);
  const preset: Record<string, Filter> | undefined = params.kind ? { kind: { values: [KIND_LABEL[params.kind]] } } : undefined;
  const [showSummary, setShowSummary] = useState(true);
  return (
    <div className="page fill">
      <div className="page-head"><BackButton /><h1>{topicId ? '基线资料库' : '全部资料库'}</h1><span className="sub">{t?.name}</span></div>
      <div className="split" style={{ '--lw': `${split.w}px` } as any}>
        <div className="left">
          <div className={`src-row ${sid === null ? 'on' : ''}`} onClick={() => setSid(null)}><div className="row"><b className="grow">全部来源</b><span className="muted small">{items.rows.length}</span></div></div>
          {srcs.rows.map((s) => (
            <div key={s.id} className={`src-row ${sid === s.id ? 'on' : ''}`} onClick={() => setSid(sid === s.id ? null : s.id)}>
              <div className="row" style={{ flexWrap: 'nowrap' }}><span className="grow ellipsis" title={s.name}>{s.name}</span><span className="muted small">{counts.get(s.id) || 0}</span></div>
              <div className="row small muted" style={{ flexWrap: 'nowrap', marginTop: 2 }}><SourceStatus s={s.status} note={s.status_note} /><span className="ellipsis">{SOURCE_TYPES[s.type] || s.type}</span></div>
            </div>
          ))}
        </div>
        <div className="splitter" onMouseDown={split.start} onDoubleClick={split.reset} title="拖动调整宽度，双击恢复" />
        <div className="right">
          {cur && (
            <div className="card" style={{ marginBottom: 10 }}>
              <div className="row"><b>{cur.name}</b><a className="small" href={cur.url} target="_blank" rel="noreferrer">{cur.url}</a><span className="grow" /><span className="muted small">基线：{fmtTime(cur.baseline_at)}</span><button className="btn xs ghost" onClick={() => setShowSummary(!showSummary)}>{showSummary ? '收起小结' : '展开小结'}</button></div>
              {showSummary && <div className="pre small" style={{ marginTop: 6, maxHeight: 160, overflow: 'auto' }}>{cur.summary || cur.status_note || '尚无小结'}</div>}
            </div>
          )}
          <DataTable id={listId} rows={rows} columns={itemCols(!topicId, false)} rowKey={(r) => r.id} onOpen={open} lastKey={lastViewed.get(listId)} selectable
            presetFilters={preset} presetKey={params.kind || ''}
            empty={<Empty icon="📚" title="还没有基线内容">{topicId && <button className="btn primary" onClick={() => go({ name: 'sources', topicId })}>去建立基线</button>}</Empty>}
            bulk={(sel) => <button className="btn xs" onClick={() => exportItems(sel, '资料库')}>导出 CSV</button>}
            toolbarRight={<button className="btn sm" onClick={() => exportItems(rows, '资料库')}>导出</button>} />
        </div>
      </div>
      <PageHelp title="基线资料库" guideAnchor="基线资料库">
        <ul><li>左侧选择来源，右侧是该来源建立基线时采集的页面、历史文章与公开文档；再次点击来源取消筛选。</li><li>来源上方显示该来源的基线小结。</li><li>点击一行查看正文、摘要与文件；文档可直接打开或在资源管理器中显示。</li></ul>
      </PageHelp>
    </div>
  );
}

function exportItems(rows: Item[], name: string) {
  downloadCsv(`${name}-${new Date().toISOString().slice(0, 10)}.csv`, ['标题', '类型', '来源', '主题', '命中词', '发布时间', '发现时间', '摘要', '网址'],
    rows.map((r) => [r.title, KIND_LABEL[r.kind] || r.kind, r.source_name, r.topic_name, r.matched_terms.join('、'), fmtTime(r.published_at), fmtTime(r.first_seen), r.summary, r.url]));
}

// ---------------------------------------------------------------- updates
export function UpdatesPage({ topicId, params = {} }: { topicId?: number; params?: Record<string, any> }) {
  const t = useTopic(topicId); const { refreshTopics } = useApp();
  const items = useList<Item>(`/api/items?scope=updates${topicId ? `&topicId=${topicId}` : ''}${params.runId ? `&runId=${params.runId}` : ''}`, [t?.update_count, t?.unread_count]);
  const listId = `updates-${topicId ?? 'all'}`;
  const open = useOpenItem(listId, topicId);
  const preset: Record<string, Filter> = {};
  if (params.unread) preset.read = { values: ['未读'] };
  if (params.sourceId) { const s = items.rows.find((r) => r.source_id === params.sourceId); if (s) preset.source_name = { values: [s.source_name] }; }
  if (params.day) preset.first_seen = { values: [params.day] };
  const presetKey = JSON.stringify(params) + (params.sourceId && !preset.source_name ? '-pending' : '');
  const mark = async (rows: Item[], read = true) => { await POST('/api/items/read', { ids: rows.map((r) => r.id), read }); items.load(); refreshTopics(); };
  return (
    <div className="page fill">
      <div className="page-head"><BackButton /><h1>{topicId ? '新动态' : '全部新动态'}</h1><span className="sub">{t?.name}{params.runId ? ` · 运行 #${params.runId}` : ''}</span></div>
      <DataTable id={listId} rows={items.rows} columns={itemCols(!topicId, true)} rowKey={(r) => r.id} onOpen={open} lastKey={lastViewed.get(listId)} selectable
        presetFilters={preset} presetKey={presetKey} rowClass={(r) => (r.read ? '' : 'unread')} defaultSort={{ key: 'first_seen', dir: 'desc' }}
        empty={<Empty icon="🆕" title="暂无新动态">每日定时检查或点击“立即检查”后，新文章、新文档与页面更新会出现在这里。</Empty>}
        bulk={(sel, clear) => <><button className="btn xs" onClick={() => { mark(sel); clear(); }}>标为已读</button><button className="btn xs" onClick={() => { mark(sel, false); clear(); }}>标为未读</button><button className="btn xs" onClick={() => exportItems(sel, '新动态')}>导出 CSV</button></>}
        toolbarRight={<><button className="btn sm" onClick={() => mark(items.rows.filter((r) => !r.read))} disabled={!items.rows.some((r) => !r.read)}>全部标为已读</button><button className="btn sm" onClick={() => exportItems(items.rows, '新动态')}>导出</button></>} />
      <PageHelp title="新动态" guideAnchor="新动态">
        <ul><li>每次检查发现的新文章、新文档、页面更新都在这里，含 AI 摘要与网页截图。</li><li>点击标题查看详情（自动标为已读），详情页可用 ← → 浏览上一条 / 下一条。</li><li>表头 ▾ 可按来源、命中词、日期等筛选；勾选多行可批量标记或导出。</li></ul>
      </PageHelp>
    </div>
  );
}

// ---------------------------------------------------------------- item detail
export function ItemDetail({ params }: { params: Record<string, any> }) {
  const { go, view, state, refreshTopics } = useApp();
  const [item, setItem] = useState<Item | null>(null); const [err, setErr] = useState('');
  const [zoom, setZoom] = useState(false);
  const list: number[] = params.list || [];
  const idx = list.indexOf(params.id);
  useEffect(() => { setItem(null); GET<Item>(`/api/items/${params.id}`).then((r) => { setItem(r); refreshTopics(); }).catch((e) => setErr(e.message)); }, [params.id]); // eslint-disable-line
  const keys = { ...DEFAULT_KEYS, ...(state?.settings.shortcuts || {}) };
  const step = (d: number) => { const n = list[idx + d]; if (n) go({ ...view, params: { ...params, id: n } }, { remember: false }); };
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if ((e.target as HTMLElement).closest('input,textarea,select')) return; if (e.key === keys.prevItem) step(-1); if (e.key === keys.nextItem) step(1); };
    document.addEventListener('keydown', h); return () => document.removeEventListener('keydown', h);
  });
  if (err) return <div className="page"><BackButton /><Empty title={err} /></div>;
  if (!item) return <div className="page"><div className="muted">正在加载…</div></div>;
  return (
    <div className="page">
      <div className="page-head">
        <BackButton />
        <span className="tag">{KIND_LABEL[item.kind] || item.kind}</span>
        <h1 style={{ whiteSpace: 'normal' }}>{item.title}</h1>
        <span className="spacer" />
        {list.length > 1 && <span className="row nowrap"><button className="btn sm" disabled={idx <= 0} onClick={() => step(-1)}>‹ 上一条</button><span className="muted small">{idx + 1} / {list.length}</span><button className="btn sm" disabled={idx >= list.length - 1} onClick={() => step(1)}>下一条 ›</button></span>}
      </div>
      <div className="row small muted" style={{ marginBottom: 10 }}>
        <span>来源：<a onClick={() => go({ name: 'library', topicId: item.topic_id, params: { sourceId: item.source_id } }, { remember: true })}>{item.source_name}</a></span>
        <span>· 主题：{item.topic_name}</span>
        {item.published_at && <span>· 发布：{fmtTime(item.published_at)}</span>}
        <span>· 发现：{fmtTime(item.first_seen)}</span>
        {item.size > 0 && <span>· {fmtSize(item.size)}</span>}
        {item.matched_terms.length > 0 && <span>· 命中：<Tags list={item.matched_terms} max={8} cls="t2" /></span>}
      </div>
      <div className="row" style={{ marginBottom: 12 }}>
        <a className="btn sm primary" href={item.url.replace(/#changed-\d+$/, '')} target="_blank" rel="noreferrer">↗ 打开原文</a>
        <FileButtons r={item} />
        {item.screenshot_path && <button className="btn xs" title="在资源管理器中显示截图" onClick={() => POST('/api/reveal', { path: item.screenshot_path })}>📂 截图位置</button>}
        {!item.is_baseline && <button className="btn xs ghost" onClick={async () => { await POST('/api/items/read', { ids: [item.id], read: false }); refreshTopics(); }}>标为未读</button>}
      </div>
      <div className="detail-grid">
        <div>
          <div className="card" style={{ marginBottom: 12 }}>
            <div className="row" style={{ marginBottom: 6 }}><b>摘要</b><span className="tag t4">{item.summary_engine === 'extract' ? '离线摘录' : item.summary_engine === 'diff' ? '新增内容' : item.summary_engine === 'mock' ? '模拟' : `AI · ${item.summary_engine}`}</span></div>
            <div className="pre">{item.summary || '（无）'}</div>
          </div>
          {item.diff_excerpt && <div className="card" style={{ marginBottom: 12 }}><b>新增内容</b><div className="pre small" style={{ marginTop: 6, maxHeight: 300, overflow: 'auto' }}>{item.diff_excerpt}</div></div>}
          <div className="card"><b>正文</b><div className="pre small" style={{ marginTop: 6, maxHeight: '60vh', overflow: 'auto' }}>{item.text || '（未提取到正文）'}</div></div>
        </div>
        <div>
          {item.screenshot_path ? (
            <div className="card"><div className="row" style={{ marginBottom: 6 }}><b>网页截图</b><span className="muted small">{fmtTime(item.first_seen)}</span><span className="grow" /><a className="btn xs" href={fileUrl(item.screenshot_path)} target="_blank" rel="noreferrer">原图</a></div>
              <img className="shot" src={fileUrl(item.screenshot_path)} alt="截图" onClick={() => setZoom(true)} /></div>
          ) : <div className="card muted">{item.is_baseline ? '基线内容不截图。' : item.kind === 'doc' ? '文档不截图，请直接打开文件。' : '无截图（截图功能关闭或不可用）。'}</div>}
        </div>
      </div>
      {zoom && item.screenshot_path && <div className="modal-back" onClick={() => setZoom(false)} style={{ overflow: 'auto', display: 'block' }}><img src={fileUrl(item.screenshot_path)} style={{ maxWidth: 'none', display: 'block', margin: '0 auto' }} alt="" /></div>}
      <PageHelp title="内容详情" guideAnchor="新动态">
        <ul><li><span className="kbd">{keys.prevItem}</span> / <span className="kbd">{keys.nextItem}</span> 上一条 / 下一条（按进入前列表的顺序）。</li><li>“← 返回”回到原列表，并高亮刚才查看的行。</li><li>点击截图放大，再次点击关闭。</li></ul>
      </PageHelp>
    </div>
  );
}
