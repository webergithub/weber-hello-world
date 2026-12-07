// Task wizard — the one unified view for creating a monitoring task AND for revisiting an existing one
// (sidebar: topic → 🧭 任务向导). Steps: keyword → tracking terms + languages + related vendors → monitoring scope → baseline.
import React, { useEffect, useMemo, useState } from 'react';
import { GET, POST, Source, Term, Topic, api } from '../api';
import { useApp } from '../store';
import { PageHelp } from '../components/ui';
import { LanguagePicker, LANG_NAME, SourceEditor, SourceSug, TermEditor, TermSug, VendorEditor, VendorSug, useAiCall, vendorTerms } from '../components/Suggest';

const EXAMPLES = ['土航', '汉莎航空', '迪拜机场', 'SITA', '阿联酋航空', '新加坡樟宜机场'];
type Expand = { canonical: string; description: string; country: string; countryCode: string; suggestedLanguages: string[]; terms: TermSug[]; vendors: VendorSug[] };
const parseLangs = (s?: string) => { try { return JSON.parse(s || '[]') as string[]; } catch { return []; } };

export function NewTopic({ manual, topicId, startStep }: { manual?: boolean; topicId?: number; startStep?: number }) {
  const { go, refreshTopics, toast, state } = useApp();
  const [step, setStep] = useState(topicId ? -1 : 0);
  const [input, setInput] = useState(''); const [hint, setHint] = useState('');
  const [topic, setTopic] = useState<Topic | null>(null);
  const [terms, setTerms] = useState<TermSug[]>([]);
  const [vendors, setVendors] = useState<VendorSug[]>([]);
  const [sources, setSources] = useState<SourceSug[]>([]);
  const [langs, setLangs] = useState<string[]>([]);
  const [suggested, setSuggested] = useState<string[]>([]);
  const [meta, setMeta] = useState<{ canonical?: string; description?: string; country?: string }>({});
  const ai = useAiCall();

  /** load an existing task: its terms / vendors / sources appear as “已在清单中” rows */
  const loadExisting = async (id: number, toStep?: number) => {
    const [t, ts, ss] = await Promise.all([GET<Topic>(`/api/topics/${id}`), GET<Term[]>(`/api/topics/${id}/terms`), GET<Source[]>(`/api/topics/${id}/sources`)]);
    setTopic(t); setLangs(parseLangs(t.languages)); setMeta({ description: t.description, country: t.country });
    setTerms(ts.filter((x) => x.role !== 'vendor').map((x) => ({ term: x.term, lang: x.lang, kind: x.kind, note: x.note, origin: x.origin, exists: true })));
    setVendors(ts.filter((x) => x.role === 'vendor').map((x) => ({ name: x.term, category: x.kind, relation: x.note, website: x.website, origin: x.origin, exists: true })));
    setSources(ss.map((x) => ({ name: x.name, url: x.url, type: x.type, category: x.category, reason: x.reason, keyword_filter: !!x.keyword_filter, origin: x.origin, exists: true })));
    setStep(toStep ?? (ts.length <= 1 ? 1 : !ss.length ? 2 : ss.some((x) => x.status !== 'ready') ? 3 : 1));
    return { t, ts, ss };
  };
  useEffect(() => { if (topicId) loadExisting(topicId, startStep); }, [topicId]); // eslint-disable-line

  const create = async (kw = input) => {
    if (!kw.trim()) return;
    const t = await POST<Topic>('/api/topics', { input: kw.trim() });
    if (hint) await api('PATCH', `/api/topics/${t.id}`, { description: hint });
    refreshTopics();
    await loadExisting(t.id, 1);
    if (!manual) expand(t.id);
  };
  const merge = (r: Expand) => {
    setMeta({ canonical: r.canonical, description: r.description, country: r.countryCode ? `${r.country}（${r.countryCode}）` : r.country });
    setSuggested(r.suggestedLanguages || []);
    setLangs((cur) => (cur.length ? cur : r.suggestedLanguages || []));
    setTerms((cur) => { const have = new Set(cur.map((x) => x.term.toLowerCase())); return [...cur, ...r.terms.filter((x) => !have.has(x.term.toLowerCase())).map((x) => ({ ...x, on: !x.exists, origin: 'ai' }))]; });
    if (r.vendors?.length) setVendors((cur) => { const have = new Set(cur.map((x) => x.name.toLowerCase())); return [...cur, ...r.vendors.filter((x) => !have.has(x.name.toLowerCase())).map((x) => ({ ...x, on: !x.exists, origin: 'ai' }))]; });
  };
  const expand = async (id = topic!.id, only?: string[]) => {
    const r = await ai.call<Expand>(`/api/topics/${id}/expand`, only ? { languages: only, only: true } : { hint });
    if (r) { merge(r); refreshTopics(); }
  };
  const covered = useMemo(() => new Set(terms.map((x) => x.lang).filter(Boolean)), [terms]);
  const missingLangs = langs.filter((c) => !covered.has(c));

  const saveTerms = async () => {
    const pick = terms.filter((x) => x.on && !x.exists);
    await api('PATCH', `/api/topics/${topic!.id}`, { languages: langs });
    if (pick.length) await POST(`/api/topics/${topic!.id}/terms`, { terms: pick });
    const v = vendorTerms(vendors); if (v.length) await POST(`/api/topics/${topic!.id}/terms`, { terms: v });
    toast('success', `已保存 ${pick.length} 个跟踪词${v.length ? `、${v.length} 个相关厂商` : ''}`, { topicId: topic!.id, category: '跟踪词' });
    refreshTopics();
    const { ss } = await loadExisting(topic!.id, 2);
    if (!manual && !ss.length) propose();
  };
  const propose = async () => {
    const r = await ai.call<{ sources: SourceSug[] }>(`/api/topics/${topic!.id}/propose-sources`);
    if (r) setSources((cur) => { const have = new Set(cur.map((x) => x.url)); return [...cur, ...r.sources.filter((x) => !have.has(x.url)).map((x) => ({ ...x, on: !x.exists }))]; });
  };
  const saveSources = async () => {
    const pick = sources.filter((x) => x.on && !x.exists);
    const r = await POST<{ added: number }>(`/api/topics/${topic!.id}/sources`, { sources: pick });
    toast('success', `已保存 ${r.added} 个监测源`, { topicId: topic!.id, category: '监测范围' });
    refreshTopics(); await loadExisting(topic!.id, 3);
  };
  const startRun = async (type: 'baseline' | 'check') => {
    try { const r = await POST('/api/runs', { type, topicId: topic!.id }); go({ name: 'run', topicId: topic!.id, params: { id: r.id } }, { remember: true }); } catch (e: any) { toast('warn', e.message); }
  };

  const STEPS = ['输入关键词', '跟踪词与语言', '监测范围', '建立基线'];
  const Steps = () => (
    <div className="wizard-steps">
      {STEPS.map((s, i) => <div key={s} className={`s ${i === step ? 'on' : i < step ? 'done' : ''} ${topic && i > 0 ? 'click' : ''}`} onClick={() => topic && i > 0 && setStep(i)}>{i < step ? '✓' : i + 1} {s}</div>)}
    </div>
  );
  if (step === -1) return <div className="page"><div className="muted">正在加载…</div></div>;

  return (
    <div className="page">
      {step === 0 ? (
        <div className="hero">
          <h1>新建监测主题</h1>
          <div className="muted">输入一个公司、品牌、机构或技术关键词，{manual ? '然后手工完善跟踪词与监测范围。' : 'AI 将识别所属国家、补全多语言跟踪词与相关厂商，并生成监测范围，你可以随时修改。'}</div>
          <div className="bigsearch">
            <input className="input" autoFocus placeholder="例如：土航" value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} />
            <button className="btn primary" onClick={() => create()} disabled={!input.trim()}>{manual ? '创建' : '开始解析'}</button>
          </div>
          <input className="input" style={{ width: '100%', marginBottom: 12 }} placeholder="补充说明（可选），如：关注其数字化转型与 ICT 采购" value={hint} onChange={(e) => setHint(e.target.value)} />
          <div className="example-chips">{EXAMPLES.map((x) => <button key={x} onClick={() => { setInput(x); create(x); }}>{x}</button>)}</div>
          <div className="muted small" style={{ marginTop: 14 }}>{state?.ai.ready ? `AI 引擎：${state.ai.engine}` : `AI 未就绪（${state?.ai.reason || '未配置'}），可手工完成全部步骤`}</div>
        </div>
      ) : (
        <>
          <div className="page-head"><h1>{topicId ? '任务向导' : '新建监测主题'}：{topic?.input}</h1>{meta.canonical && <span className="tag t2">{meta.canonical}</span>}<span className="sub">{meta.description}</span><span className="spacer" />
            {topic && <button className="btn sm ghost" onClick={() => go({ name: 'workspace', topicId: topic.id }, { remember: true })} title={topic.workspace}>🗂 任务文件夹</button>}
          </div>
          <Steps />
          {ai.status && <div style={{ marginBottom: 10 }}>{ai.status}</div>}
          {step === 1 && (
            <>
              <div className="card">
                <div className="row" style={{ marginBottom: 10 }}><b>监测语言</b><span className="muted small">AI 按所属国家给出建议，可多选；跟踪词与新闻搜索按语言生成</span><span className="grow" />
                  <button className="btn sm" onClick={() => expand(topic!.id)} disabled={ai.busy}>🤖 {terms.some((x) => x.origin === 'ai') ? '重新 AI 识别' : 'AI 识别并补全'}</button>
                  <button className="btn sm primary" onClick={() => expand(topic!.id, missingLangs)} disabled={ai.busy || !missingLangs.length} title={missingLangs.length ? `补充：${missingLangs.map((c) => LANG_NAME[c]).join('、')}` : '所选语言都已有跟踪词'}>按所选语言补充{missingLangs.length ? `（${missingLangs.length}）` : ''}</button>
                </div>
                <LanguagePicker value={langs} onChange={setLangs} suggested={suggested} country={meta.country} />
              </div>
              <div className="card" style={{ marginTop: 12 }}>
                <div className="row" style={{ marginBottom: 10 }}><b>跟踪词清单</b><span className="muted">勾选要保存的词，可直接修改；用于判断内容是否相关</span></div>
                <TermEditor list={terms} setList={setTerms} langs={langs} />
              </div>
              <div className="card" style={{ marginTop: 12 }}>
                <div className="row" style={{ marginBottom: 10 }}><b>相关厂商</b><span className="muted">如 ICT 厂商 Cisco、Red Hat；用于生成监测范围（其新闻室只在提到跟踪词时通知），不参与内容匹配</span></div>
                <VendorEditor list={vendors} setList={setVendors} />
              </div>
              <div className="row" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
                <button className="btn" onClick={() => go({ name: 'topic', topicId: topic!.id })}>稍后再说</button>
                <button className="btn primary" onClick={saveTerms}>保存并{sources.length ? '查看' : '生成'}监测范围 →</button>
              </div>
            </>
          )}
          {step === 2 && (
            <div className="card">
              <div className="row" style={{ marginBottom: 10 }}><b>监测范围</b><span className="muted">官网、官方社媒、各语言媒体、相关厂商、新闻搜索；已考虑手工补充的跟踪词</span><span className="grow" /><button className="btn sm" onClick={propose} disabled={ai.busy}>🤖 {sources.length ? '再次 AI 生成' : 'AI 生成监测范围'}</button></div>
              <SourceEditor list={sources} setList={setSources} />
              <div className="row" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
                <button className="btn" onClick={() => setStep(1)}>← 上一步</button>
                <button className="btn primary" onClick={saveSources}>{sources.some((x) => x.on && !x.exists) ? '保存监测范围 →' : '下一步 →'}</button>
              </div>
            </div>
          )}
          {step === 3 && topic && (
            <div className="card" style={{ maxWidth: 680 }}>
              <h3 style={{ marginTop: 0 }}>{topic.ready_count && topic.ready_count === topic.source_count ? '已建立基线' : '准备就绪'}</h3>
              <p>跟踪词 <b>{terms.length}</b> 个（{[...covered].map((c) => LANG_NAME[c as string] || c).join('、') || '未标注语言'}）、相关厂商 <b>{vendors.length}</b> 个、监测源 <b>{sources.length}</b> 个（已建基线 {topic.ready_count}）。</p>
              <p className="muted">建立基线会下载各来源的公开页面、历史文章与文档（PDF / Office 等，保存到任务文件夹的“文档”下）。之后每天 {state?.settings.schedule.time} 定时检查，发现更新会截图保存并通知你。</p>
              <p className="muted small">任务文件夹：{topic.workspace}</p>
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button className="btn" onClick={() => setStep(2)}>← 调整监测范围</button>
                {topic.ready_count > 0 && <button className="btn" onClick={() => startRun('check')}>立即检查</button>}
                <button className="btn primary" onClick={() => startRun('baseline')} disabled={topic.source_count > 0 && topic.ready_count === topic.source_count}>▶ 开始建立基线</button>
              </div>
            </div>
          )}
        </>
      )}
      <PageHelp title="任务向导" guideAnchor="新建监测主题">
        <ol><li>输入关键词（如“土航”），可加补充说明帮助 AI 理解。</li><li>跟踪词与语言：AI 识别所属国家并建议监测语言；可多选其他语言后“按所选语言补充”；同时给出相关厂商（如 Cisco）。</li><li>监测范围：按语言、手工补充的词和相关厂商生成，可手工添加。</li><li>点击“开始建立基线”。添加后不会自动开始。</li><li>已有任务可随时从侧栏“🧭 任务向导”回到这里，步骤可点击切换。</li></ol>
      </PageHelp>
    </div>
  );
}
