import React, { useEffect, useMemo, useState } from 'react';
import { api, fmtTime, on, setBusyTab } from '../api';
import { useApp } from '../ctx';
import DataTable from './DataTable';
import CraftPanel from './CraftPanel';
import EtaLine from './Eta';
import { StatCards } from './DrillDialog';
import { useSnapshot } from '../useSnapshot';
import RefreshBar from './RefreshBar';
import { usePageData } from '../usePageData';
import { WaitBtn, WaitTip, firstWait, jobWait, pending, useJobs, usePending } from '../waits';
import { CopyBtn, RunCtl, activeMs, selIn } from '../copy';
import { LastBar, findLast } from '../lastrun';

const TABS = [['ingest', '⚗ 炼丹'], ['explore', '🧭 探索'], ['browse', '📖 浏览'], ['craft', '✍ 写作经验'], ['records', '📚 炼化记录'], ['lint', '🩺 体检'], ['log', '📜 日志'], ['schema', '📐 规则']];
const NO_ROWS = [];
const TYPE_LABEL = { source: '资料', concept: '概念', tag: '标签', topic: '分类', query: '问答', index: '总目录', log: '日志', schema: '规则' };
const LINT_LABEL = { removed: '已移出资料库', stale: '资料已更新', missing: '未炼化', broken: '断开的链接', orphan: '孤立页面', weak: '单一来源概念' };
const FIXABLE = { stale: '重新炼化', missing: '炼化', removed: '删除资料页', broken: '重建页面', orphan: '重建页面' };
const OP_LABEL = { ingest: '炼丹', query: '问答', lint: '体检', fix: '修复', schema: '规则', rebuild: '重建' };
// v3.34：状态还没到时先用它显示框架（按钮、页签、固定文字），数字显示“…”
const NO_STATE = { loading: true, counts: {}, config: { scopes: [], useAi: false }, ai: { ok: true }, aiOn: null, job: null, queue: null, feed: [], lastIngest: null };
// 会话内记住页签、正在看的页面与浏览历史、最近一次问答 / 体检
const MEMO = { tab: 'ingest', slug: 'index', hist: [], typeFilter: '', ask: null, lint: null, q: '' };

/** 极简 Markdown 渲染：标题、列表、引用、段落、`代码`、**加粗**、[[页面|标题]] 链接（点击在 Wiki 内跳转） */
// v3.23：很长的页面（如上万份资料的总目录）先显示前 MD_STEP 行，“显示更多”再追加，避免一次渲染几万个元素
const MD_STEP = 1500;
export function Md({ text, onLink }) {
  const [limit, setLimit] = useState(MD_STEP);
  useEffect(() => { setLimit(MD_STEP); }, [text]);
  const body = String(text || '');
  const fm = body.match(/^---\n([\s\S]*?)\n---\n/);
  const rest = fm ? body.slice(fm[0].length) : body;
  const inline = (s, k) => {
    const out = [];
    const re = /\[\[([^\]|]+)(?:\|([^\]]*))?\]\]|`([^`]+)`|\*\*([^*]+)\*\*/g;
    let last = 0, m, i = 0;
    while ((m = re.exec(s))) {
      if (m.index > last) out.push(s.slice(last, m.index));
      if (m[1]) { const target = m[1]; out.push(<span key={`${k}-${i++}`} className="link wiki-link" onClick={() => onLink(target)}>{m[2] || m[1]}</span>); }
      else if (m[3]) out.push(<code key={`${k}-${i++}`}>{m[3]}</code>);
      else out.push(<b key={`${k}-${i++}`}>{m[4]}</b>);
      last = re.lastIndex;
    }
    if (last < s.length) out.push(s.slice(last));
    return out;
  };
  const blocks = [];
  let list = null;
  const flush = () => { if (list) { blocks.push(<ul key={`ul-${blocks.length}`}>{list}</ul>); list = null; } };
  const allLines = rest.split('\n');
  const more = Math.max(0, allLines.length - limit);
  allLines.slice(0, limit).forEach((line, n) => {
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) { flush(); const H = `h${Math.min(4, h[1].length + 1)}`; blocks.push(<H key={n}>{inline(h[2], n)}</H>); return; }
    const li = line.match(/^\s*[-*]\s+(.*)$/);
    if (li) { (list = list || []).push(<li key={n}>{inline(li[1], n)}</li>); return; }
    flush();
    if (/^>\s?/.test(line)) { blocks.push(<blockquote key={n}>{inline(line.replace(/^>\s?/, ''), n)}</blockquote>); return; }
    if (line.trim()) blocks.push(<p key={n}>{inline(line, n)}</p>);
  });
  flush();
  return (
    <div className="wiki-md">
      {fm && <div className="wiki-fm">{fm[1].split('\n').map((l) => { const i = l.indexOf(':'); return <span key={l}><b>{l.slice(0, i)}</b> {l.slice(i + 1)}</span>; })}</div>}
      {blocks}
      {more > 0 && <div className="md-more"><button className="btn small" onClick={() => setLimit((x) => x + MD_STEP * 4)}>显示更多（还有 {more} 行）</button> <button className="btn small ghost" onClick={() => setLimit(allLines.length)}>全部显示</button></div>}
    </div>
  );
}

/**
 * 智能模块 → LLMWiki 炼丹（v3.13）：把资料库中已解析的文档“炼”成持续维护的 Markdown 知识库
 * （LLM Wiki 模式：原始资料只读 → Wiki 页面 → 规则 schema）。炼丹 = 增量吸收资料；浏览 = 页面与链接；
 * 问答 = 先读总目录挑页面再作答，可存为页面；体检 = 过期 / 未炼化 / 断链 / 孤立页面与修复；日志；规则。
 */
export default function LlmWikiView() {
  const app = useApp();
  const [tab, setTabState] = useState(MEMO.tab);
  setBusyTab(tab); // 加载提示只在这个页签显示
  const setTab = (t) => { MEMO.tab = t; setTabState(t); };
  const sd = usePageData('wiki.state', () => api.wikiState(), { light: true, keep: (s) => s && ({ ...s, job: null, feed: [] }), onError: (e) => app.toast(e.message, 'error') });
  const st = sd.data || NO_STATE, setSt = sd.setData;
  const refresh = () => sd.reload();
  useEffect(() => on('wiki', setSt), []);
  const [slug, setSlug] = useState(MEMO.slug);
  const open = (s, push = true) => { if (push && slug && slug !== s) MEMO.hist = [...MEMO.hist, slug].slice(-50); MEMO.slug = s; setSlug(s); setTab('browse'); };
  const [typeFilter, setTypeFilterState] = useState(MEMO.typeFilter);
  const browseType = (t) => { MEMO.typeFilter = t; setTypeFilterState(t); setTab('browse'); };
  // 从文件详情“📖 Wiki”跳转（v3.14）：view.slug
  const sent = app.view && app.view.type === 'llmwiki' ? app.view.slug : null;
  useEffect(() => { if (sent) open(sent); }, [sent, app.view && app.view.at]); // eslint-disable-line react-hooks/exhaustive-deps
  const sentTab = app.view && app.view.type === 'llmwiki' ? app.view.tab : null;
  useEffect(() => { if (sentTab) setTab(sentTab === 'ask' ? 'ingest' : sentTab); }, [sentTab, app.view]);
  useEffect(() => { if (!TABS.some(([k]) => k === tab)) setTab('ingest'); }, []);
  // v3.22：问答移到“LLMWiki 问答与工作”
  const askNow = (q) => app.go({ type: 'wikichat', mode: 'ask', ask: q, askAt: Date.now() });
  const job = st.job;
  // 炼丹、体检、修复读写同一批页面：一个没做完时另一个不能开始（v3.39）
  const live = useJobs();
  const fixing = usePending('wiki.fix');
  const linting = live.find((x) => x.kind === 'wikiLint');
  const counting = usePending('wiki.cfg');
  const wait = firstWait([job && { text: job.cancelling ? '正在中止炼丹' : job.label || '正在炼丹', done: job.done, total: job.total, paused: !!live.find((x) => x.kind === 'wikiIngest' && x.status === 'paused') }, fixing, linting && jobWait(linting, '正在体检')]);
  return (
    <div className="view">
      <div className="view-head">
        <div className="vh-title">⚗ LLMWiki 炼丹</div>
        {st.aiOn !== null && <span className={`tag ${st.aiOn ? 'ok' : ''}`}>{st.aiOn ? `大模型：${st.ai.model}` : '离线提取'}</span>}
        <div className="spacer" />
        {job && <span className="wiki-job"><b>{job.label}</b> {job.done}/{job.total} <EtaLine eta={job.eta} compact /></span>}
        <button className="btn ghost" onClick={() => api.wikiOpenDir()}>📂 打开 Wiki 目录</button>
        <RefreshBar />
      </div>
      <div className="tabs">{TABS.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}{k === 'lint' && MEMO.lint && MEMO.lint.issues.filter((i) => i.level === 'warn').length ? <span className="badge">{MEMO.lint.issues.filter((i) => i.level === 'warn').length}</span> : null}</button>)}</div>
      <div className="tab-body pad flex-col wiki-body">
        {tab === 'ingest' && <IngestPanel st={st} wait={firstWait([wait, counting, st.counts.pending == null && sd.busy && { text: '正在统计待炼化资料' }])} onBrowse={browseType} onOpen={open} refresh={refresh} />}
        {tab === 'browse' && <BrowsePanel job={!!job} slug={slug} onOpen={open} typeFilter={typeFilter} setTypeFilter={(t) => { MEMO.typeFilter = t; setTypeFilterState(t); }} onBack={() => { const h = MEMO.hist; if (h.length) { const s = h[h.length - 1]; MEMO.hist = h.slice(0, -1); open(s, false); } }} canBack={MEMO.hist.length > 0} />}
        {tab === 'explore' && <ExplorePanel onOpen={open} onAsk={askNow} onIngest={() => setTab('ingest')} />}
        {tab === 'lint' && <LintPanel onOpen={open} wait={wait} />}
        {tab === 'craft' && <CraftPanel wait={wait} onIngest={() => setTab('ingest')} />}
        {tab === 'records' && <RecordsPanel onOpen={open} />}
        {tab === 'log' && <LogPanel onOpen={open} />}
        {tab === 'schema' && <SchemaPanel />}
      </div>
    </div>
  );
}

function IngestPanel({ st, wait, onBrowse, onOpen, refresh }) {
  const app = useApp();
  const tasks = (app.tasks || []).filter((t) => !t.parent_id && (t.parsed || t.duplicate || t.finished_at));
  const c = st.counts;
  const scopes = new Set(st.config.scopes || []);
  const setCfg = (p) => pending('wiki.cfg', '正在统计待炼化资料', () => api.wikiSetConfig(p).then(refresh)).catch((e) => app.toast(e.message, 'error'));
  const start = (force) => {
    if (force && !confirm(`全部重新炼化 ${c.candidates} 份资料？\n\n已有的资料页、概念页会按当前规则重新生成（问答页保留）。`)) return;
    api.wikiIngest({ force }).then((s) => { app.toast(`开始炼丹：${force ? c.candidates : c.pending} 份资料`, 'info', { cat: 'LLMWiki' }); refresh(s); }).catch((e) => app.toast(e.message, 'error'));
  };
  const cards = [
    ['资料页', c.sources, () => onBrowse('source')],
    ['概念页', c.concepts, () => onBrowse('concept')],
    ['标签页', c.tags, () => onBrowse('tag')],
    ['分类页', c.topics, () => onBrowse('topic')],
    ['问答页', c.queries, () => onBrowse('query')],
    ['待炼化', c.pending, c.pending ? () => app.drill({ key: 'wiki-pending', title: 'LLMWiki · 待炼化的资料', load: () => api.wikiPendingFiles() }) : null],
  ];
  return (
    <div className="wiki-ingest">
      <StatCards cards={cards.map(([k, v, f]) => [k, v == null ? '…' : v, v == null ? null : f])} onDrill={(k, f) => f()} />
      <div className="fu-form">
        <div className="row"><label>范围</label>
          <label className="chk"><input type="radio" checked={!scopes.size} onChange={() => setCfg({ scopes: [] })} /> 所有资料库</label>
          {tasks.map((t) => <label key={t.id} className="chk"><input type="checkbox" checked={scopes.has(t.id)} onChange={(e) => { const n = new Set(scopes); if (e.target.checked) n.add(t.id); else n.delete(t.id); setCfg({ scopes: [...n] }); }} /> {t.name || t.dir}</label>)}
        </div>
        <div className="row"><label>方式</label>
          <div className="seg">
            <button className={!st.config.useAi ? 'on' : ''} onClick={() => setCfg({ useAi: false })}>离线提取</button>
            <button className={st.config.useAi ? 'on' : ''} disabled={!st.ai.ok} onClick={() => setCfg({ useAi: true })}>大模型炼化</button>
          </div>
          {!st.ai.ok && <button className="btn ghost small" onClick={() => app.go({ type: 'settings', focus: 'agent' })}>⚙ PPT_Agent 设置</button>}
        </div>
        <div className="row"><label />
          {st.job ? <button className="btn danger-outline" disabled={st.job.cancelling} onClick={() => api.wikiCancel().then(refresh)}>{st.job.cancelling ? '正在中止…' : '⏹ 中止'}</button>
            : <>
              <button className="btn primary" disabled={!!wait || !c.pending} onClick={() => start(false)}>⚗ 开始炼丹（{c.pending == null ? '…' : c.pending}）</button>
              <button className="btn" disabled={!!wait || !c.candidates} onClick={() => start(true)}>↻ 全部重新炼化</button>
              <button className="btn ghost" onClick={() => onOpen('index')}>📖 总目录</button>
              <WaitTip w={wait} />
            </>}
          {st.lastIngest && <span className="muted small">上次炼丹 {fmtTime(st.lastIngest)}</span>}
        </div>
        {st.job && (
          <div className="row"><label />
            <div className="progress grow"><div style={{ width: `${st.job.total ? (st.job.done / st.job.total) * 100 : 0}%` }} /></div>
            <span className="small">{st.job.label} {st.job.done}/{st.job.total}</span>
            <EtaLine eta={st.job.eta} unit="份" />
          </div>
        )}
      </div>
      <QueuePanel queue={st.queue} wait={wait} refresh={refresh} />
      <IngestFeed feed={st.feed || []} job={st.job} onOpen={onOpen} />
    </div>
  );
}

function BrowsePanel({ job, slug, onOpen, typeFilter, setTypeFilter, onBack, canBack }) {
  // 页面清单要读取全部 Wiki 页面文件（资料多时要几秒）：先显示上次保存的，有变化显示“有更新”（v3.34）
  const pagesD = usePageData('wiki.pages', () => api.wikiPages(), { ver: 'wiki', enabled: !job });
  const pages = pagesD.data || NO_ROWS;
  const pageD = usePageData(`wiki.page.${slug}`, () => api.wikiPage(slug), { ver: 'wiki' });
  const page = pageD.data;
  const rows = useMemo(() => (typeFilter ? pages.filter((p) => p.type === typeFilter) : pages), [pages, typeFilter]);
  const cols = [
    { key: 'title', label: '页面', render: (p) => <span className="link" onClick={() => onOpen(p.slug)}>{p.title}</span> },
    { key: 'type', label: '类型', className: 'nowrap', sort: (p) => p.type, filterValue: (p) => TYPE_LABEL[p.type] || p.type, render: (p) => <span className={`tag wiki-${p.type}`}>{TYPE_LABEL[p.type] || p.type}</span> },
    { key: 'sources', label: '资料数', type: 'number' },
    { key: 'inbound', label: '被链接', type: 'number' },
    { key: 'links', label: '链接', type: 'number' },
    { key: 'mtime', label: '更新时间', type: 'date', render: (p) => fmtTime(p.mtime) },
  ];
  return (
    <div className="wiki-browse">
      <div className="wiki-list">
        <div className="seg wiki-types">
          <button className={!typeFilter ? 'on' : ''} onClick={() => setTypeFilter('')}>全部</button>
          {['source', 'concept', 'topic', 'tag', 'query'].map((t) => <button key={t} className={typeFilter === t ? 'on' : ''} onClick={() => setTypeFilter(t)}>{TYPE_LABEL[t]}</button>)}
        </div>
        <DataTable id="wikiPages" columns={cols} rows={rows} rowKey={(p) => p.slug} onRowClick={(p) => onOpen(p.slug)} empty={pagesD.at ? '还没有页面：先在“炼丹”页签开始炼丹' : job ? '炼丹结束后显示' : '正在读取…'} />
      </div>
      <div className="wiki-page">
        <div className="wiki-page-bar">
          <button className="btn small ghost" disabled={!canBack} onClick={onBack}>← 返回</button>
          <button className="btn small ghost" onClick={() => onOpen('index')}>📖 总目录</button>
          <span className="muted small grow" title={page && page.path}>{slug}</span>
          {page && <button className="btn tiny ghost" title="在资源管理器中显示" onClick={() => api.showItem(page.path)}>📂</button>}
          {page && <button className="btn tiny" onClick={() => api.openPath(page.path)}>打开</button>}
        </div>
        {page ? (
          <div className="wiki-page-body">
            <Md text={page.text} onLink={(s) => onOpen(s)} />
            <SourceFileBar text={page.text} />
            {page.backlinks.length > 0 && <div className="wiki-back"><h4>反向链接（{page.backlinks.length}）</h4>{page.backlinks.map((b) => <span key={b.slug} className="link wiki-link" onClick={() => onOpen(b.slug)}>{b.title}</span>)}</div>}
          </div>
        ) : <div className="empty-tip">{pageD.at ? '页面不存在' : '正在打开…'}</div>}
      </div>
    </div>
  );
}

/** 资料页：原始文件的 📂 / 打开（在应用中打开解析结果） */
function SourceFileBar({ text }) {
  const app = useApp();
  const fm = (String(text).match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
  const file = (fm.match(/^file: (.*)$/m) || [])[1];
  const id = Number((fm.match(/^file_id: (.*)$/m) || [])[1]);
  if (!file) return null;
  return (
    <div className="wiki-src">
      <span className="muted small">原始资料</span>
      <button className="btn tiny ghost" title="在资源管理器中显示" onClick={() => api.showItem(file)}>📂</button>
      <button className="btn tiny" onClick={() => api.openPath(file)}>打开原文件</button>
      {id ? <button className="btn tiny" onClick={() => app.openFile(id)}>查看解析结果</button> : null}
    </div>
  );
}

/** 上一个问题没答完时的等待项（v3.39） */
const askWait = (a) => a && { text: a.cancelling ? '正在中止上一个问题' : '上一个问题还在回答', paused: a.paused && !a.pausing };
/** 正在回答的问题（探索页的提问按钮用） */
function useAsking() {
  const [a, setA] = useState(null);
  useEffect(() => { api.wikiAskState().then(setA).catch(() => {}); return on('wikiAsk', (e) => setA(e.ask)); }, []);
  return a;
}
const ASK_MEMO = { threadId: null, filter: 'all', q: '' };

/** 左侧“新的提问 / 历史 / 归档”栏可折叠（v3.24），按 key 记住 */
export function useSideFold(key) {
  const k = `ppta.qaFold.${key}`;
  const [off, setOff] = useState(() => { try { return localStorage.getItem(k) === '1'; } catch { return false; } });
  const set = (v) => { setOff(v); try { localStorage.setItem(k, v ? '1' : '0'); } catch { /* ignore */ } };
  return [off, set];
}
/** 折叠后的窄条：展开、新建，以及可直接切到的筛选 */
export function FoldedSide({ onExpand, onNew, newLabel, items = [] }) {
  return (
    <aside className="qa-side folded">
      <button className="icon-btn" title="展开" onClick={onExpand}>»</button>
      <button className="icon-btn qa-fold-new" title={newLabel} onClick={onNew}>＋</button>
      {items.map(([icon, label, fn]) => <button key={label} className="icon-btn" title={label} onClick={() => { fn(); onExpand(); }}>{icon}</button>)}
    </aside>
  );
}
const dayLabel = (t) => { const d = new Date(t), n = new Date(); const k = (x) => x.toDateString(); if (k(d) === k(n)) return '今天'; const y = new Date(n); y.setDate(n.getDate() - 1); if (k(d) === k(y)) return '昨天'; if (n - d < 7 * 864e5) return '最近 7 天'; return '更早'; };
/**
 * 问答（v3.16 重新设计）：左侧“历史 / 归档”会话列表（搜索、按日期分组、归档 / 删除），右侧对话区（问题气泡、答案卡片、
 * 引用页面、追问），底部输入框（Enter 发送、Shift + Enter 换行）；归档 = 把整个会话写成 Wiki 问答页。
 */
export function AskPanel({ onOpen, projectId = 1, projects = [], autoAsk = null, onChanged = () => {} }) {
  const app = useApp();
  const [filter, setFilterS] = useState(ASK_MEMO.filter);
  const [fold, setFold] = useSideFold('ask');
  const [kw, setKw] = useState(ASK_MEMO.q);
  const [tid, setTidS] = useState(ASK_MEMO.threadId);
  const [thread, setThread] = useState(null);
  const [input, setInput] = useState('');
  // 正在回答的问题（v3.37）：状态在主进程，切走再回来仍能看到并暂停 / 继续 / 中止
  const [asking, setAsking] = useState(null);
  const [now, setNow] = useState(Date.now());
  const bodyRef = React.useRef(null);
  const tidRef = React.useRef(ASK_MEMO.threadId);
  const setTid = (x) => { ASK_MEMO.threadId = x; tidRef.current = x; setTidS(x); };
  const td = usePageData(`ask.threads.${projectId}.${filter === 'archived' ? 'a' : ''}.${kw}`, () => api.wikiThreads({ archived: filter === 'archived' ? true : null, q: kw, projectId }), { light: true, persist: !kw });
  const sentAsk = app.view && app.view.type === 'wikichat' ? app.view : {}; // 全局搜索定位到某个会话（v3.39）
  useEffect(() => { if (sentAsk.threadId) setTid(sentAsk.threadId); }, [sentAsk.threadId, sentAsk.at]); // eslint-disable-line react-hooks/exhaustive-deps
  const threads = td.data || NO_ROWS;
  const loadThreads = () => td.reload();
  const loadThread = (id) => (id ? api.wikiThread(id).then((t) => { setThread(t); if (!t) setTid(null); }) : Promise.resolve(setThread(null)));
  // 切换项目：当前会话不属于该项目时回到新的提问
  useEffect(() => { if (thread && (thread.project_id || 1) !== projectId) { setTid(null); setThread(null); } }, [projectId]);
  useEffect(() => { loadThread(tid); }, [tid]);
  const suggest = usePageData('ask.suggest', () => api.snap('wikiExplore', {}, 'get').then((r) => (r.data && r.data.questions) || []), { ver: 'wiki' }).data || NO_ROWS;
  const busy = !!asking;
  const askHere = asking && (asking.threadId || null) === (tid || null);
  useEffect(() => { const b = bodyRef.current; if (b && !selIn(b)) b.scrollTop = b.scrollHeight; }, [thread, askHere]);
  useEffect(() => { if (!busy) return undefined; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [busy]);
  const askedAt = React.useRef(null); // 提问时所在的会话：回答好时仍在这里才跳转
  useEffect(() => {
    api.wikiAskState().then((a) => { if (a) { setAsking(a); askedAt.current = a.threadId || null; } }).catch(() => {});
    return on('wikiAsk', (e) => {
      setAsking(e.ask);
      if (e.ask) { askedAt.current = e.ask.threadId || null; return; }
      const d = e.done || {};
      if (d.cancelled || d.error) { setInput((x) => x || d.q || ''); if (d.error) app.toast(d.error, 'error', { cat: 'LLMWiki' }); return; }
      if ((tidRef.current || null) === askedAt.current) { setTid(d.threadId); loadThread(d.threadId); } else app.toast(`已回答：${String(d.q).slice(0, 40)}`, 'info', { cat: 'LLMWiki' });
      td.reload(); onChangedRef.current();
    });
  }, []);
  const onChangedRef = React.useRef(onChanged); onChangedRef.current = onChanged;
  const [last, setLastS] = useState(ASK_MEMO.last || null); // 相同问题显示的上次回答：{ threadId, q, at, changed }
  const setLast = (x) => { ASK_MEMO.last = x; setLastS(x); };
  const ask = async (text, newThread = false, force = false) => {
    const q = String(text || '').trim();
    if (!q) return;
    if (busy) { app.toast('上一个问题还在回答，请等待完成或先中止', 'warn', { cat: 'LLMWiki' }); return; }
    if (!force && (newThread || !tid)) {
      const l = await findLast('ask', { q, projectId });
      if (l) { setLast({ threadId: l.data.threadId, q, at: l.at, changed: l.changed }); setTid(l.data.threadId); setInput(''); return; }
    }
    if (newThread) { setTid(null); setThread(null); }
    const threadId = newThread ? null : tid;
    setAsking({ q, threadId, started: Date.now(), step: '查阅 Wiki' }); setInput('');
    // 结果（完成 / 中止 / 失败）由上面的 wikiAsk 事件处理
    try { await api.wikiQuery(q, { threadId, projectId }); } catch (e) { api.wikiAskState().then((a) => { setAsking(a); if (a) { setInput((x) => x || q); app.toast(e.message, 'error', { cat: 'LLMWiki' }); } }).catch(() => setAsking(null)); }
  };
  useEffect(() => { if (autoAsk) ask(autoAsk, true); }, [autoAsk]);
  const archive = async (id, on) => {
    try { const t = await api.wikiArchive(id, on); app.toast(on ? '已归档到 Wiki（问答页）' : '已取消归档', 'info', { cat: 'LLMWiki' }); if (tid === id) setThread(t); loadThreads(); } catch (e) { app.toast(e.message, 'error'); }
  };
  const remove = async (id) => { if (!confirm('把这个会话移到回收站？已归档的 Wiki 问答页一并移入，可在回收站还原。')) return; await api.wikiDeleteThreads([id]); if (tid === id) { setTid(null); setThread(null); } loadThreads(); onChanged(); };
  const [moving, setMoving] = useState(null);
  const move = async (id, pid) => { setMoving(null); try { await api.wikiMoveToProject({ threads: [id], projectId: pid }); app.toast(`已移到项目“${(projects.find((p) => p.id === pid) || {}).name || ''}”`, 'info', { cat: 'LLMWiki' }); if (tid === id) { setTid(null); setThread(null); } loadThreads(); onChanged(); } catch (e) { app.toast(e.message, 'error'); } };
  const groups = [];
  for (const t of threads) { const g = dayLabel(t.last); if (!groups.length || groups[groups.length - 1][0] !== g) groups.push([g, []]); groups[groups.length - 1][1].push(t); }
  return (
    <div className={`qa${fold ? ' side-off' : ''}`}>
      {fold ? <FoldedSide newLabel="新的提问" onExpand={() => setFold(false)} onNew={() => { setTid(null); setThread(null); }} items={[['🕘', '历史', () => { ASK_MEMO.filter = 'all'; setFilterS('all'); }], ['📦', '归档', () => { ASK_MEMO.filter = 'archived'; setFilterS('archived'); }]]} /> : (
      <aside className="qa-side">
        <div className="qa-new-row"><button className="btn primary qa-new" onClick={() => { setTid(null); setThread(null); }}>＋ 新的提问</button><button className="icon-btn" title="收起" onClick={() => setFold(true)}>«</button></div>
        <input className="input" placeholder="🔎 搜索历史问答" value={kw} onChange={(e) => { ASK_MEMO.q = e.target.value; setKw(e.target.value); }} />
        <div className="seg qa-filter">{[['all', '🕘 历史'], ['archived', '📦 归档']].map(([k, l]) => <button key={k} className={filter === k ? 'on' : ''} onClick={() => { ASK_MEMO.filter = k; setFilterS(k); }}>{l}</button>)}</div>
        <div className="qa-list">
          {!threads.length && <div className="muted small qa-empty">{filter === 'archived' ? '还没有归档的问答' : '还没有提问过'}</div>}
          {groups.map(([g, list]) => (
            <div key={g}>
              <div className="qa-group">{g}</div>
              {list.map((t) => (
                <div key={t.id} className={`qa-item ${t.id === tid ? 'on' : ''}`} onClick={() => setTid(t.id)}>
                  <div className="qa-item-t">{t.archived ? <span title="已归档">📦 </span> : null}{t.title}</div>
                  <div className="qa-item-m muted small">{t.turns > 1 ? `${t.turns} 轮 · ` : ''}{fmtTime(t.last)}</div>
                  <div className="qa-item-ops">
                    <button className="icon-btn" title={t.archived ? '取消归档' : '归档到 Wiki'} onClick={(e) => { e.stopPropagation(); archive(t.id, !t.archived); }}>{t.archived ? '↩' : '📦'}</button>
                    {projects.length > 1 && <button className="icon-btn" title="移到其他项目" onClick={(e) => { e.stopPropagation(); setMoving(moving === t.id ? null : t.id); }}>🗂</button>}
                    <button className="icon-btn" title="删除" onClick={(e) => { e.stopPropagation(); remove(t.id); }}>🗑</button>
                  </div>
                  {moving === t.id && <div className="qa-move" onClick={(e) => e.stopPropagation()}>{projects.filter((p) => p.id !== projectId).map((p) => <button key={p.id} className="btn tiny" onClick={() => move(t.id, p.id)}>🗂 {p.name}</button>)}</div>}
                </div>
              ))}
            </div>
          ))}
        </div>
      </aside>)}
      <section className="qa-main">
        {thread && (
          <div className="qa-head">
            <b className="qa-title">{thread.title}</b>
            {thread.archived ? <span className="tag ok">📦 已归档</span> : null}
            <div className="spacer" />
            <CopyBtn className="btn small ghost" label="复制对话" title="复制这个会话的全部问答" text={() => thread.turns.map((t) => `问：${t.q}\n\n${t.answer}`).join('\n\n---\n\n')} />
            {thread.archived && thread.slug && <button className="btn small ghost" onClick={() => onOpen(thread.slug)}>📖 查看问答页</button>}
            <button className="btn small" onClick={() => archive(thread.id, !thread.archived)}>{thread.archived ? '↩ 取消归档' : '📦 归档到 Wiki'}</button>
          </div>
        )}
        {thread && last && last.threadId === thread.id && !askHere && <LastBar r={last} waits={askWait(asking)} onRerun={() => ask(last.q, true, true)} />}
        <div className="qa-body" ref={bodyRef}>
          {!thread && !askHere && (
            <div className="qa-welcome">
              <div className="qa-welcome-t">💬 向 Wiki 提问</div>
              <div className="muted small">回答依据已炼化的 Wiki 页面（和打开的 MCP 服务），并注明来源</div>
              {suggest.length > 0 && <div className="qa-sugg">{suggest.map((x) => <button key={x} className="qa-chip" onClick={() => ask(x, true)}>💡 {x}</button>)}</div>}
            </div>
          )}
          {thread && thread.turns.map((t) => (
            <div key={t.id} className="qa-turn">
              <div className="qa-q"><CopyBtn title="复制问题" text={t.q} /><div className="qa-bubble">{t.q}</div></div>
              <div className="qa-a">
                <div className="qa-a-head"><span className="qa-avatar">⚗</span><span className="tag">{t.engine}</span>{t.ms ? <span className="muted small">{(t.ms / 1000).toFixed(1)} 秒</span> : null}<span className="muted small">{fmtTime(t.at)}</span><div className="spacer" />
                  <CopyBtn title="复制答案" text={t.answer} />
                  <button className="icon-btn" title="重新提问" disabled={busy} onClick={() => ask(t.q, false, true)}>↻</button>
                </div>
                <Md text={t.answer} onLink={onOpen} />
                {t.pages.length > 0 && <div className="qa-cites"><span className="muted small">引用</span>{t.pages.map((p, k) => <span key={p.slug} className="qa-cite" onClick={() => onOpen(p.slug)}><b>{k + 1}</b>{p.title}</span>)}</div>}
                {t.used && <div className="qa-cites qa-used">
                  {(t.used.skills || []).map((x) => <span key={x.name} className="tag">🧩 {x.title}</span>)}
                  {(t.used.mcp || []).map((x) => <span key={`${x.server}|${x.tool}`} className={`tag ${x.ok ? 'ok' : 'warn'}`}>🔌 {x.server} · {x.tool}{x.n > 1 ? ` ×${x.n}` : ''}{x.ok ? '' : '（失败）'}</span>)}
                  {(t.used.notes || []).map((x) => <span key={x} className="small danger">⚠ {x}</span>)}
                </div>}
              </div>
            </div>
          ))}
          {askHere && (
            <div className="qa-turn">
              <div className="qa-q"><CopyBtn title="复制问题" text={asking.q} /><div className="qa-bubble">{asking.q}</div></div>
              <div className="qa-a qa-thinking"><span className="qa-avatar">⚗</span>{!asking.paused && <span className="spin" />}<span>{asking.paused ? '⏸ 已暂停' : `${asking.step}…`}</span><span className="muted small">{Math.round(activeMs(asking, now) / 1000)} 秒</span><div className="spacer" />
                {/* 状态只按 wikiAsk 事件更新：接口返回值是停下之前的，晚到会盖掉“已暂停” */}
                <RunCtl job={asking} onPause={() => api.wikiAskAct('pause')} onResume={() => api.wikiAskAct('resume')} onStop={() => api.wikiAskAct('stop')} /></div>
            </div>
          )}
        </div>
        {asking && !askHere && <div className="qa-elsewhere"><span>{asking.paused ? '⏸ 已暂停' : '⏳ 正在回答'}：{asking.q}</span><div className="spacer" /><button className="btn small" onClick={() => { setTid(asking.threadId || null); if (!asking.threadId) setThread(null); }}>查看</button></div>}
        <div className="qa-input">
          <textarea className="input" rows={2} value={input} placeholder={thread ? '继续追问（Enter 发送，Shift + Enter 换行）' : '输入问题（Enter 发送，Shift + Enter 换行）'} onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); ask(input); } }} />
          <WaitBtn before className="btn primary" waits={askWait(asking)} disabled={!input.trim()} onClick={() => ask(input)}>{thread ? '追问' : '发送'}</WaitBtn>
        </div>
      </section>
    </div>
  );
}

const LEVELS = [['', '全部'], ['error', '错误'], ['warn', '警告'], ['info', '信息'], ['debug', '调试']];
const LEVEL_TAG = { error: 'danger', warn: 'warn', info: 'ok', debug: '' };
const LOG_MEMO = { level: '' };
function LogPanel({ onOpen }) {
  const [level, setLevelState] = useState(LOG_MEMO.level);
  const setLevel = (l) => { LOG_MEMO.level = l; setLevelState(l); };
  const [detail, setDetail] = useState(null);
  const ld = usePageData(`wiki.logs.${level}`, () => api.wikiLogs({ level }), { light: true });
  const data = ld.data || { rows: NO_ROWS, counts: {} };
  const load = () => ld.reload();
  useEffect(() => on('wiki', (s) => { if (!s.job) load(); }), [level]);
  const total = Object.values(data.counts).reduce((a, b) => a + b, 0);
  const cols = [
    { key: 'at', label: '时间', type: 'date', render: (r) => fmtTime(r.at) },
    { key: 'level', label: '等级', className: 'nowrap', sort: (r) => ['error', 'warn', 'info', 'debug'].indexOf(r.level || 'info'), filterValue: (r) => (LEVELS.find(([k]) => k === (r.level || 'info')) || [])[1], render: (r) => <span className={`tag ${LEVEL_TAG[r.level || 'info']}`}>{(LEVELS.find(([k]) => k === (r.level || 'info')) || [])[1]}</span> },
    { key: 'op', label: '操作', className: 'nowrap', filterValue: (r) => OP_LABEL[r.op] || r.op, render: (r) => OP_LABEL[r.op] || r.op },
    { key: 'title', label: '内容' },
    { key: 'detail', label: '详情', className: 'small muted', render: (r) => (r.detail || r.slug || r.file_id ? <span className="wf-more">{r.detail ? `${String(r.detail).split('\n')[0].slice(0, 60)}${String(r.detail).length > 60 ? '…' : ''} ` : ''}详情 ›</span> : '') },
  ];
  return (
    <div className="wiki-log">
      <div className="wiki-lint-bar">
        <div className="seg">{LEVELS.map(([k, l]) => <button key={k || 'all'} className={level === k ? 'on' : ''} onClick={() => setLevel(k)}>{l}（{k ? data.counts[k] || 0 : total}）</button>)}</div>
      </div>
      <DataTable id="wikiLog" sessionKey={`wikiLog-${level}`} columns={cols} rows={data.rows} rowKey={(r) => r.id} rowClass={(r) => `row-click ${r.level === 'error' ? 'row-error' : r.level === 'warn' ? 'row-warn' : ''}`} onRowClick={(r) => setDetail({ ...r, text: r.title })} empty="没有日志" />
      {detail && <LogDetail entry={detail} onClose={() => setDetail(null)} onOpen={(sl) => { setDetail(null); onOpen(sl); }} />}
    </div>
  );
}

/** 探索（v3.14）：炼丹之后的入口——向 Wiki 提问、推荐问题、知识地图（概念及其相关概念）、分类、最近炼化的资料 */
function ExplorePanel({ onOpen, onAsk, onIngest }) {
  const w = askWait(useAsking());
  const sx = useSnapshot('wikiExplore', {}); // v3.24：先显示上次的探索统计
  const d = sx.data;
  const [q, setQ] = useState('');
  if (!d) return <div className="wiki-explore"><div className="wx-ask"><input className="input grow" value={q} placeholder="向 Wiki 提问" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !w && q.trim() && onAsk(q.trim())} /><WaitBtn before className="btn primary" waits={w} disabled={!q.trim()} onClick={() => onAsk(q.trim())}>💬 提问</WaitBtn></div><div className="empty-tip">正在统计…</div></div>;
  if (!d.sources) return <div className="empty-tip"><p>Wiki 还是空的。</p><button className="btn primary" onClick={onIngest}>⚗ 去炼丹</button></div>;
  return (
    <div className="wiki-explore">
      <div className="wx-ask">
        <input className="input grow" value={q} placeholder="向 Wiki 提问" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !w && q.trim() && onAsk(q.trim())} />
        <WaitBtn before className="btn primary" waits={w} disabled={!q.trim()} onClick={() => onAsk(q.trim())}>💬 提问</WaitBtn>
      </div>
      {d.questions.length > 0 && <div className="wx-qs">{d.questions.map((x) => <span key={x} className="chip drill" onClick={() => onAsk(x)}>💡 {x}</span>)}</div>}
      <div className="wx-grid">
        <section className="wx-sec wx-map">
          <h4>🗺 知识地图 <span className="muted small">（{d.concepts.length} 个主要概念）</span></h4>
          <div className="wx-cards">
            {d.concepts.map((c) => (
              <div key={c.slug} className="wx-card" onClick={() => onOpen(c.slug)}>
                <div className="wx-card-t"><b>{c.title}</b><span className="link small">{c.sources} 份</span></div>
                <div className="muted small">{c.cat}</div>
                {c.related.length > 0 && <div className="wx-rel">{c.related.map((r) => <span key={r.slug} className="link small" onClick={(e) => { e.stopPropagation(); onOpen(r.slug); }}>↔ {r.short}（{r.together}）</span>)}</div>}
              </div>
            ))}
          </div>
        </section>
        <section className="wx-sec">
          <h4>📂 分类</h4>
          {d.topics.map((t) => <div key={t.slug} className="wx-row link" onClick={() => onOpen(t.slug)}>{t.title}<span className="muted small"> {t.sources} 份</span></div>)}
          <h4>🆕 最近炼化</h4>
          {d.recent.map((r) => <div key={r.slug} className="wx-row" onClick={() => onOpen(r.slug)}><span className="link">{r.title}</span><div className="muted small">{r.summary}</div></div>)}
        </section>
      </div>
    </div>
  );
}

function SchemaPanel() {
  const app = useApp();
  const [text, setText] = useState(null);
  const [saved, setSaved] = useState('');
  useEffect(() => { api.wikiSchema().then((t) => { setText(t); setSaved(t); }).catch(() => {}); }, []);
  return (
    <div className="wiki-schema">
      <FilterWords />
      <textarea className="input grow wiki-schema-text" value={text || ''} disabled={text === null} onChange={(e) => setText(e.target.value)} spellCheck={false} />
      <div className="row">
        <button className="btn primary" disabled={text === null || text === saved} onClick={() => api.wikiSaveSchema(text).then((t) => { setText(t); setSaved(t); app.toast('规则已保存，下次炼丹生效', 'info', { cat: 'LLMWiki' }); })}>💾 保存规则</button>
        <button className="btn ghost" disabled={text === null || text === saved} onClick={() => setText(saved)}>撤销修改</button>
        <button className="btn ghost" onClick={() => confirm('恢复默认规则？') && api.wikiSaveSchema('').then((t) => { setText(t); setSaved(t); })}>恢复默认</button>
      </div>
    </div>
  );
}

const STEP_ICON = { start: '⚗', read: '📄', send: '📤', reply: '📥', extract: '🔎', write: '💾', skip: '⏭', fail: '❌', remove: '🗑', compile: '🧱', cancel: '⏹', done: '✅' };
const FEED_MEMO = { follow: true, level: '' };
/** 炼丹过程（v3.16）：实时显示每份文档的每一步——读取、发送给大模型、收到答复 / 离线提取、写入资料页，再到下一份 */
function IngestFeed({ feed, job, onOpen }) {
  const [follow, setFollowS] = useState(FEED_MEMO.follow);
  const [level, setLevelS] = useState(FEED_MEMO.level);
  const [detail, setDetail] = useState(null);
  const ref = React.useRef(null);
  const rows = level ? feed.filter((x) => (level === 'warn' ? x.level === 'warn' || x.level === 'error' : level === 'main' ? x.level !== 'debug' : true)) : feed;
  useEffect(() => { if (follow && ref.current) ref.current.scrollTop = ref.current.scrollHeight; }, [feed.length, follow, level]);
  const cur = job && job.current;
  return (
    <div className="wiki-feed">
      <div className="wf-head">
        <b>🧪 炼丹过程</b>
        {job ? <span className="small">{job.cancelling ? '正在中止…' : cur ? `正在处理 ${cur.i}/${job.total}${cur.title ? `：${cur.title}` : ''}` : job.label}</span> : feed.length ? <span className="muted small">上次炼丹的过程</span> : null}
        <div className="spacer" />
        <div className="seg small">{[['', '全部步骤'], ['main', '只看结果'], ['warn', '警告与错误']].map(([k, l]) => <button key={k || 'all'} className={level === k ? 'on' : ''} onClick={() => { FEED_MEMO.level = k; setLevelS(k); }}>{l}</button>)}</div>
        <label className="chk small"><input type="checkbox" checked={follow} onChange={(e) => { FEED_MEMO.follow = e.target.checked; setFollowS(e.target.checked); }} /> 跟随最新</label>
      </div>
      <div className="wf-list" ref={ref}>
        {!rows.length && <div className="empty-tip">点“开始炼丹”后，这里逐步显示每份文档的处理过程</div>}
        {rows.map((x) => (
          <div key={x.seq} className={`wf-row lv-${x.level} k-${x.kind}`} onClick={() => setDetail(x)} title="查看详情">
            <span className="wf-time">{new Date(x.at).toLocaleTimeString()}</span>
            <span className="wf-ic">{STEP_ICON[x.kind] || '•'}</span>
            <span className="wf-text">{x.text}{x.detail || x.slug || x.file_id ? <span className="wf-more">详情 ›</span> : null}</span>
          </div>
        ))}
      </div>
      {detail && <LogDetail entry={detail} onClose={() => setDetail(null)} onOpen={(sl) => { setDetail(null); onOpen(sl); }} />}
    </div>
  );
}

/** 过滤词（v3.16）：炼丹整理时去掉的无意义词语（“PowerPoint 演示文稿”等），每行一个；自动识别多数文档都有的模板标题 */
function FilterWords() {
  const app = useApp();
  const [info, setInfo] = useState(null);
  const [text, setText] = useState('');
  const load = () => api.wikiFilterInfo().then((i) => { setInfo(i); setText(i.stopPhrases.join('\n')); }).catch(() => {});
  useEffect(() => { load(); }, []);
  if (!info) return null;
  const list = [...new Set(text.split('\n').map((x) => x.trim()).filter(Boolean))];
  const changed = list.join('\n') !== info.stopPhrases.join('\n');
  const save = (patch, msg) => api.wikiSetConfig(patch).then(() => { load(); app.toast(msg, 'info', { cat: 'LLMWiki' }); }).catch((e) => app.toast(e.message, 'error'));
  return (
    <div className="wiki-filter">
      <div className="row"><b>🧹 过滤词</b><span className="muted small">{list.length} 个</span><div className="spacer" />
        <label className="chk small"><input type="checkbox" checked={info.autoBoiler} onChange={(e) => save({ autoBoiler: e.target.checked }, e.target.checked ? '已开启自动识别模板标题' : '已关闭自动识别模板标题')} /> 自动过滤多数文档都有的模板标题（{info.boilerplate.length}）</label>
      </div>
      <textarea className="input" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
      {info.boilerplate.length > 0 && <div className="boiler">{info.boilerplate.map((b) => <span key={b} className="tag">{b}</span>)}</div>}
      <div className="row">
        <button className="btn primary small" disabled={!changed} onClick={() => save({ stopPhrases: list }, '过滤词已保存：已炼化的资料标记为待重新炼化')}>💾 保存过滤词</button>
        <button className="btn ghost small" disabled={!changed} onClick={() => setText(info.stopPhrases.join('\n'))}>撤销修改</button>
        <button className="btn ghost small" onClick={() => confirm('恢复默认过滤词？') && save({ stopPhrases: info.defaults }, '已恢复默认过滤词')}>恢复默认</button>
      </div>
    </div>
  );
}

const LV_NAME = { error: '错误', warn: '警告', info: '信息', debug: '调试' };
/** 日志详情（v3.17）：完整内容与详情（大模型答复的要点 / 实体、错误信息等），可打开对应的 Wiki 页面、原文件与解析结果 */
function LogDetail({ entry, onClose, onOpen }) {
  const app = useApp();
  const [file, setFile] = useState(null);
  useEffect(() => { if (entry.file_id) api.wikiFileBrief(entry.file_id).then(setFile).catch(() => {}); }, [entry.file_id]);
  const slug = entry.slug || (file && file.wiki);
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal tag-dialog log-detail" onClick={(e) => e.stopPropagation()}>
        <div className="detail-head"><div className="dh-title">{STEP_ICON[entry.kind] || '📜'} 日志详情</div><span className={`tag ${LEVEL_TAG[entry.level || 'info']}`}>{LV_NAME[entry.level || 'info']}</span><span className="muted small">{fmtTime(entry.at)}</span><div className="spacer" /><button className="icon-btn" onClick={onClose}>✕</button></div>
        <div className="tag-dialog-body">
          <div className="ld-text">{entry.text || entry.title}</div>
          {entry.detail ? <pre className="wf-detail ld-detail">{entry.detail}</pre> : null}
          {entry.ms ? <div className="muted small">耗时 {(entry.ms / 1000).toFixed(1)} 秒</div> : null}
          {file && <div className="ld-file"><span className="muted small">原始资料</span><b title={file.path}>{file.name}</b><span className="muted small ellipsis" title={file.path}>{file.path}</span></div>}
        </div>
        <div className="tag-dialog-foot">
          {slug && <button className="btn primary" onClick={() => onOpen(slug)}>📖 打开 Wiki 页面</button>}
          {file && <><button className="btn ghost" title="在资源管理器中显示" onClick={() => api.showItem(file.path)}>📂</button><button className="btn" onClick={() => api.openPath(file.path)}>打开原文件</button><button className="btn" onClick={() => { onClose(); app.openFile(file.id); }}>查看解析结果</button></>}
          <div className="spacer" />
          <button className="btn ghost" onClick={() => { try { navigator.clipboard.writeText([entry.text || entry.title, entry.detail].filter(Boolean).join('\n')); app.toast('已复制', 'info', { cat: 'LLMWiki' }); } catch { /* ignore */ } }}>📋 复制</button>
          <button className="btn" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}

/** 待炼化队列（v3.17）：从任务的目录树 / 文件清单多选后加入的文件夹与文件，可移除、清空、一键炼化 */
function QueuePanel({ queue, wait, refresh }) {
  const app = useApp();
  const [sel, setSel] = useState(() => new Set());
  if (!queue || !queue.items.length) return null;
  const pending = queue.items.reduce((a, x) => a + x.pending, 0);
  const cols = [
    { key: 'type', label: '类型', className: 'nowrap', filterValue: (x) => (x.type === 'dir' ? '文件夹' : '文件'), render: (x) => (x.type === 'dir' ? '📁 文件夹' : '📄 文件') },
    { key: 'name', label: '名称', render: (x) => <span title={x.path}>{x.name}</span> },
    { key: 'files', label: '资料数', type: 'number', render: (x) => (x.files ? <span className="link" onClick={() => app.drill({ key: `wq-${x.key}`, title: `待炼化：${x.name}`, load: () => api.wikiQueueFiles(x.key) })}>{x.files}</span> : 0) },
    { key: 'pending', label: '待炼化', type: 'number' },
    { key: 'done', label: '已炼化', type: 'number' },
    { key: 'path', label: '位置', className: 'small muted', render: (x) => <span title={x.path}>{x.path}</span> },
    { key: 'ops', label: '操作', nosort: true, nofilter: true, className: 'nowrap', render: (x) => <><button className="btn tiny ghost" title="在资源管理器中显示" onClick={() => api.showItem(x.path)}>📂</button><button className="btn tiny" disabled={!!wait} onClick={() => api.wikiQueueRemove([x.key]).then(refresh)}>移除</button></> },
  ];
  return (
    <div className="wiki-queue">
      <div className="wf-head">
        <b>📥 待炼化队列</b>
        <span className="small">{queue.items.length} 项 · {queue.total} 份资料{pending ? ` · ${pending} 份待炼化` : ''}</span>
        <div className="spacer" />
        <WaitTip w={wait} />
        <button className="btn primary small" disabled={!!wait || !queue.total} onClick={() => api.wikiIngestQueue().then(() => { app.toast(`开始炼化队列：${queue.total} 份资料`, 'info', { cat: 'LLMWiki' }); refresh(); }).catch((e) => app.toast(e.message, 'error'))}>⚗ 炼化队列（{queue.total}）</button>
        <button className="btn small" disabled={!!wait || !sel.size} onClick={() => api.wikiQueueRemove([...sel]).then(() => { setSel(new Set()); refresh(); })}>移除所选</button>
        <button className="btn ghost small" disabled={!!wait} onClick={() => confirm('清空待炼化队列？') && api.wikiQueueClear().then(refresh)}>清空</button>
      </div>
      <DataTable id="wikiQueue" columns={cols} rows={queue.items} rowKey={(x) => x.key} selectable selected={sel} onSelect={setSel} maxHeight={200} />
    </div>
  );
}

/**
 * 体检（v3.19 重写）：打开时只显示上次体检的结果，点“开始体检”才执行（分片执行、显示进度，不卡界面）；
 * 每类问题最多列 1000 条，修复按钮处理全部。
 */
function LintPanel({ onOpen, wait }) {
  const app = useApp();
  const [r, setR] = useState(MEMO.lint);
  const [prog, setProg] = useState(null);
  const own = usePending('wiki.lint', 'wiki.fix');
  const running = !!own;
  useEffect(() => { if (!r) api.wikiLastLint().then((x) => { if (x) { MEMO.lint = x; setR(x); } }).catch(() => {}); return on('wikiLint', setProg); }, []);
  const run = async () => { setProg(null); try { const x = await pending('wiki.lint', '正在体检', () => api.wikiLint()); MEMO.lint = x; setR(x); } catch (e) { app.toast(e.message, 'error'); } finally { setProg(null); } };
  const fix = async (kind) => {
    try { const x = await pending('wiki.fix', `正在修复：${LINT_LABEL[kind]}`, () => api.wikiFix([kind])); MEMO.lint = x.lint; setR(x.lint); app.toast(`已修复：${LINT_LABEL[kind]}`, 'info', { cat: 'LLMWiki' }); } catch (e) { app.toast(e.message, 'error'); } finally { setProg(null); }
  };
  const cols = [
    { key: 'kind', label: '问题', className: 'nowrap', sort: (i) => i.kind, filterValue: (i) => LINT_LABEL[i.kind], render: (i) => <span className={`tag ${i.level === 'warn' ? 'warn' : ''}`}>{LINT_LABEL[i.kind]}</span> },
    { key: 'title', label: '页面', render: (i) => (i.slug ? <span className="link" onClick={() => onOpen(i.slug)}>{i.title}</span> : i.title) },
    { key: 'detail', label: '说明' },
    { key: 'ops', label: '操作', nosort: true, nofilter: true, className: 'nowrap', render: (i) => (i.path ? <button className="btn tiny ghost" title="在资源管理器中显示" onClick={() => api.showItem(i.path)}>📂</button> : null) },
  ];
  const sum = (r && r.summary) || {};
  return (
    <div className="wiki-lint">
      <div className="wiki-lint-bar">
        <button className="btn primary" disabled={running || !!wait} onClick={run}>{r ? '🩺 重新体检' : '🩺 开始体检'}</button>
        {Object.keys(FIXABLE).filter((k) => sum[k]).map((k) => <button key={k} className="btn small" disabled={running || !!wait} onClick={() => fix(k)}>🔧 {FIXABLE[k]}：{LINT_LABEL[k]}（{sum[k]}）</button>)}
        <WaitTip w={[wait, own]} />
        <div className="spacer" />
        {running && prog && <span className="small">{prog.label} {prog.done}/{prog.total}</span>}
        {running && prog && <div className="progress" style={{ width: 160 }}><div style={{ width: `${prog.total ? (prog.done / prog.total) * 100 : 0}%` }} /></div>}
        {r && !running && <span className="muted small">上次体检 {fmtTime(r.at)}</span>}
      </div>
      <DataTable id="wikiLint" columns={cols} rows={(r && r.issues) || []} rowKey={(i, k) => `${i.kind}-${i.slug}-${i.file_id || ''}-${k}`} empty={running ? '体检中…' : r ? '没有发现问题' : '还没有体检过：点“开始体检”'} />
    </div>
  );
}

const SRC_STATE = { ok: '最新', stale: '需更新', removed: '已移出' };
const REC_MEMO = { view: 'sources' };
/** 炼化记录（v3.19）：已炼化的资料（结果可点开查看）与每次炼丹的批次 */
function RecordsPanel({ onOpen }) {
  const app = useApp();
  const [view, setViewS] = useState(REC_MEMO.view);
  const setView = (v) => { REC_MEMO.view = v; setViewS(v); };
  const srcD = usePageData('wiki.sources', ({ part }) => api.wikiSources(undefined, { onPage: (r, i) => { if (!i.done) part(r); } }), { ver: 'wiki', enabled: view === 'sources' });
  const runD = usePageData('wiki.runs', () => api.wikiRuns(), { light: true });
  const rows = srcD.data, runs = runD.data;
  const [detail, setDetail] = useState(null);
  const show = (r) => api.wikiSourceDetail(r.file_id).then((d) => d && setDetail(d)).catch((e) => app.toast(e.message, 'error'));
  const cols = [
    { key: 'name', label: '文件', render: (r) => <span className="link" title={r.path} onClick={() => show(r)}>{r.name}</span> },
    { key: 'title', label: '资料标题' },
    { key: 'summary', label: '一句话概要', className: 'small' },
    { key: 'points', label: '要点', type: 'number' },
    { key: 'concepts', label: '概念', type: 'number' },
    { key: 'tags', label: '标签', type: 'number', hidden: true },
    { key: 'category', label: '分类', className: 'nowrap' },
    { key: 'engine', label: '炼化方式', className: 'small nowrap', filterValue: (r) => r.engine },
    { key: 'at', label: '炼化时间', type: 'date', render: (r) => fmtTime(r.at) },
    { key: 'state', label: '状态', className: 'nowrap', sort: (r) => r.state, filterValue: (r) => SRC_STATE[r.state], render: (r) => <span className={`tag ${r.state === 'ok' ? 'ok' : 'warn'}`}>{SRC_STATE[r.state]}</span> },
    { key: 'ops', label: '操作', nosort: true, nofilter: true, className: 'nowrap', render: (r) => <><button className="btn tiny" onClick={() => show(r)}>结果</button><button className="btn tiny ghost" onClick={() => onOpen(r.slug)}>📖</button><button className="btn tiny ghost" title="在资源管理器中显示" onClick={() => api.showItem(r.path)}>📂</button></> },
  ];
  const runCols = [
    { key: 'at', label: '时间', type: 'date', render: (r) => fmtTime(r.at) },
    { key: 'title', label: '方式' },
    { key: 'ok', label: '新增 / 更新', type: 'number' },
    { key: 'failed', label: '失败', type: 'number' },
    { key: 'removed', label: '移除', type: 'number' },
    { key: 'ai', label: '炼化方式', sort: (r) => (r.ai ? 1 : 0), filterValue: (r) => (r.ai ? '大模型' : '离线提取'), render: (r) => (r.ai ? '大模型' : '离线提取') },
    { key: 'cancelled', label: '状态', sort: (r) => (r.cancelled ? 1 : 0), filterValue: (r) => (r.cancelled ? '已中止' : '完成'), render: (r) => (r.cancelled ? <span className="tag warn">已中止</span> : <span className="tag ok">完成</span>) },
    { key: 'detail', label: '详情', className: 'small' },
  ];
  const cnt = (k) => (rows || []).filter((r) => r.state === k).length;
  return (
    <div className="wiki-records">
      <div className="wiki-lint-bar">
        <div className="seg">{[['sources', `📄 已炼化资料${rows ? `（${rows.length}）` : ''}`], ['runs', `🕘 炼丹批次${runs ? `（${runs.length}）` : ''}`]].map(([k, l]) => <button key={k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>{l}</button>)}</div>
        {view === 'sources' && rows && <span className="muted small">最新 {cnt('ok')} · 需更新 {cnt('stale')} · 已移出 {cnt('removed')}</span>}
        {srcD.partial && <span className="muted small"><span className="spin" /> 正在读取…</span>}
      </div>
      {view === 'sources' && <DataTable id="wikiSources" columns={cols} rows={rows || []} rowKey={(r) => r.file_id} onRowClick={show} rowClass={() => 'row-click'} defaultSort={{ k: 'at', d: -1 }} empty={rows ? '还没有炼化过资料' : '加载中…'} />}
      {view === 'runs' && <DataTable id="wikiRuns" columns={runCols} rows={runs || []} rowKey={(r) => r.id} empty={runs ? '还没有炼丹记录' : '加载中…'} />}
      {detail && (
        <div className="overlay" onClick={() => setDetail(null)}>
          <div className="modal tag-dialog log-detail src-detail" onClick={(e) => e.stopPropagation()}>
            <div className="detail-head"><div className="dh-title">📄 炼化结果</div><span className="muted small">{detail.engine} · {fmtTime(detail.at)}</span><div className="spacer" /><button className="icon-btn" onClick={() => setDetail(null)}>✕</button></div>
            <div className="tag-dialog-body">
              <div className="ld-text"><b>{detail.title}</b></div>
              <div className="muted small" title={detail.path}>{detail.name}{detail.slides ? ` · ${detail.slides} 页` : ''}{detail.category ? ` · 分类：${detail.category}` : ''}</div>
              <blockquote className="sd-sum">{detail.summary}</blockquote>
              {detail.points.length > 0 && <><div className="td-label">要点（{detail.points.length}）</div><ul className="sd-list">{detail.points.map((x, k) => <li key={k}>{x}</li>)}</ul></>}
              {(detail.concepts.length + detail.entities.length) > 0 && <><div className="td-label">涉及概念</div><div className="td-current">{detail.concepts.map((x) => <span key={x} className="tag">{x}</span>)}{detail.entities.map((x) => <span key={x} className="tag accent">{x}</span>)}</div></>}
              {detail.tags.length > 0 && <><div className="td-label">标签</div><div className="td-current">{detail.tags.map((x) => <span key={x} className="tag">#{x}</span>)}</div></>}
              {detail.logs.length > 0 && <><div className="td-label">处理记录</div><div className="sd-logs">{detail.logs.map((l) => <div key={l.id} className={`wf-row lv-${l.level}`}><span className="wf-time">{fmtTime(l.at)}</span><span /><span className="wf-text">{l.title}{l.detail ? <span className="muted small"> · {String(l.detail).slice(0, 120)}</span> : null}</span></div>)}</div></>}
            </div>
            <div className="tag-dialog-foot">
              <button className="btn primary" onClick={() => { const sl = detail.slug; setDetail(null); onOpen(sl); }}>📖 打开资料页</button>
              <button className="btn ghost" title="在资源管理器中显示" onClick={() => api.showItem(detail.path)}>📂</button>
              <button className="btn" onClick={() => api.openPath(detail.path)}>打开原文件</button>
              <button className="btn" onClick={() => { setDetail(null); app.openFile(detail.file_id); }}>查看解析结果</button>
              <div className="spacer" />
              <button className="btn" onClick={() => setDetail(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
