import React, { useCallback, useEffect, useState } from 'react';
import { GET, Item, POST, Source, Term, api } from '../api';
import { useApp, useEvent } from '../store';
import { DataTable, Col } from '../components/DataTable';
import { BackButton, Empty, Modal, PageHelp, SourceStatus, Stat, Switch } from '../components/ui';
import { SITE_MAP_OK, LANG_NAME, LangSelect, LanguagePicker, SourceEditor, SourceSug, TermEditor, TermSug, VendorEditor, VendorSug, useAiCall, vendorTerms } from '../components/Suggest';
import { SOURCE_TYPES, ago, fmtTime, KIND_LABEL } from '../lib/format';
import { MediaCoverageDialog, useMediaCoverage } from '../components/MediaCoverage';

export const useTopic = (id?: number) => { const { topics } = useApp(); return topics.find((t) => t.id === id); };

function useList<T>(path: string | null, deps: any[] = []) {
  const [rows, setRows] = useState<T[]>([]); const [loaded, setLoaded] = useState(false);
  const load = useCallback(async () => { if (!path) return; setRows(await GET<T[]>(path)); setLoaded(true); }, [path]);
  useEffect(() => { load(); }, [load, ...deps]); // eslint-disable-line
  return { rows, load, loaded, setRows };
}
export { useList };
const parseLangs = (s?: string) => { try { return JSON.parse(s || '[]') as string[]; } catch { return []; } };

// ---------------------------------------------------------------- overview
export function TopicOverview({ topicId }: { topicId: number }) {
  const t = useTopic(topicId); const { go, toast, state, refreshTopics, confirm } = useApp();
  const updates = useList<Item>(`/api/items?topicId=${topicId}&scope=updates`, [t?.update_count]);
  const sources = useList<Source>(`/api/topics/${topicId}/sources`, [t?.ready_count, t?.source_count]);
  const [editing, setEditing] = useState(false); const [name, setName] = useState(''); const [desc, setDesc] = useState('');
  if (!t) return <div className="page"><Empty title="主题不存在或已删除" /></div>;
  const start = async (type: 'baseline' | 'check') => {
    try { const r = await POST('/api/runs', { type, topicId }); go({ name: 'run', topicId, params: { id: r.id } }, { remember: true }); } catch (e: any) { toast('warn', e.message); }
  };
  const save = async () => { await api('PATCH', `/api/topics/${topicId}`, { name, description: desc }); setEditing(false); refreshTopics(); };
  const del = async () => { if (await confirm(`将主题“${t.name}”移入回收站？可在回收站恢复。`, { danger: true, ok: '移入回收站' })) { await api('DELETE', `/api/topics/${topicId}`); refreshTopics(); go({ name: 'dashboard' }); toast('info', `主题“${t.name}”已移入回收站`, { target: { view: 'recycle' } }); } };
  const pending = t.source_count - t.ready_count;
  return (
    <div className="page">
      <div className="page-head">
        <BackButton />
        {editing ? <><input className="input" value={name} onChange={(e) => setName(e.target.value)} /><input className="input" style={{ width: 360 }} value={desc} placeholder="说明" onChange={(e) => setDesc(e.target.value)} /><button className="btn primary sm" onClick={save}>保存</button><button className="btn sm" onClick={() => setEditing(false)}>取消</button></>
          : <><h1>{t.name}</h1><span className="sub">{t.description}</span><button className="btn xs ghost" onClick={() => { setName(t.name); setDesc(t.description); setEditing(true); }}>✎</button></>}
        <span className="spacer" />
        <button className="btn" onClick={() => start('baseline')} disabled={!pending}>建立基线{pending ? `（${pending} 个待建）` : ''}</button>
        <button className="btn primary" onClick={() => start('check')} disabled={!t.ready_count}>▶ 立即检查</button>
        <button className="btn ghost" title="删除主题" onClick={del}>🗑</button>
      </div>
      <div className="stats">
        <Stat k="跟踪词" v={t.term_count} unit="个" onClick={() => go({ name: 'terms', topicId }, { remember: true })} />
        <Stat k="监测源" v={`${t.ready_count}/${t.source_count}`} unit="已建基线" onClick={() => go({ name: 'sources', topicId }, { remember: true })} />
        <Stat k="基线内容" v={t.baseline_count} unit="项" onClick={() => go({ name: 'library', topicId }, { remember: true })} />
        <Stat k="公开文档" v={t.doc_count} unit="份" onClick={() => go({ name: 'library', topicId, params: { kind: 'doc' } }, { remember: true })} />
        <Stat k="新动态" v={t.update_count} unit="条" mc="var(--ok)" onClick={() => go({ name: 'updates', topicId }, { remember: true })} />
        <Stat k="未读" v={t.unread_count} unit="条" mc="var(--danger)" onClick={() => go({ name: 'updates', topicId, params: { unread: true } }, { remember: true })} />
      </div>
      <div className="muted small" style={{ marginTop: 8 }}>最近检查：{ago(t.last_checked)} · 下次定时检查：{state?.schedule.next ? fmtTime(state.schedule.next) : '未开启'}</div>
      {!t.source_count && <div className="callout" style={{ marginTop: 14 }}>还没有监测源。<button className="btn sm primary" onClick={() => go({ name: 'sources', topicId })}>去添加监测范围</button></div>}
      <div className="section-rule">最新动态<span className="r"><a onClick={() => go({ name: 'updates', topicId }, { remember: true })}>查看全部 →</a></span></div>
      {updates.rows.length ? (
        <div className="card" style={{ padding: 0 }}>
          {updates.rows.slice(0, 8).map((i) => (
            <div key={i.id} className="src-row" onClick={() => go({ name: 'item', topicId, params: { id: i.id, list: updates.rows.map((x) => x.id) } }, { remember: true })}>
              <div className="row" style={{ flexWrap: 'nowrap' }}>{!i.read && <span className="dot err" />}<b className="grow ellipsis">{i.title}</b><span className="muted small nowrap">{i.source_name} · {fmtTime(i.first_seen)}</span></div>
              <div className="muted small cell-2" style={{ marginTop: 2 }}>{i.summary}</div>
            </div>
          ))}
        </div>
      ) : <div className="muted">暂无新动态。基线建立后，每次检查发现的新文章、新文档与页面更新会出现在这里。</div>}
      <div className="section-rule">各来源基线小结</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: 10 }}>
        {sources.rows.map((s) => (
          <div key={s.id} className="card" style={{ cursor: 'pointer' }} onClick={() => go({ name: 'library', topicId, params: { sourceId: s.id } }, { remember: true })}>
            <div className="row" style={{ flexWrap: 'nowrap' }}><b className="grow ellipsis">{s.name}</b><SourceStatus s={s.status} note={s.status_note} /></div>
            <div className="muted small ellipsis">{SOURCE_TYPES[s.type] || s.type} · {s.page_count} 页 · {s.doc_count} 文档 · {s.update_count} 新动态</div>
            <div className="small pre cell-2" style={{ marginTop: 6, WebkitLineClamp: 4 } as any}>{s.summary || s.status_note || s.last_error || '尚未建立基线'}</div>
          </div>
        ))}
      </div>
      <PageHelp title="主题概览" guideAnchor="主题概览">
        <ul><li>每个统计卡片都可点击，进入对应清单。</li><li>“建立基线”只处理尚未建立基线的监测源；“立即检查”对已建基线的来源做增量检查。</li><li>点击来源卡片查看该来源采集到的页面与文档。</li></ul>
      </PageHelp>
    </div>
  );
}

// ---------------------------------------------------------------- terms
export function TermsPage({ topicId }: { topicId: number }) {
  const t = useTopic(topicId); const { refreshTopics, toast } = useApp();
  const { rows, load, setRows } = useList<Term>(`/api/topics/${topicId}/terms`);
  const [tab, setTab] = useState<'entity' | 'vendor'>('entity');
  const [sug, setSug] = useState<{ terms: TermSug[]; vendors: VendorSug[] } | null>(null); const [edit, setEdit] = useState<Term | null>(null);
  const [langs, setLangsState] = useState<string[]>([]); const [suggested, setSuggested] = useState<string[]>([]);
  useEffect(() => { if (t) setLangsState(parseLangs(t.languages)); }, [t?.languages]); // eslint-disable-line
  const setLangs = async (v: string[]) => { setLangsState(v); await api('PATCH', `/api/topics/${topicId}`, { languages: v }); refreshTopics(); };
  const ai = useAiCall();
  const reload = () => { load(); refreshTopics(); };
  const ents = rows.filter((r) => r.role !== 'vendor'); const vends = rows.filter((r) => r.role === 'vendor');
  const covered = new Set(ents.map((r) => r.lang).filter(Boolean)); const missing = langs.filter((c) => !covered.has(c));
  const openAi = async (only?: string[]) => {
    setSug({ terms: [], vendors: [] });
    const r = await ai.call<{ terms: TermSug[]; vendors: VendorSug[]; suggestedLanguages: string[] }>(`/api/topics/${topicId}/expand`, only ? { languages: only, only: true } : { languages: langs });
    if (r) { setSuggested(r.suggestedLanguages || []); setSug({ terms: r.terms.map((x) => ({ ...x, on: !x.exists, origin: 'ai' })), vendors: (r.vendors || []).map((x) => ({ ...x, on: !x.exists, origin: 'ai' })) }); refreshTopics(); }
  };
  const saveSug = async () => {
    const pick = (sug?.terms || []).filter((x) => x.on && !x.exists); const v = vendorTerms(sug?.vendors || []);
    let n = 0; if (pick.length) n += (await POST<{ added: number }>(`/api/topics/${topicId}/terms`, { terms: pick })).added;
    if (v.length) n += (await POST<{ added: number }>(`/api/topics/${topicId}/terms`, { terms: v })).added;
    toast('success', `已添加 ${n} 项`, { topicId }); setSug(null); reload();
  };
  const patch = async (id: number, body: Partial<Term>) => { await api('PATCH', `/api/terms/${id}`, body); load(); };
  const batch = async (sel: Term[], on: boolean) => { await POST('/api/terms/batch', { ids: sel.map((r) => r.id), patch: { enabled: on } }); load(); };
  const reorder = async (keys: (string | number)[], subset: Term[]) => {
    // keep the other tab's rows where they are; reorder only this tab's rows
    const others = rows.filter((r) => !subset.includes(r)).map((r) => r.id);
    const next = await POST<Term[]>(`/api/topics/${topicId}/terms/order`, { ids: [...keys, ...others] }); setRows(next);
  };
  const enabledCol: Col<Term> = { key: 'enabled', title: '启用', width: 70, value: (r) => (r.enabled ? '是' : '否'), render: (r) => <Switch on={!!r.enabled} onChange={(v) => patch(r.id, { enabled: v ? 1 : 0 })} />, bulkToggle: batch };
  const originCol: Col<Term> = { key: 'origin', title: '来源', width: 70, value: (r) => (r.origin === 'ai' ? 'AI' : '手工'), render: (r) => <span className={`tag ${r.origin === 'ai' ? '' : 't3'}`}>{r.origin === 'ai' ? 'AI' : '手工'}</span> };
  const cols: Col<Term>[] = [
    { key: 'term', title: '跟踪词', width: 220, render: (r) => <b>{r.term}</b> },
    { key: 'lang', title: '语言', width: 90, value: (r) => LANG_NAME[r.lang] || r.lang || '（未标注）' }, { key: 'kind', title: '类型', width: 90 },
    originCol, { key: 'note', title: '说明', width: 240 }, enabledCol,
    { key: 'created_at', title: '添加时间', width: 140, type: 'date', render: (r) => fmtTime(r.created_at), hidden: true },
  ];
  const vcols: Col<Term>[] = [
    { key: 'term', title: '厂商', width: 180, render: (r) => <b>{r.term}</b> }, { key: 'kind', title: '类别', width: 100 },
    { key: 'note', title: '与监测对象的关系', width: 220 },
    { key: 'website', title: '官网 / 新闻页', width: 260, render: (r) => (r.website ? <a className="cell-clip" style={{ display: 'block' }} href={r.website} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>{r.website}</a> : null) },
    originCol, enabledCol,
  ];
  const bulk = (sel: Term[], clear: () => void) => <button className="btn xs danger" onClick={async () => { await POST('/api/terms/delete', { ids: sel.map((r) => r.id) }); toast('info', `${sel.length} 项已移入回收站`, { target: { view: 'recycle' } }); clear(); reload(); }}>🗑 删除</button>;
  return (
    <div className="page fill">
      <div className="page-head"><BackButton /><h1>跟踪词</h1><span className="sub">{t?.name}{t?.country ? ` · ${t.country}` : ''}</span><span className="spacer" />
        <button className="btn" onClick={() => setSug({ terms: [], vendors: [] })}>＋ 手工添加</button>
        <button className="btn" onClick={() => openAi(missing)} disabled={!missing.length || ai.busy} title={missing.length ? `补充：${missing.map((c) => LANG_NAME[c]).join('、')}` : '所选语言都已有跟踪词'}>按所选语言补充{missing.length ? `（${missing.length}）` : ''}</button>
        <button className="btn primary" onClick={() => openAi()} disabled={ai.busy}>🤖 AI 解析补全</button>
      </div>
      <div className="card" style={{ marginBottom: 10, padding: '8px 12px' }}><LanguagePicker value={langs} onChange={setLangs} suggested={suggested} country={t?.country} /></div>
      {ai.status && !sug && <div style={{ marginBottom: 10 }}>{ai.status}</div>}
      <div className="tabs"><button className={tab === 'entity' ? 'on' : ''} onClick={() => setTab('entity')}>跟踪词（{ents.length}）</button><button className={tab === 'vendor' ? 'on' : ''} onClick={() => setTab('vendor')}>相关厂商（{vends.length}）</button></div>
      <div className="tab-body" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {tab === 'entity'
          ? <DataTable key="e" id="terms" rows={ents} columns={cols} rowKey={(r) => r.id} selectable onOpen={(r) => setEdit(r)} bulk={bulk} reorder={(k) => reorder(k, ents)} />
          : <DataTable key="v" id="vendors" rows={vends} columns={vcols} rowKey={(r) => r.id} selectable onOpen={(r) => setEdit(r)} bulk={bulk} reorder={(k) => reorder(k, vends)}
              empty={<Empty icon="🏢" title="还没有相关厂商">“AI 解析补全”会同时给出与监测对象有合作的厂商（如 ICT 厂商 Cisco），也可手工添加</Empty>} />}
      </div>
      {sug && (
        <Modal title="补充跟踪词与相关厂商" size="wide" onClose={() => setSug(null)} foot={<><button className="btn" onClick={() => setSug(null)}>取消</button><button className="btn primary" onClick={saveSug} disabled={!sug.terms.some((x) => x.on && !x.exists) && !vendorTerms(sug.vendors).length}>加入清单</button></>}>
          {ai.status && <div style={{ marginBottom: 10 }}>{ai.status}</div>}
          <TermEditor list={sug.terms} setList={(l) => setSug({ ...sug, terms: l })} langs={langs} />
          <div className="section-rule">相关厂商</div>
          <VendorEditor list={sug.vendors} setList={(l) => setSug({ ...sug, vendors: l })} />
        </Modal>
      )}
      {edit && (
        <Modal title={edit.role === 'vendor' ? '编辑相关厂商' : '编辑跟踪词'} size="small" onClose={() => setEdit(null)} foot={<><button className="btn" onClick={() => setEdit(null)}>取消</button><button className="btn primary" onClick={async () => { await patch(edit.id, edit); setEdit(null); }}>保存</button></>}>
          {(edit.role === 'vendor' ? (['term', 'kind', 'note', 'website'] as const) : (['term', 'kind', 'note'] as const)).map((k) => (
            <div className="field" key={k} style={{ gridTemplateColumns: '80px 1fr' }}><label>{{ term: edit.role === 'vendor' ? '厂商' : '跟踪词', kind: edit.role === 'vendor' ? '类别' : '类型', note: edit.role === 'vendor' ? '关系' : '说明', website: '官网' }[k]}</label><input className="input" value={(edit as any)[k] || ''} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} /></div>
          ))}
          {edit.role !== 'vendor' && <div className="field" style={{ gridTemplateColumns: '80px 1fr' }}><label>语言</label><LangSelect value={edit.lang} onChange={(v) => setEdit({ ...edit, lang: v })} /></div>}
        </Modal>
      )}
      <PageHelp title="跟踪词" guideAnchor="跟踪词">
        <ul><li>跟踪词用于判断内容是否与主题相关（命中词标签、“仅命中词才通知”的过滤）；相关厂商只用于生成监测范围，不参与匹配。</li><li>上方选择监测语言（AI 按所属国家给出“建议”），再点“按所选语言补充”。</li><li>拖动行首 ⋮⋮ 调整顺序（清除排序和筛选后可用）。</li><li>勾选多行后可批量“启用 开 / 关”或删除。</li><li>短代码（如 THY、TK）按整词、区分大小写匹配，减少误报。</li></ul>
      </PageHelp>
    </div>
  );
}

// ---------------------------------------------------------------- sources
export function SourcesPage({ topicId }: { topicId: number }) {
  const t = useTopic(topicId); const { refreshTopics, toast, go, confirm } = useApp();
  const { rows, load } = useList<Source>(`/api/topics/${topicId}/sources`);
  const [sug, setSug] = useState<SourceSug[] | null>(null); const [edit, setEdit] = useState<Source | null>(null);
  const ai = useAiCall();
  const mc = useMediaCoverage(topicId); const [mediaOpen, setMediaOpen] = useState(false);
  useEvent('run.progress', () => load());
  const reload = () => { load(); refreshTopics(); mc.reload(); };
  const openAi = async () => { setSug([]); const r = await ai.call<{ sources: SourceSug[] }>(`/api/topics/${topicId}/propose-sources`); if (r) setSug(r.sources.map((x) => ({ ...x, on: !x.exists }))); };
  const saveSug = async () => { const pick = (sug || []).filter((x) => x.on && !x.exists); const r = await POST<{ added: number }>(`/api/topics/${topicId}/sources`, { sources: pick }); toast('success', `已添加 ${r.added} 个监测源`, { topicId }); setSug(null); reload(); };
  const patch = async (id: number, body: Partial<Source>) => { await api('PATCH', `/api/sources/${id}`, body); load(); };
  const batch = async (sel: Source[], p: Record<string, boolean>) => { await POST('/api/sources/batch', { ids: sel.map((r) => r.id), patch: p }); load(); };
  const runOn = async (type: 'baseline' | 'check', ids: number[]) => {
    try { const r = await POST('/api/runs', { type, sourceIds: ids, topicId }); go({ name: 'run', topicId, params: { id: r.id } }, { remember: true }); } catch (e: any) { toast('warn', e.message); }
  };
  const cols: Col<Source>[] = [
    { key: 'name', title: '名称', width: 200, render: (r) => <b>{r.name}</b> },
    { key: 'url', title: '网址', width: 260, render: (r) => <a className="cell-clip" style={{ display: 'block' }} href={r.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title={r.url}>{r.url}</a> },
    { key: 'type', title: '类型', width: 100, value: (r) => SOURCE_TYPES[r.type] || r.type },
    { key: 'category', title: '类别', width: 100 },
    { key: 'status', title: '状态', width: 90, value: (r) => r.status, render: (r) => <SourceStatus s={r.status} note={r.status_note || r.last_error} /> },
    { key: 'keyword_filter', title: '仅命中词通知', width: 110, value: (r) => (r.keyword_filter ? '是' : '否'), render: (r) => <Switch on={!!r.keyword_filter} onChange={(v) => patch(r.id, { keyword_filter: v ? 1 : 0 })} />, bulkToggle: (sel, on) => batch(sel, { keyword_filter: on }) },
    { key: 'site_map', title: '网站结构图', width: 100, value: (r) => (r.site_map ? '是' : '否'), render: (r) => (SITE_MAP_OK(r.type) ? <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}><Switch on={!!r.site_map} title="建立网站结构图，每次检查标出结构变化" onChange={(v) => patch(r.id, { site_map: v ? 1 : 0 })} />{!!r.site_map && <a title="查看网站结构图" onClick={(e) => { e.stopPropagation(); go({ name: 'sitemap', topicId, params: { sourceId: r.id } }, { remember: true }); }}>🗺{r.site_last_changes ? <span className="badge" style={{ marginLeft: 3 }}>{r.site_last_changes}</span> : null}</a>}</span> : <span className="muted small">—</span>), bulkToggle: (sel, on) => batch(sel.filter((x) => SITE_MAP_OK(x.type)), { site_map: on }) },
    { key: 'enabled', title: '启用', width: 64, value: (r) => (r.enabled ? '是' : '否'), render: (r) => <Switch on={!!r.enabled} onChange={(v) => patch(r.id, { enabled: v ? 1 : 0 })} />, bulkToggle: (sel, on) => batch(sel, { enabled: on }) },
    { key: 'page_count', title: '页面', width: 64, type: 'number', render: (r) => <a onClick={(e) => { e.stopPropagation(); go({ name: 'library', topicId, params: { sourceId: r.id } }, { remember: true }); }}>{r.page_count}</a> },
    { key: 'doc_count', title: '文档', width: 64, type: 'number', render: (r) => <a onClick={(e) => { e.stopPropagation(); go({ name: 'library', topicId, params: { sourceId: r.id, kind: 'doc' } }, { remember: true }); }}>{r.doc_count}</a> },
    { key: 'update_count', title: '新动态', width: 70, type: 'number', render: (r) => <a onClick={(e) => { e.stopPropagation(); go({ name: 'updates', topicId, params: { sourceId: r.id } }, { remember: true }); }}>{r.update_count}</a> },
    { key: 'origin', title: '来源', width: 64, value: (r) => ({ ai: 'AI', auto: '自动', manual: '手工' } as any)[r.origin] || r.origin },
    { key: 'baseline_at', title: '基线时间', width: 130, type: 'date', render: (r) => fmtTime(r.baseline_at) },
    { key: 'last_checked', title: '最近检查', width: 130, type: 'date', render: (r) => fmtTime(r.last_checked) },
    { key: 'last_error', title: '错误/备注', width: 220, value: (r) => r.last_error || r.status_note, hidden: true },
    { key: 'reason', title: '跟踪理由', width: 220, hidden: true },
  ];
  return (
    <div className="page fill">
      <div className="page-head"><BackButton /><h1>监测范围</h1><span className="sub">{t?.name}</span><span className="spacer" />
        <button className="btn" onClick={() => setSug([])}>＋ 手工添加</button>
        <button className="btn" onClick={openAi}>🤖 AI 生成/补充</button>
        {mc.media && <button className={`btn ${mc.covered < mc.total ? 'warn-soft' : ''}`} onClick={() => setMediaOpen(true)} title="所属国家主流媒体、航空 / 机场与 ICT 行业媒体、国际通讯社的覆盖情况">📰 媒体覆盖 {mc.covered}/{mc.total}</button>}
        <button className="btn primary" onClick={() => runOn('baseline', rows.filter((r) => r.status !== 'ready' && r.enabled).map((r) => r.id))} disabled={!rows.some((r) => r.status !== 'ready' && r.enabled)}>建立基线</button>
      </div>
      <DataTable id="sources" rows={rows} columns={cols} rowKey={(r) => r.id} selectable onOpen={(r) => setEdit(r)}
        empty={<Empty icon="🌐" title="还没有监测源"><button className="btn primary" onClick={openAi}>🤖 AI 生成监测范围</button></Empty>}
        bulk={(sel, clear) => <>
          <button className="btn xs" onClick={() => { runOn('baseline', sel.map((r) => r.id)); clear(); }}>{sel.some((r) => r.status === 'ready') ? '重建基线' : '建立基线'}</button>
          <button className="btn xs" onClick={() => { runOn('check', sel.filter((r) => r.status === 'ready').map((r) => r.id)); clear(); }}>立即检查</button>
          <button className="btn xs danger" onClick={async () => { if (!(await confirm(`将 ${sel.length} 个监测源移入回收站？`, { danger: true }))) return; await POST('/api/sources/delete', { ids: sel.map((r) => r.id) }); toast('info', `${sel.length} 个监测源已移入回收站`, { target: { view: 'recycle' } }); clear(); reload(); }}>🗑 删除</button>
        </>} />
      {mediaOpen && mc.media && <MediaCoverageDialog topicId={topicId} media={mc.media} onClose={() => setMediaOpen(false)} onDone={() => { reload(); }} />}
      {sug && (
        <Modal title="添加监测源" size="wide" onClose={() => setSug(null)} foot={<><button className="btn" onClick={() => setSug(null)}>取消</button><button className="btn primary" onClick={saveSug} disabled={!sug.some((x) => x.on && !x.exists)}>加入监测范围</button></>}>
          {ai.status && <div style={{ marginBottom: 10 }}>{ai.status}</div>}
          <SourceEditor list={sug} setList={setSug} />
        </Modal>
      )}
      {edit && <SourceEdit s={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
      <PageHelp title="监测范围" guideAnchor="监测范围">
        <ul><li>每行是一个监测源：官网、新闻页、社媒、行业媒体、供应商等。</li><li>“仅命中词通知”开启时，只有内容提到跟踪词才会作为新动态通知（适合 ICT 供应商、媒体）。</li><li>LinkedIn / Facebook 等社交平台需登录，无法直接抓取，状态会显示“受限”；可在编辑中填入 RSS 订阅地址。</li><li>点击一行编辑；勾选后可批量建立/重建基线、检查、停用、删除。</li></ul>
      </PageHelp>
    </div>
  );
}

function SourceEdit({ s, onClose, onSaved }: { s: Source; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ ...s }); const { toast } = useApp();
  const save = async () => { try { await api('PATCH', `/api/sources/${s.id}`, f); onSaved(); } catch (e: any) { toast('error', e.message); } };
  const row = (label: string, el: React.ReactNode, hint?: string) => <div className="field"><label>{label}</label><div>{el}{hint && <div className="hint">{hint}</div>}</div></div>;
  return (
    <Modal title={`编辑监测源：${s.name}`} onClose={onClose} foot={<><button className="btn" onClick={onClose}>取消</button><button className="btn primary" onClick={save}>保存</button></>}>
      {row('名称', <input className="input" style={{ width: '100%' }} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />)}
      {row('网址', <input className="input" style={{ width: '100%' }} value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} />, '修改网址后需要重建基线')}
      {row('类型', <select className="input" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{Object.entries(SOURCE_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>)}
      {row('类别', <input className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} />)}
      {row('RSS 订阅地址', <input className="input" style={{ width: '100%' }} value={f.feed_url} placeholder="可选；社交平台可填 RSSHub 等桥接地址" onChange={(e) => setF({ ...f, feed_url: e.target.value })} />, '填写后按订阅源方式监测')}
      {row('仅命中词通知', <Switch on={!!f.keyword_filter} onChange={(v) => setF({ ...f, keyword_filter: v ? 1 : 0 })} />)}
      {SITE_MAP_OK(f.type) && row('网站结构图', <Switch on={!!f.site_map} onChange={(v) => setF({ ...f, site_map: v ? 1 : 0 })} />)}
      {row('最多页面数', <input className="input" type="number" value={f.max_pages ?? ''} placeholder="默认（见设置）" onChange={(e) => setF({ ...f, max_pages: e.target.value ? Number(e.target.value) : null })} />)}
      {row('抓取深度', <input className="input" type="number" value={f.max_depth ?? ''} placeholder="默认（见设置）" onChange={(e) => setF({ ...f, max_depth: e.target.value === '' ? null : Number(e.target.value) })} />)}
      {s.watch_urls.length > 0 && row('每日检查地址', <div className="small">{s.watch_urls.map((w) => <div key={w.url} className="ellipsis"><span className="tag">{{ page: '页面', feed: '订阅', sitemap: '站点地图' }[w.kind] || w.kind}</span>{w.url}</div>)}</div>)}
      {(s.status_note || s.last_error) && row('备注', <div className="small muted">{s.status_note || s.last_error}</div>)}
      {s.reason && row('跟踪理由', <div className="small muted">{s.reason}</div>)}
    </Modal>
  );
}

export { KIND_LABEL };
