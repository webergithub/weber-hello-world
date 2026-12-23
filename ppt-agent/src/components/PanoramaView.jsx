import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, on, setBusyTab } from '../api';
import { useApp } from '../ctx';
import DataTable from './DataTable';
import { useSideFold, FoldedSide } from './LlmWikiView';
import { useSnapshot } from '../useSnapshot';
import ArchView from './ArchView';
import ExportMenu from './ExportMenu';
import RefreshBar from './RefreshBar';
import { usePageData } from '../usePageData';
import { JOBS_VIEW, WaitBtn, WaitTip, firstWait, pending, usePending } from '../waits';
import { cacheSet } from '../pageCache';
import { LastBar, findLast } from '../lastrun';

// 全景图（v3.29）：输入主题词 → 从资料库检索 → 按维度整理（每条注明来源，没有资料的维度留白）→ 中文 / English 切换（两种语言的文字在生成后就由后台任务翻译好存进数据库，切换只换显示，v3.34）
// 左侧历史（可折叠），右侧：未选中时为居中的大输入框；选中后为顶部工具栏 + 页签（全景图 / 来源 / 过程）
const MEM = { id: null, tab: 'map', input: '', lang: null, blankOnly: false, newOnly: false };
const LANG_KEY = 'ppta.panoLang';
const readLang = () => { try { return localStorage.getItem(LANG_KEY) || 'zh'; } catch { return 'zh'; } };
const saveLang = (l) => { try { localStorage.setItem(LANG_KEY, l); } catch { /* ignore */ } };
const tx = (v, lang) => (v == null ? '' : typeof v === 'string' ? v : v[lang] || v[lang === 'en' ? 'zh' : 'en'] || '');
const z = (n) => String(n).padStart(2, '0');
const fmtTime = (ms) => { if (!ms) return ''; const d = new Date(ms); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`; };
const secs = (ms) => `${((ms || 0) / 1000).toFixed(1)} 秒`;
const MODE_NAME = { new: '生成', update: '增量补充', rebuild: '全部重建', arch: '生成架构图' };
const LBL = {
  zh: { blank: '待补充（留白）', dims: '维度', items: '条', blanks: '待补充', sources: '来源', files: '文件', fresh: '新补充' },
  en: { blank: 'To be filled (no material yet)', dims: 'dimensions', items: 'items', blanks: 'to be filled', sources: 'sources', files: 'files', fresh: 'new' },
};
const EXPORTS = [['md', 'Markdown', 'md'], ['html', 'HTML', 'html'], ['pptx', 'PPT', 'pptx'], ['docx', 'Word', 'docx']];

export default function PanoramaView() {
  const app = useApp();
  // v3.34：清单与当前全景图先显示上次保存的，再在后台更新
  const ld = usePageData('pano.list', () => api.panoList(), { light: true });
  const list = ld.data || [];
  const [id, setIdS] = useState(MEM.id);
  const cd = usePageData(`pano.get.${id || 0}`, () => (id ? api.panoGet(id) : Promise.resolve(null)), { light: true, enabled: !!id, onError: (e) => { MEM.id = null; setIdS(null); app.toast(e.message, 'error', { cat: '全景图' }); } });
  const cur = id ? cd.data : null;
  const setCur = (p) => { if (p) cd.setData(p); };
  const [st, setSt] = useState(null);
  const [tab, setTabS] = useState(MEM.tab);
  setBusyTab(tab); // 加载提示只在这个页签显示
  const [lang, setLangS] = useState(MEM.lang || readLang());
  const [input, setInputS] = useState(MEM.input);
  const [newLang, setNewLang] = useState(readLang());
  const [manage, setManage] = useState(false);
  const [kw, setKw] = useState('');
  const [blankOnly, setBlankOnlyS] = useState(MEM.blankOnly);
  const [newOnly, setNewOnlyS] = useState(MEM.newOnly);
  const [fold, setFold] = useSideFold('pano');
  const [sel, setSel] = useState(() => new Set());
  const setId = (v) => { MEM.id = v; setIdS(v); setManage(false); };
  // 全局搜索定位到某份全景图（v3.39）：view.id
  const sent = app.view && app.view.type === 'panorama' ? app.view : {};
  useEffect(() => { if (sent.id) { setId(sent.id); setBlankOnly(false); setNewOnly(false); } }, [sent.id, sent.at]); // eslint-disable-line react-hooks/exhaustive-deps
  const setTab = (v) => { MEM.tab = v; setTabS(v); };
  const setLang = (v) => { MEM.lang = v; setLangS(v); saveLang(v); };
  const setInput = (v) => { MEM.input = v; setInputS(v); };
  const setBlankOnly = (v) => { MEM.blankOnly = v; setBlankOnlyS(v); if (v) { MEM.newOnly = false; setNewOnlyS(false); } };
  const setNewOnly = (v) => { MEM.newOnly = v; setNewOnlyS(v); if (v) { MEM.blankOnly = false; setBlankOnlyS(false); } };
  const aiOk = !!(app.config && app.config.ai && app.config.ai.ok);
  const sg = useSnapshot('searchSuggestions', { taskIds: [], limit: 12 }, { deps: [] });
  const suggest = (sg.data || []).map((x) => String(x.tag).replace(/\//g, ' ').trim()).filter(Boolean);

  const loadList = () => ld.reload();
  const loadCur = () => cd.reload();
  useEffect(() => { api.panoState().then(setSt).catch(() => {}); }, []);
  // 打开的全景图还缺一种语言（旧版本生成的、上次没译完的）：放进后台队列；译好一批就更新显示
  const [tr, setTr] = useState(null); // { id, lang, done, total, status, error }
  useEffect(() => { setTr(null); if (id && aiOk) api.panoTranslate(id).then((t) => { if (MEM.id === id && t) setTr({ id, ...t }); }).catch(() => {}); }, [id, aiOk, cur && cur.updated]);
  useEffect(() => on('panoLang', (d) => {
    if (d.id !== MEM.id) { if (d.status === 'end') loadListRef.current(); return; }
    if (d.status === 'end') { loadListRef.current(); loadCurRef.current().then((p) => setTr(p && p.tr ? { id: d.id, ...p.tr } : null)); } else { setTr(d); if (d.done) loadCurRef.current(); }
  }), []);
  const loadListRef = useRef(null); loadListRef.current = loadList;
  const loadCurRef = useRef(null); loadCurRef.current = loadCur;
  useEffect(() => on('pano', setSt), []);
  const running = !!(st && st.running);
  const wasRunning = useRef(running);
  useEffect(() => { if (wasRunning.current && !running) { loadList(); if (MEM.id) loadCur(MEM.id); } wasRunning.current = running; }, [running]); // eslint-disable-line react-hooks/exhaustive-deps

  const toastErr = (e) => app.toast(e.message, 'error', { cat: '全景图', label: aiOk ? undefined : '去设置', link: aiOk ? undefined : { type: 'view', view: { type: 'settings', focus: 'agent' } } });
  const [last, setLastS] = useState(MEM.last || null); // 相同主题显示的上次结果
  const setLast = (x) => { MEM.last = x; setLastS(x); };
  const generate = async (topic = input) => {
    const t = String(topic || '').trim();
    if (!t || running) return;
    const l = await findLast('pano', { topic: t });
    if (l) { setLast({ id: l.data.id, at: l.at, changed: l.changed }); setInput(''); setTab('map'); setId(l.data.id); return; }
    setInput(t);
    setId(null);
    try {
      const p = await api.panoBuild({ topic: t, lang: newLang });
      if (!p) return;
      cacheSet(`pano.get.${p.id}`, { v: p, at: Date.now(), ver: '', ms: 0 });
      MEM.id = p.id; setIdS(p.id); setLang(newLang); setTab('map'); setInput('');
      loadList();
      app.toast(`全景图已生成：${tx(p.title, newLang) || p.topic}（${p.stats.items} 条，${p.stats.blanks} 个维度待补充）`, 'info', { cat: '全景图', label: '查看', link: { type: 'view', view: { type: 'panorama' } } });
    } catch (e) { toastErr(e); }
  };
  const rebuild = async (mode) => {
    if (!cur || running) return;
    if (mode === 'rebuild' && !confirm(`全部重建「${cur.topic}」？当前版本会保存在“历史版本”文件夹中。`)) return;
    try {
      const before = cur.stats.unread || 0;
      const p = await api.panoBuild({ id: cur.id, mode, lang });
      if (p) {
        setLast(null); setCur(p); loadList();
        if (mode === 'update') {
          const last = (p.runs || [])[p.runs.length - 1];
          const n = Math.max(0, (p.stats.unread || 0) - before);
          if (last && last.mode === 'update' && n) { setNewOnly(false); app.toast(`增量补充了 ${n} 条（红色角标标出）`, 'info', { cat: '全景图' }); }
          else app.toast('没有新的资料，全景图保持不变', 'info', { cat: '全景图' });
        }
      }
    } catch (e) { toastErr(e); }
  };
  const genArch = async () => {
    if (!cur || running) return;
    try { const p = await api.panoBuild({ id: cur.id, mode: 'arch', lang }); if (p) { setCur(p); loadList(); app.toast(`业务 / 技术架构已生成：业务 ${p.stats.biz.items} 个、技术 ${p.stats.tech.items} 个组件`, 'info', { cat: '全景图' }); } } catch (e) { toastErr(e); }
  };
  // 只切换显示，不等翻译（v3.34）：还没译好的文字先显示原文，后台译好后自动换上
  const switchLang = (l) => {
    if (!cur || l === lang) return;
    setLang(l);
    if (!cur.langs.includes(l) && !aiOk) app.toast(l === 'en' ? '翻译需要大模型，暂时显示原文' : '翻译需要大模型，暂时显示英文', 'warn', { cat: '全景图', label: '去设置', link: { type: 'view', view: { type: 'settings', focus: 'agent' } } });
  };
  const retryTr = () => api.panoTranslate(cur.id, { force: true }).then((t) => setTr(t ? { id: cur.id, ...t } : null)).catch(toastErr);
  const doExport = async (fmt, label, ext) => {
    if (!cur) return;
    const name = `${(tx(cur.title, lang) || cur.topic).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40)}_${lang === 'en' ? 'EN' : '中文'}.${ext}`;
    const out = await api.saveFile(name, ext, 'panorama');
    if (!out) return;
    try {
      const r = await pending('pano.export', `正在导出 ${label}`, () => api.panoExport(cur.id, { format: fmt, lang, out }));
      app.toast(`已导出 ${label}：${String(r.path).split(/[\\/]/).pop()}`, 'info', { cat: '全景图', label: '在资源管理器中显示', link: { type: 'reveal', path: r.path } });
    } catch (e) { app.toast(e.message, 'error', { cat: '全景图' }); }
  };
  const markRead = async (nodeIds = null) => {
    if (!cur) return;
    try { const p = await api.panoRead(cur.id, nodeIds); setCur(p); loadList(); window.dispatchEvent(new Event('ppta-pano-read')); if (!nodeIds) setNewOnly(false); } catch (e) { app.toast(e.message, 'error', { cat: '全景图' }); }
  };
  const remove = async (ids) => {
    const rows = list.filter((r) => ids.includes(r.id));
    if (!rows.length) return;
    if (!confirm(`把${rows.length === 1 ? `全景图「${rows[0].topic}」` : ` ${rows.length} 个全景图`}移到回收站（可还原）？`)) return;
    try {
      await api.panoDelete(ids);
      if (ids.includes(MEM.id)) { MEM.id = null; setIdS(null); }
      setSel(new Set());
      loadList();
      app.toast(`${rows.length} 个全景图已移到回收站`, 'info', { cat: '全景图', label: '回收站', link: { type: 'view', view: { type: 'recycle' } } });
    } catch (e) { app.toast(e.message, 'error', { cat: '全景图' }); }
  };

  const shown = kw.trim() ? list.filter((r) => r.topic.toLowerCase().includes(kw.trim().toLowerCase())) : list;
  const side = fold ? <FoldedSide newLabel="新的全景图" onExpand={() => setFold(false)} onNew={() => setId(null)} items={[['☰', '全部全景图', () => setManage(true)]]} /> : (
    <aside className="qa-side">
      <div className="qa-new-row"><button className="btn primary qa-new" onClick={() => setId(null)}>＋ 新的全景图</button><button className="icon-btn" title="全部全景图" onClick={() => setManage(true)}>☰</button><button className="icon-btn" title="收起" onClick={() => setFold(true)}>«</button></div>
      <input className="input" placeholder="🔎 搜索全景图" value={kw} onChange={(e) => setKw(e.target.value)} />
      <div className="qa-list">
        {!list.length && <div className="muted small qa-empty">还没有全景图</div>}
        {shown.map((r) => (
          <div key={r.id} className={`qa-item ${r.id === id && !manage ? 'on' : ''}`} onClick={() => setId(r.id)}>
            <div className="qa-item-t">🗺 {r.topic}{r.unread > 0 && <span className="pano-dot" title="增量补充的未读条目">{r.unread}</span>}</div>
            <div className="qa-item-m muted small">{r.langs.map((l) => <span key={l} className="tag tiny">{l === 'en' ? 'EN' : '中'}</span>)} {r.items} 条 · 留白 {r.blanks} · {fmtTime(r.updated_at)}</div>
            <div className="qa-item-ops"><button className="icon-btn" title="删除" disabled={running && st.id === r.id} onClick={(e) => { e.stopPropagation(); remove([r.id]); }}>🗑</button></div>
          </div>
        ))}
      </div>
    </aside>
  );

  let main;
  if (manage) {
    const cols = [
      { key: 'topic', label: '主题', render: (r) => <span className="link" onClick={() => setId(r.id)}>🗺 {r.topic}</span> },
      { key: 'langs', label: '语言', filterList: (r) => r.langs.map((l) => (l === 'en' ? 'English' : '中文')), sort: (r) => r.langs.join(','), render: (r) => r.langs.map((l) => (l === 'en' ? 'English' : '中文')).join(' / ') },
      { key: 'dims', label: '维度', type: 'number' },
      { key: 'items', label: '条目', type: 'number' },
      { key: 'blanks', label: '待补充', type: 'number' },
      { key: 'unread', label: '未读补充', type: 'number', render: (r) => (r.unread ? <span className="pano-dot">{r.unread}</span> : 0) },
      { key: 'sources', label: '来源页', type: 'number' },
      { key: 'files', label: '文件', type: 'number', hidden: true },
      { key: 'engine', label: '整理方式', hidden: true },
      { key: 'updated_at', label: '更新时间', type: 'date', render: (r) => fmtTime(r.updated_at) },
      { key: 'ops', label: '', nosort: true, nofilter: true, className: 'nowrap', render: (r) => <button className="btn tiny ghost" title="在资源管理器中显示" onClick={(e) => { e.stopPropagation(); api.showItem(r.path); }}>📂</button> },
    ];
    main = (
      <div className="pano-manage">
        <div className="pano-bar"><b>☰ 全部全景图</b><span className="muted small">{list.length} 个</span><div className="spacer" /><button className="btn ghost" onClick={() => setManage(false)}>✕ 关闭</button></div>
        <DataTable id="panoList" columns={cols} rows={list} rowKey={(r) => r.id} selectable selected={sel} onSelect={setSel} onRowClick={(r) => setId(r.id)} empty="还没有全景图"
          actions={<button className="btn small" disabled={!sel.size || running} onClick={() => remove([...sel])}>🗑 移到回收站</button>} />
      </div>
    );
  } else if (!cur && running) {
    main = <RunPanel st={st} onCancel={() => api.panoCancel()} />;
  } else if (!cur) {
    main = (
      <div className="search-landing pano-landing">
        <div className="sl-hero"><div className="sl-logo">🗺 全景图</div></div>
        <div className="sl-box">
          <input className="input sl-input" autoFocus placeholder={suggest.length ? `输入一个主题词，例如：${suggest.slice(0, 2).join(' / ')}` : '输入一个主题词'} value={input}
            onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && generate()} />
          <button className="btn primary sl-btn" disabled={!input.trim() || running} onClick={() => generate()}>生成</button>
        </div>
        <div className="row center sl-actions">
          <div className="seg">{[['zh', '中文'], ['en', 'English']].map(([k, l]) => <button key={k} className={newLang === k ? 'on' : ''} onClick={() => { setNewLang(k); saveLang(k); }}>{l}</button>)}</div>
          <span className={`tag ${aiOk ? 'ok' : 'warn'}`}>{aiOk ? '🤖 大模型整理' : '离线整理'}</span>
          {!aiOk && <button className="btn ghost small" onClick={() => app.go({ type: 'settings', focus: 'agent' })}>⚙ PPT_Agent 设置</button>}
        </div>
        {suggest.length > 0 && <div className="chips sl-chips">{suggest.map((q) => <span key={q} className="chip link" onClick={() => generate(q)}>{q}</span>)}</div>}
        {list.length > 0 && <div className="chips sl-recent"><span className="muted small">最近：</span>{list.slice(0, 6).map((r) => <span key={r.id} className="chip link" onClick={() => setId(r.id)}>🗺 {r.topic}</span>)}</div>}
      </div>
    );
  } else {
    main = <>{last && last.id === cur.id && !running && <LastBar r={last} onRerun={() => rebuild('rebuild')} />}<PanoDetail p={cur} lang={lang} tr={tr && tr.id === cur.id ? tr : null} onRetryTr={retryTr} tab={tab} setTab={setTab} st={st} running={running} blankOnly={blankOnly} setBlankOnly={setBlankOnly} newOnly={newOnly} setNewOnly={setNewOnly} onRead={markRead}
      onLang={switchLang} onUpdate={() => rebuild('update')} onRebuild={() => rebuild('rebuild')} onExport={doExport} onDelete={() => remove([cur.id])} onArch={genArch} /></>;
  }

  return (
    <div className="view">
      <div className="view-head"><div className="vh-title">🗺 全景图</div><span className="muted small">{ld.data ? `${list.length} 个` : ''}</span><div className="spacer" /><RefreshBar /></div>
      <div className="tab-body pad flex-col">
        <div className={`qa pano${fold ? ' side-off' : ''}`}>
          {side}
          <section className="qa-main pano-main">{main}</section>
        </div>
      </div>
    </div>
  );
}

/** 生成中（还没有结果）：主题、阶段、用时与过程 */
function RunPanel({ st, onCancel }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  return (
    <div className="pano-run">
      <div className="pano-bar">
        <span className="spin" /> <b>🗺 {st.topic}</b><span className="tag">{st.label}</span><span className="muted small">已用 {Math.round((Date.now() - (st.started || Date.now())) / 1000)} 秒</span>
        <div className="spacer" /><button className="btn" onClick={onCancel}>⏹ 中止</button>
      </div>
      <Feed feed={st.feed} />
    </div>
  );
}

function Feed({ feed = [] }) {
  const ref = useRef(null);
  useEffect(() => { if (ref.current) ref.current.scrollTop = ref.current.scrollHeight; }, [feed.length]);
  return (
    <div className="pano-feed" ref={ref}>
      {feed.map((e, i) => <div key={i} className={`pano-step ${e.level}`}><span className="muted small">{fmtTime(e.at).slice(11)}</span><span>{e.text}</span></div>)}
      {!feed.length && <div className="muted small">…</div>}
    </div>
  );
}

/** 后台翻译的状态（不挡操作）：翻译中 n/m；失败或被关闭时可重试 */
function TrChip({ tr, onRetry }) {
  const app = useApp();
  if (!tr || !(tr.total > tr.done)) return null;
  const name = tr.lang === 'en' ? 'English' : '中文';
  const jobs = () => app.go({ type: 'logs', tab: 'jobs' });
  if (['failed', 'stopped', 'interrupted'].includes(tr.status)) return <span className="tag warn pano-tr" title={tr.error || ''}><span className="link" onClick={jobs}>{name} {tr.status === 'failed' ? '翻译失败' : '未译完'} {tr.done}/{tr.total}</span> <button className="btn tiny" onClick={onRetry}>↻ 继续翻译</button></span>;
  if (tr.status === 'done' || !tr.status) return null;
  return <span className="tag pano-tr link" onClick={jobs}>{tr.status === 'paused' ? '⏸' : tr.status === 'queued' ? '⏳' : <span className="spin" />} {name} {tr.status === 'paused' ? '翻译已暂停' : tr.status === 'queued' ? '等待翻译' : '翻译中'} {tr.done}/{tr.total}</span>;
}

function PanoDetail({ p, tr, onRetryTr, lang, tab, setTab, st, running, blankOnly, setBlankOnly, newOnly, setNewOnly, onRead, onLang, onUpdate, onRebuild, onExport, onDelete, onArch }) {
  const app = useApp();
  const L = LBL[lang] || LBL.zh;
  const s = p.stats;
  const srcByRef = useMemo(() => new Map((p.sources || []).map((x) => [x.ref, x])), [p]);
  const cited = useMemo(() => {
    const m = new Map(); const add = (refs) => { for (const r of refs || []) m.set(r, (m.get(r) || 0) + 1); };
    for (const d of p.dims || []) for (const it of d.items || []) add(it.refs);
    for (const k of ['biz', 'tech']) { const a = p.arch && p.arch[k]; if (!a) continue; for (const l of a.layers || []) for (const it of l.items || []) add(it.refs); for (const n of a.notes || []) add(n.refs); }
    return m;
  }, [p]);
  const mine = running && st && st.id === p.id;
  // 生成没完成时不能再生成；当前语言没译完时不能导出（会混有原文），译完自动恢复（v3.39）
  const genWait = running && { text: mine || !st || !st.topic ? '正在生成' : `正在生成「${st.topic}」` };
  const t = tr || p.tr;
  const expWait = usePending('pano.export');
  const waits = [genWait, !p.langs.includes(lang) && t && t.lang === lang && t.total > t.done && ['running', 'queued', 'paused'].includes(t.status) && { text: `正在翻译${lang === 'en' ? '英文' : '中文'}`, done: t.done, total: t.total, paused: t.status === 'paused', view: JOBS_VIEW }, expWait];
  const unread = s.unreadMap || 0;
  const srcUnread = (p.sources || []).filter((x) => x.unread).length;
  const dims = (p.dims || []).map((d, k) => ({ d, k })).filter(({ d }) => (!blankOnly || !(d.items || []).length) && (!newOnly || (d.items || []).some((it) => it.unread)));
  const openRef = (r) => { const x = srcByRef.get(r); if (x && x.slideId) app.openSlide(x.slideId); };
  const srcCols = [
    { key: 'ref', label: '编号', className: 'nowrap', sort: (x) => Number(String(x.ref).slice(1)), render: (x) => <>{x.ref}{x.unread ? <span className="pano-new" title="增量补充的新资料">新</span> : null}</> },
    { key: 'title', label: '页标题', render: (x) => <span className="link" onClick={() => app.openSlide(x.slideId)}>{x.title || '（无标题）'}</span> },
    { key: 'fileName', label: '文件', render: (x) => <span title={x.filePath}>{x.fileName}</span> },
    { key: 'idx', label: '页', type: 'number' },
    { key: 'cited', label: '被引用', type: 'number', sort: (x) => cited.get(x.ref) || 0, filterValue: (x) => cited.get(x.ref) || 0, render: (x) => cited.get(x.ref) || 0 },
    { key: 'ops', label: '', nosort: true, nofilter: true, className: 'nowrap', render: (x) => <><button className="btn tiny ghost" title="在资源管理器中显示" onClick={(e) => { e.stopPropagation(); api.showItem(x.filePath); }}>📂</button><button className="btn tiny ghost" title="查看" onClick={(e) => { e.stopPropagation(); app.openSlide(x.slideId); }}>👁</button></> },
  ];
  const openSrc = (x) => { if (x.unread) onRead([x.ref]); app.openSlide(x.slideId); };
  const runCols = [
    { key: 'at', label: '时间', type: 'date', render: (r) => fmtTime(r.at) },
    { key: 'mode', label: '方式', filterValue: (r) => MODE_NAME[r.mode] || r.mode, render: (r) => MODE_NAME[r.mode] || r.mode },
    { key: 'added', label: '新资料（页）', type: 'number' },
    { key: 'newItems', label: '新补充（条）', type: 'number', render: (r) => (r.mode === 'update' ? r.newItems || 0 : '') },
    { key: 'items', label: '条目', type: 'number' },
    { key: 'engine', label: '整理方式' },
    { key: 'ms', label: '用时', type: 'number', render: (r) => secs(r.ms) },
  ];
  return (
    <div className="pano-detail">
      <div className="pano-bar">
        <b className="pano-title" title={p.topic}>🗺 {tx(p.title, lang) || p.topic}</b>
        <div className="seg">{[['zh', '中文'], ['en', 'English']].map(([k, l]) => <button key={k} className={lang === k ? 'on' : ''} onClick={() => onLang(k)}>{l}</button>)}</div>
        <TrChip tr={tr} onRetry={onRetryTr} />
        <div className="spacer" />
        <WaitTip w={waits} />
        <button className="btn" disabled={running} onClick={onUpdate}>↻ 增量补充</button>
        <button className="btn" disabled={running} onClick={onRebuild}>⟳ 全部重建</button>
        <ExportMenu disabled={!!firstWait(waits)} onExport={onExport} items={EXPORTS} />
        <button className="btn tiny ghost" title="在资源管理器中显示" onClick={() => api.showItem(p.dir)}>📂</button>
        <button className="btn tiny ghost" title="删除" disabled={running} onClick={onDelete}>🗑</button>
      </div>
      {mine && <div className="pano-live"><span className="spin" /> {st.label}… <span className="muted small">{(st.feed[st.feed.length - 1] || {}).text}</span><div className="spacer" /><button className="btn small" onClick={() => api.panoCancel()}>⏹ 中止</button></div>}
      <div className="tabs">
        {[['map', '🗺 全景图', unread], ['biz', '🏢 业务架构', s.unreadBiz], ['tech', '🧩 技术架构', s.unreadTech], ['src', `📚 来源（${s.sources}）`, srcUnread], ['log', '🧾 过程', 0]].map(([k, l, n]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}{n ? <span className="pano-dot">{n}</span> : null}</button>)}
      </div>
      {tab === 'map' && (
        <div className="pano-body">
          {tx(p.summary, lang) && <div className="pano-sum">{tx(p.summary, lang)}</div>}
          <div className="pano-stats">
            <span className="chip link" onClick={() => { setBlankOnly(false); setNewOnly(false); }}><b>{s.dims}</b> {L.dims}</span>
            <span className="chip link" onClick={() => { setBlankOnly(false); setNewOnly(false); }}><b>{s.items}</b> {L.items}</span>
            <span className={`chip link ${blankOnly ? 'on' : ''}`} onClick={() => setBlankOnly(!blankOnly)}><b>{s.blanks}</b> {L.blanks}</span>
            <span className="chip link" onClick={() => setTab('src')}><b>{s.sources}</b> {L.sources}</span>
            <span className="chip link" onClick={() => setTab('src')}><b>{s.files}</b> {L.files}</span>
            {(unread > 0 || srcUnread > 0) && <>
              <span className={`chip link pano-newchip ${newOnly ? 'on' : ''}`} onClick={() => setNewOnly(!newOnly)}><b>{unread}</b> {L.fresh}</span>
              <button className="btn tiny ghost" onClick={() => onRead(null)}>✓ 全部已读</button>
            </>}
            <span className="muted small">{p.engine} · {fmtTime(p.updated)}</span>
          </div>
          <div className="pano-grid">
            {dims.map(({ d, k }) => {
              const items = d.items || [];
              const nNew = items.filter((it) => it.unread).length;
              return (
                <section key={k} className={`pano-card${items.length ? '' : ' empty'}`}>
                  {nNew > 0 && <span className="pano-corner" title="增量补充的未读条目">{nNew}</span>}
                  <h4><span className="pano-no">{k + 1}</span>{tx(d.name, lang)}<span className="pano-n">{items.length}</span></h4>
                  {items.length ? (
                    <ul>{items.map((it, j) => (newOnly && !it.unread ? null : (
                      <li key={j} className={it.unread ? 'unread' : ''} onClick={it.unread ? () => onRead([`d${k}i${j}`]) : undefined}>
                        {it.unread ? <span className="pano-new" title="增量补充（点击标为已读）">新</span> : null}{tx(it.text, lang)}{(it.refs || []).map((r) => { const x = srcByRef.get(r); return <span key={r} className={`pano-ref${x && x.unread ? ' fresh' : ''}`} title={x ? `${x.fileName} · 第 ${x.idx} 页 · ${x.title || ''}` : r} onClick={(e) => { e.stopPropagation(); if (it.unread) onRead([`d${k}i${j}`]); openRef(r); }}>{r}</span>; })}
                      </li>
                    )))}</ul>
                  ) : <div className="pano-blank">{L.blank}</div>}
                </section>
              );
            })}
          </div>
        </div>
      )}
      {(tab === 'biz' || tab === 'tech') && (s.hasArch ? <div className="pano-arch"><ArchView p={p} kind={tab} lang={lang} waits={waits} onRead={onRead} /></div> : (
        <div className="pano-noarch">
          <div className="pano-blank">{L.blank}</div>
          <WaitBtn className="btn primary" waits={genWait} onClick={onArch}>🏗 生成架构图</WaitBtn>
        </div>
      ))}
      {tab === 'src' && <DataTable id="panoSrc" sessionKey={`panoSrc-${p.id}`} key={p.id} columns={srcCols} rows={p.sources || []} rowKey={(x) => x.ref} rowClass={(x) => (x.unread ? 'pano-row-new' : '')} onRowClick={openSrc} empty="没有来源" />}
      {tab === 'log' && (
        <div className="pano-log">
          <DataTable id="panoRuns" sessionKey={`panoRuns-${p.id}`} key={p.id} columns={runCols} rows={[...(p.runs || [])].reverse()} rowKey={(r) => r.at} empty="没有记录" />
          {st && st.feed && st.feed.length > 0 && (!st.id || st.id === p.id) && <Feed feed={st.feed} />}
        </div>
      )}
    </div>
  );
}
