// 新动态 (multi-level): 原始新动态信息汇总 (everything a check found) · AI 识别新动态 (judged per item: airports /
// airlines, their ICT, AI — strongly related only by default) · folders (收藏夹) items are filed into while reading.
// Every list is grouped by day (day list on the left).
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, Folder, GET, Item, POST } from '../api';
import { useApp, useEvent } from '../store';
import { DataTable, Col, Filter } from '../components/DataTable';
import { BackButton, Empty, PageHelp, Popover, Tags, usePopover } from '../components/ui';
import { KIND_LABEL, fmtTime, ls, downloadCsv } from '../lib/format';
import { useList, useTopic } from './TopicPages';

type Mode = 'raw' | 'ai' | 'folder';
const lastViewed = new Map<string, number>();
const LV: Record<string, string> = { strong: '强', weak: '弱', none: '无' };
export const LvBadge = ({ v, title }: { v?: string; title?: string }) => (v ? <span className={`lv lv-${v}`} title={title}>{LV[v] || v}</span> : <span className="muted small">—</span>);

// ---------------------------------------------------------------- days
const pad = (n: number) => String(n).padStart(2, '0');
export const dayOf = (iso?: string | null) => { if (!iso) return ''; const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const WEEK = '日一二三四五六';
function dayLabel(day: string) {
  const today = dayOf(new Date().toISOString()); const y = new Date(); y.setDate(y.getDate() - 1);
  const d = new Date(`${day}T00:00:00`);
  const rel = day === today ? '今天' : day === dayOf(y.toISOString()) ? '昨天' : '';
  return { main: `${rel ? `${rel} ` : ''}${day.slice(5)}`, sub: `${d.getFullYear() !== new Date().getFullYear() ? `${d.getFullYear()} ` : ''}周${WEEK[d.getDay()]}` };
}
function DayList({ rows, day, setDay, hot }: { rows: Item[]; day: string; setDay: (d: string) => void; hot?: (r: Item) => boolean }) {
  const days = useMemo(() => {
    const m = new Map<string, { n: number; unread: number; hot: number }>();
    for (const r of rows) { const k = dayOf(r.first_seen); const e = m.get(k) || { n: 0, unread: 0, hot: 0 }; e.n++; if (!r.read) e.unread++; if (hot?.(r)) e.hot++; m.set(k, e); }
    return [...m.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [rows, hot]);
  return (
    <div className="card day-list">
      <div className={`day-row ${!day ? 'on' : ''}`} onClick={() => setDay('')}><span className="grow"><b>全部日期</b></span><span className="cnt">{rows.length}</span></div>
      {days.map(([k, e]) => { const l = dayLabel(k); return (
        <div key={k} className={`day-row ${day === k ? 'on' : ''}`} onClick={() => setDay(day === k ? '' : k)} title={`${k}：${e.n} 条，未读 ${e.unread}`}>
          <span className="grow"><b>{l.main}</b> <span className="muted small">{l.sub}</span></span>
          {e.unread > 0 && <span className="badge" title="未读">{e.unread}</span>}
          <span className="cnt">{e.n}</span>
        </div>
      ); })}
      {!days.length && <div className="muted small" style={{ padding: 10 }}>暂无</div>}
    </div>
  );
}

// ---------------------------------------------------------------- folders (收藏)
/** Popover to file items into folders (several at once); a new folder can be created on the spot. */
export function CollectMenu({ items, anchor, onClose, onChanged }: { items: Item[]; anchor: HTMLElement | null; onClose: () => void; onChanged?: () => void }) {
  const { folders, refreshFolders, toast } = useApp();
  const [name, setName] = useState('');
  const has = (f: Folder) => items.filter((i) => i.folder_ids?.includes(f.id)).length;
  const toggle = async (f: Folder) => {
    const all = has(f) === items.length;
    await POST(`/api/folders/${f.id}/items`, { ids: items.map((i) => i.id), remove: all });
    for (const i of items) i.folder_ids = all ? i.folder_ids.filter((x) => x !== f.id) : [...new Set([...(i.folder_ids || []), f.id])];
    toast('success', `${all ? '已从' : '已收藏到'}“${f.name}”${all ? '移出' : ''} ${items.length} 条`, { category: '收藏' });
    onChanged?.();
  };
  const create = async () => {
    if (!name.trim()) return;
    try { const f = await POST<Folder>('/api/folders', { name: name.trim() }); setName(''); await refreshFolders(); await toggle(f); } catch (e: any) { toast('warn', e.message); }
  };
  if (!anchor) return null;
  return (
    <Popover anchor={anchor} onClose={onClose} width={250}>
      <div className="muted small" style={{ padding: '4px 10px' }}>收藏 {items.length} 条到：</div>
      {folders.map((f) => { const n = has(f); return (
        <div key={f.id} className="menu-item" onClick={() => toggle(f)}>
          <span style={{ width: 18, display: 'inline-block' }}>{n === items.length ? '☑' : n ? '▣' : '☐'}</span>{f.icon} {f.name}
        </div>
      ); })}
      <div className="row" style={{ padding: '6px 8px', gap: 4 }}>
        <input className="input sm grow" placeholder="新建文件夹，回车" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} />
        <button className="btn xs" onClick={create} disabled={!name.trim()}>＋</button>
      </div>
    </Popover>
  );
}
export function CollectButton({ items, onChanged, label, icon }: { items: Item[]; onChanged?: () => void; label?: string; icon?: boolean }) {
  const pop = usePopover(); const { folders } = useApp();
  const inAny = items.length === 1 && items[0].folder_ids?.length;
  return <>
    <button className={`${icon ? 'star-btn' : 'btn xs'} ${inAny ? 'on-star' : ''}`} onClick={(e) => { e.stopPropagation(); pop.open(e); }} title={inAny ? `已收藏：${folders.filter((f) => items[0].folder_ids.includes(f.id)).map((f) => f.name).join('、')}` : '收藏到文件夹'}>{inAny ? '★' : '☆'}{label ? ` ${label}` : ''}</button>
    <CollectMenu items={items} anchor={pop.anchor} onClose={pop.close} onChanged={onChanged} />
  </>;
}

// ---------------------------------------------------------------- the list
type AiFilter = { level: 'strong' | 'weak' | 'all' | 'pending'; ict: boolean; ai: boolean };
const passAi = (r: Item, f: AiFilter) => {
  if (f.level === 'pending') return r.ai_relevant === null;
  if (r.ai_relevant === null) return f.level === 'all';
  if (f.level === 'strong' && r.ai_relevant !== 1) return false;
  if (f.level === 'weak' && !(r.ai_aviation === 'strong' || r.ai_aviation === 'weak')) return false;
  if (f.ict && r.ai_ict !== 'strong') return false;
  if (f.ai && !(r.ai_ai === 'strong' || r.ai_ai === 'weak')) return false;
  return true;
};

function columns(mode: Mode, showTopic: boolean, reload: () => void): Col<Item>[] {
  const ai: Col<Item>[] = [
    { key: 'ai_aviation', title: '机场/航司', width: 96, value: (r) => LV[r.ai_aviation] || '未识别', render: (r) => <LvBadge v={r.ai_aviation} title="与机场或航空公司的相关程度" /> },
    { key: 'ai_ict', title: 'ICT', width: 60, value: (r) => LV[r.ai_ict] || '未识别', render: (r) => <LvBadge v={r.ai_ict} title="与机场 / 航司 ICT 的相关程度" /> },
    { key: 'ai_ai', title: 'AI', width: 56, value: (r) => LV[r.ai_ai] || '未识别', render: (r) => <LvBadge v={r.ai_ai} title="是否涉及人工智能" /> },
    { key: 'ai_score', title: '评分', width: 82, type: 'number', render: (r) => (r.ai_score == null ? '' : <b className={r.ai_score >= 70 ? 'score-hi' : ''}>{r.ai_score}</b>) },
    { key: 'ai_category', title: 'AI 分类', width: 110 },
    { key: 'ai_reason', title: 'AI 判断理由', width: 260, render: (r) => <div className="cell-2 small muted" title={r.ai_reason}>{r.ai_reason}</div> },
  ];
  return [
    { key: 'star', title: '★', width: 50, noFilter: true, value: (r) => (r.folder_ids?.length ? 1 : 0), render: (r) => <span onClick={(e) => e.stopPropagation()}><CollectButton icon items={[r]} onChanged={reload} /></span> },
    { key: 'read', title: '状态', width: 64, value: (r) => (r.read ? '已读' : '未读'), render: (r) => (r.read ? <span className="muted small">已读</span> : <span className="st st-run">未读</span>) },
    { key: 'title', title: '标题', width: mode === 'ai' ? 320 : 360, render: (r) => <div className="title-cell cell-2" title={r.title}>{r.title || r.url}</div> },
    ...(mode === 'ai' ? ai.slice(0, 4) : []),
    { key: 'kind', title: '类型', width: 70, value: (r) => KIND_LABEL[r.kind] || r.kind },
    { key: 'source_name', title: '来源', width: 150, render: (r) => <span className="cell-clip" style={{ display: 'block' }}>{r.source_name}</span> },
    ...(showTopic ? [{ key: 'topic_name', title: '主题', width: 130 } as Col<Item>] : []),
    ...(mode === 'ai' ? ai.slice(4) : []),
    { key: 'matched_terms', title: '命中词', width: 150, type: 'tags', render: (r) => <Tags list={r.matched_terms} max={3} cls="t2" />, hidden: mode === 'ai' },
    { key: 'first_seen', title: '发现时间', width: 130, type: 'date', render: (r) => fmtTime(r.first_seen) },
    { key: 'published_at', title: '发布时间', width: 130, type: 'date', render: (r) => fmtTime(r.published_at), hidden: true },
    { key: 'summary', title: '摘要', width: 300, render: (r) => <div className="cell-2 small muted">{r.summary}</div>, hidden: mode === 'ai' },
    ...(mode !== 'ai' ? [{ ...ai[0], hidden: mode === 'raw' }, { ...ai[1], hidden: true }, { ...ai[2], hidden: true }, { ...ai[3], hidden: true }] : []),
    { key: 'screenshot_path', title: '截图', width: 52, value: (r) => (r.screenshot_path ? '有' : ''), render: (r) => (r.screenshot_path ? '🖼' : '') },
    { key: 'url', title: '网址', width: 240, render: (r) => <span className="cell-clip small muted" style={{ display: 'block' }} title={r.url}>{r.url}</span>, hidden: true },
  ];
}

const exportItems = (rows: Item[], name: string) => downloadCsv(`${name}.csv`, ['标题', '类型', '来源', '主题', '机场/航司', 'ICT', 'AI', '评分', 'AI 分类', 'AI 理由', '命中词', '发现时间', '发布时间', '摘要', '网址'],
  rows.map((r) => [r.title, KIND_LABEL[r.kind] || r.kind, r.source_name, r.topic_name, LV[r.ai_aviation] || '', LV[r.ai_ict] || '', LV[r.ai_ai] || '', r.ai_score ?? '', r.ai_category, r.ai_reason, r.matched_terms.join('、'), r.first_seen, r.published_at || '', r.summary, r.url]));

function UpdatesView({ topicId, mode, folder, params = {} }: { topicId?: number; mode: Mode; folder?: Folder; params?: Record<string, any> }) {
  const t = useTopic(topicId); const { go, refreshTopics, toast, confirm } = useApp();
  const url = mode === 'folder' ? `/api/items?folderId=${folder?.id}${topicId ? `&topicId=${topicId}` : ''}` : `/api/items?scope=updates${topicId ? `&topicId=${topicId}` : ''}${params.runId ? `&runId=${params.runId}` : ''}`;
  const items = useList<Item>(url, [t?.update_count, t?.unread_count, t?.ai_relevant_count, folder?.id]);
  const listId = `updates-${mode}-${folder?.id ?? ''}-${topicId ?? 'all'}`;
  const [day, setDay] = useState<string>(params.day || '');
  const [f, setF] = useState<AiFilter>(() => ({ level: 'strong', ict: false, ai: false, ...ls.get('ai-filter', {}) }));
  useEffect(() => { ls.set('ai-filter', f); }, [f]);
  useEffect(() => { setDay(params.day || ''); }, [params.day]);
  const [job, setJob] = useState<any>(null); const [aiStatus, setAiStatus] = useState<{ ready: boolean; reason?: string } | null>(null);
  useEffect(() => { if (mode === 'ai') GET<{ job: any; status: any }>('/api/classify').then((r) => { setJob(r.job); setAiStatus(r.status); }); }, [mode]);
  useEvent('classify.progress', (p: any) => { setJob(p.status === 'running' ? p : null); if (p.status !== 'running') { items.load(); refreshTopics(); if (p.status === 'done') toast('success', `AI 识别完成：${p.ok} 条，强相关 ${p.relevant} 条${p.failed ? `，失败 ${p.failed}` : ''}`, { topicId, category: 'AI 识别' }); } });

  const byAi = mode === 'ai' ? items.rows.filter((r) => passAi(r, f)) : items.rows;
  const rows = day ? byAi.filter((r) => dayOf(r.first_seen) === day) : byAi;
  const hiddenN = mode === 'ai' ? items.rows.length - byAi.length : 0;
  const pending = items.rows.filter((r) => r.ai_relevant === null).length;
  const preset: Record<string, Filter> = {};
  if (params.unread) preset.read = { values: ['未读'] };
  if (params.sourceId) { const s = items.rows.find((r) => r.source_id === params.sourceId); if (s) preset.source_name = { values: [s.source_name] }; }
  const presetKey = JSON.stringify({ u: params.unread, s: params.sourceId }) + (params.sourceId && !preset.source_name ? '-pending' : '');
  const open = (r: Item, visible: Item[]) => { lastViewed.set(listId, r.id); go({ name: 'item', topicId: topicId ?? r.topic_id, params: { id: r.id, list: visible.map((x) => x.id).slice(0, 2000) } }, { remember: true }); };
  const mark = async (sel: Item[], read = true) => { await POST('/api/items/read', { ids: sel.map((r) => r.id), read }); items.load(); refreshTopics(); };
  const classify = async (body: Record<string, any>) => {
    try { const r = await POST<{ started: boolean; total: number }>('/api/classify', { topicId, ...body }); if (!r.started) toast('info', '没有需要识别的动态', { topicId }); }
    catch (e: any) { toast('warn', e.message, { topicId, category: 'AI 识别', target: { view: 'model' } }); }
  };
  const hot = useMemo(() => (mode === 'ai' ? (r: Item) => r.ai_relevant === 1 : undefined), [mode]);
  const title = mode === 'raw' ? '原始新动态信息汇总' : mode === 'ai' ? 'AI 识别新动态' : `${folder?.icon || '📁'} ${folder?.name || ''}`;

  return (
    <div className="page fill">
      <div className="page-head"><BackButton /><h1>{title}</h1><span className="sub">{t?.name || (topicId ? '' : '全部主题')}{params.runId ? ` · 运行 #${params.runId}` : ''}</span><span className="spacer" />
        {mode === 'ai' && (job ? <span className="row nowrap"><span className="ai-mini"><i style={{ width: `${(job.done / Math.max(1, job.total)) * 100}%` }} /></span><span className="small">AI 识别中 {job.done}/{job.total}</span><button className="btn xs" onClick={() => POST('/api/classify/cancel')}>中止</button></span>
          : aiStatus && !aiStatus.ready ? <span className="row nowrap"><span className="muted small">大模型未就绪：{aiStatus.reason}</span><button className="btn sm" onClick={() => go({ name: 'model' })}>去设置</button></span>
            : <><button className="btn sm" disabled={!pending} onClick={() => classify({})}>🤖 识别未判断的 {pending} 条</button><button className="btn sm ghost" onClick={async () => { if (await confirm(`重新识别${topicId ? '本主题' : '全部主题'}的全部 ${items.rows.length} 条新动态？\n每条都会调用一次大模型。`, { ok: '重新识别' })) classify({ force: true }); }}>全部重新识别</button></>)}
        {mode === 'folder' && folder && <FolderActions folder={folder} />}
      </div>
      {mode === 'ai' && (
        <div className="ai-filter">
          <span className="muted small">显示</span>
          <div className="seg">{([['strong', '强相关'], ['weak', '弱相关及以上'], ['all', '全部'], ['pending', `未识别${pending ? ` ${pending}` : ''}`]] as const).map(([k, l]) => <button key={k} className={f.level === k ? 'on' : ''} onClick={() => setF({ ...f, level: k })}>{l}</button>)}</div>
          {f.level !== 'pending' && <>
            <label className={`chip-toggle ${f.ict ? 'on' : ''}`}><input type="checkbox" checked={f.ict} onChange={(e) => setF({ ...f, ict: e.target.checked })} />ICT 强相关</label>
            <label className={`chip-toggle ${f.ai ? 'on' : ''}`}><input type="checkbox" checked={f.ai} onChange={(e) => setF({ ...f, ai: e.target.checked })} />涉及 AI</label>
          </>}
          {hiddenN > 0 && <span className="muted small">已隐藏 {hiddenN} 条{f.level === 'strong' ? '非强相关 / 未识别' : ''}的动态 · <a onClick={() => setF({ level: 'all', ict: false, ai: false })}>显示全部</a></span>}
        </div>
      )}
      <div className="updates-layout">
        <DayList rows={byAi} day={day} setDay={setDay} hot={hot} />
        <div className="updates-main">
          <DataTable id={listId} rows={rows} columns={columns(mode, !topicId, items.load)} rowKey={(r) => r.id} onOpen={open} lastKey={lastViewed.get(listId)} selectable
            presetFilters={preset} presetKey={presetKey} rowClass={(r) => (r.read ? '' : 'unread')} defaultSort={{ key: mode === 'ai' ? 'ai_score' : 'first_seen', dir: 'desc' }}
            empty={mode === 'folder' ? <Empty icon={folder?.icon || '📁'} title="文件夹里还没有动态">阅读时点 ☆ 把动态收藏到这里；列表中勾选多条后也可以“收藏到…”。</Empty>
              : mode === 'ai' && items.rows.length ? <Empty icon="🤖" title={f.level === 'pending' ? '没有未识别的动态' : '没有符合条件的动态'}>{pending ? `还有 ${pending} 条未识别，点右上角“识别未判断的 ${pending} 条”。` : '可切换为“全部”查看非强相关的动态。'}</Empty>
                : <Empty icon="🆕" title="暂无新动态">每日定时检查或点击“立即检查”后，新文章、新文档与页面更新会出现在这里。</Empty>}
            bulk={(sel, clear) => <>
              <CollectButton items={sel} label="收藏到…" onChanged={() => { items.load(); }} />
              <button className="btn xs" onClick={() => { mark(sel); clear(); }}>标为已读</button><button className="btn xs" onClick={() => { mark(sel, false); clear(); }}>标为未读</button>
              {mode !== 'raw' && !job && aiStatus?.ready !== false && <button className="btn xs" onClick={() => { classify({ ids: sel.map((r) => r.id), force: true }); clear(); }}>🤖 AI 识别所选</button>}
              {mode === 'folder' && folder && <button className="btn xs" onClick={async () => { await POST(`/api/folders/${folder.id}/items`, { ids: sel.map((r) => r.id), remove: true }); clear(); items.load(); }}>移出文件夹</button>}
              <button className="btn xs" onClick={() => exportItems(sel, title)}>导出 CSV</button>
            </>}
            toolbarRight={<><button className="btn sm" onClick={() => mark(rows.filter((r) => !r.read))} disabled={!rows.some((r) => !r.read)}>{day ? '本日' : '全部'}标为已读</button><button className="btn sm" onClick={() => exportItems(rows, title)}>导出</button></>} />
        </div>
      </div>
      <PageHelp title={title} guideAnchor="新动态">
        <ul>
          {mode === 'raw' && <li>每次检查发现的新文章、新文档、页面更新都在这里（未经 AI 过滤），含摘要与网页截图。</li>}
          {mode === 'ai' && <>
            <li>每条新动态单独发给大模型判断：与<b>机场 / 航司</b>是否强相关、与机场航司的 <b>ICT</b> 是否强相关、是否涉及 <b>AI</b>，并给出评分、分类和理由。每次检查后自动识别新发现的动态。</li>
            <li>默认只显示<b>强相关</b>（内容主体是机场或航司）；可切换“弱相关及以上 / 全部 / 未识别”，并叠加“ICT 强相关”“涉及 AI”。</li>
            <li>“识别未判断的 N 条”补识别旧动态；勾选后“🤖 AI 识别所选”重新判断；大模型未配置时点“去设置”。</li>
          </>}
          {mode === 'folder' && <li>阅读时收藏到这里的动态。勾选后可“移出文件夹”；文件夹可重命名或删除（删除不影响动态本身）。</li>}
          <li>左侧按<b>天</b>归类（按发现日期），点日期只看当天；红色数字为当天未读。</li>
          <li>点 ☆ 收藏到文件夹（可同时放进多个，可当场新建）；勾选多行可批量收藏、标记已读、导出。</li>
          <li>点击标题查看详情（自动标为已读），详情页用 ← → 浏览上一条 / 下一条。</li>
        </ul>
      </PageHelp>
    </div>
  );
}

function FolderActions({ folder }: { folder: Folder }) {
  const { prompt, confirm, refreshFolders, go, toast } = useApp();
  return <>
    <button className="btn sm" onClick={async () => { const n = await prompt('文件夹名称', folder.name); if (n && n !== folder.name) { try { await api('PATCH', `/api/folders/${folder.id}`, { name: n }); refreshFolders(); } catch (e: any) { toast('warn', e.message); } } }}>✎ 重命名</button>
    <button className="btn sm ghost" onClick={async () => { if (await confirm(`删除文件夹“${folder.name}”？\n其中的动态不会被删除，只是不再归入这个文件夹。`, { ok: '删除', danger: true })) { await api('DELETE', `/api/folders/${folder.id}`); await refreshFolders(); go({ name: 'dashboard' }); } }}>🗑 删除文件夹</button>
  </>;
}

export const RawUpdatesPage = (p: { topicId?: number; params?: Record<string, any> }) => <UpdatesView mode="raw" {...p} />;
export const AiUpdatesPage = (p: { topicId?: number; params?: Record<string, any> }) => <UpdatesView mode="ai" {...p} />;
export function FolderPage({ topicId, params = {} }: { topicId?: number; params?: Record<string, any> }) {
  const { folders } = useApp();
  const folder = folders.find((f) => f.id === Number(params.folderId));
  if (!folder) return <div className="page"><BackButton /><Empty icon="📁" title="文件夹不存在或已删除" /></div>;
  return <UpdatesView key={folder.id} mode="folder" folder={folder} topicId={topicId} params={params} />;
}

/** New-folder action for menus. */
export function useNewFolder() {
  const { prompt, refreshFolders, toast, go } = useApp();
  return async (topicId?: number) => {
    const n = await prompt('新建文件夹（阅读时可把动态收藏进来）'); if (!n) return;
    try { const f = await POST<Folder>('/api/folders', { name: n }); await refreshFolders(); go({ name: 'folder', topicId, params: { folderId: f.id } }); } catch (e: any) { toast('warn', e.message); }
  };
}
export const useFolderCounts = (topicId?: number, ...deps: unknown[]) => {
  const [m, setM] = useState<Record<number, number>>({});
  const t = useRef(0);
  useEffect(() => { const my = ++t.current; GET<Folder[]>(`/api/folders${topicId ? `?topicId=${topicId}` : ''}`).then((r) => { if (my === t.current) setM(Object.fromEntries(r.map((f) => [f.id, f.count || 0]))); }).catch(() => {}); }, [topicId, ...deps]); // eslint-disable-line
  return m;
};
