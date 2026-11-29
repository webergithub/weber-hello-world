import React, { useState } from 'react';
import { GET, POST, Topic } from '../api';
import { useApp } from '../store';
import { PageHelp } from '../components/ui';
import { SourceEditor, SourceSug, TermEditor, TermSug, useAiCall } from '../components/Suggest';

const EXAMPLES = ['土航', '汉莎航空', '迪拜机场', 'SITA', '阿联酋航空', '新加坡樟宜机场'];

export function NewTopic({ manual }: { manual?: boolean }) {
  const { go, refreshTopics, toast, state } = useApp();
  const [step, setStep] = useState(0);
  const [input, setInput] = useState(''); const [hint, setHint] = useState('');
  const [topic, setTopic] = useState<Topic | null>(null);
  const [terms, setTerms] = useState<TermSug[]>([]);
  const [sources, setSources] = useState<SourceSug[]>([]);
  const [meta, setMeta] = useState<{ canonical?: string; description?: string }>({});
  const ai = useAiCall();

  const create = async (kw = input) => {
    if (!kw.trim()) return;
    const t = await POST<Topic>('/api/topics', { input: kw.trim() });
    setTopic(t); setStep(1); refreshTopics();
    if (hint) await fetch(`/api/topics/${t.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ description: hint }) });
    setTerms([{ term: kw.trim(), kind: '输入词', exists: true, origin: 'manual' }]);
    if (!manual) expand(t.id, kw.trim());
  };
  const expand = async (id = topic!.id, kw = topic!.input) => {
    const r = await ai.call<{ canonical: string; description: string; terms: TermSug[] }>(`/api/topics/${id}/expand`, { hint });
    if (!r) return;
    setMeta(r);
    setTerms((cur) => { const have = new Set(cur.map((x) => x.term.toLowerCase())); return [...cur, ...r.terms.filter((x) => !have.has(x.term.toLowerCase())).map((x) => ({ ...x, on: !x.exists, origin: 'ai' }))]; });
    refreshTopics();
    void kw;
  };
  const saveTerms = async () => {
    const pick = terms.filter((x) => x.on && !x.exists);
    await POST(`/api/topics/${topic!.id}/terms`, { terms: pick });
    toast('success', `已保存 ${pick.length} 个跟踪词`, { topicId: topic!.id, category: '跟踪词' });
    setStep(2); refreshTopics();
    if (!manual) propose();
  };
  const propose = async () => {
    const r = await ai.call<{ sources: SourceSug[] }>(`/api/topics/${topic!.id}/propose-sources`);
    if (r) setSources((cur) => { const have = new Set(cur.map((x) => x.url)); return [...cur, ...r.sources.filter((x) => !have.has(x.url)).map((x) => ({ ...x, on: !x.exists }))]; });
  };
  const saveSources = async () => {
    const pick = sources.filter((x) => x.on && !x.exists);
    const r = await POST<{ added: number }>(`/api/topics/${topic!.id}/sources`, { sources: pick });
    toast('success', `已保存 ${r.added} 个监测源`, { topicId: topic!.id, category: '监测范围' });
    setStep(3); refreshTopics(); setTopic(await GET(`/api/topics/${topic!.id}`));
  };
  const startBaseline = async () => {
    try { const r = await POST('/api/runs', { type: 'baseline', topicId: topic!.id }); go({ name: 'run', topicId: topic!.id, params: { id: r.id } }); } catch (e: any) { toast('warn', e.message); }
  };

  const Steps = () => (
    <div className="wizard-steps">
      {['输入关键词', '确认跟踪词', '确认监测范围', '建立基线'].map((s, i) => <div key={s} className={`s ${i === step ? 'on' : i < step ? 'done' : ''}`}>{i < step ? '✓' : i + 1} {s}</div>)}
    </div>
  );

  return (
    <div className="page">
      {step === 0 ? (
        <div className="hero">
          <h1>新建监测主题</h1>
          <div className="muted">输入一个公司、品牌、机构或技术关键词，{manual ? '然后手工完善跟踪词与监测范围。' : 'AI 将补全跟踪词并生成监测范围，你可以随时修改。'}</div>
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
          <div className="page-head"><h1>新建监测主题：{topic?.input}</h1>{meta.canonical && <span className="tag t2">{meta.canonical}</span>}<span className="sub">{meta.description}</span></div>
          <Steps />
          {step === 1 && (
            <div className="card">
              <div className="row" style={{ marginBottom: 10 }}><b>跟踪词清单</b><span className="muted">勾选要保存的词，可直接修改</span><span className="grow" /><button className="btn sm" onClick={() => expand()} disabled={ai.busy}>🤖 重新 AI 解析</button></div>
              {ai.status && <div style={{ marginBottom: 10 }}>{ai.status}</div>}
              <TermEditor list={terms} setList={setTerms} />
              <div className="row" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
                <button className="btn" onClick={() => go({ name: 'topic', topicId: topic!.id })}>稍后再说</button>
                <button className="btn primary" onClick={saveTerms}>保存并生成监测范围 →</button>
              </div>
            </div>
          )}
          {step === 2 && (
            <div className="card">
              <div className="row" style={{ marginBottom: 10 }}><b>监测范围</b><span className="muted">官网、官方社媒、行业媒体、ICT 供应商等</span><span className="grow" /><button className="btn sm" onClick={propose} disabled={ai.busy}>🤖 {sources.length ? '再次 AI 生成' : 'AI 生成监测范围'}</button></div>
              {ai.status && <div style={{ marginBottom: 10 }}>{ai.status}</div>}
              <SourceEditor list={sources} setList={setSources} />
              <div className="row" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
                <button className="btn" onClick={() => setStep(1)}>← 上一步</button>
                <button className="btn primary" onClick={saveSources} disabled={!sources.some((x) => x.on && !x.exists)}>保存监测范围 →</button>
              </div>
            </div>
          )}
          {step === 3 && topic && (
            <div className="card" style={{ maxWidth: 640 }}>
              <h3 style={{ marginTop: 0 }}>准备就绪</h3>
              <p>已保存 <b>{topic.term_count}</b> 个跟踪词、<b>{topic.source_count}</b> 个监测源。</p>
              <p className="muted">建立基线会逐个访问监测源，下载公开页面、历史文章与文档（PDF/Office）并生成小结。之后每天 {state?.settings.schedule.time} 定时检查，发现更新会截图保存并通知你。</p>
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button className="btn" onClick={() => go({ name: 'sources', topicId: topic.id })}>先去调整监测范围</button>
                <button className="btn primary" onClick={startBaseline}>▶ 开始建立基线</button>
              </div>
            </div>
          )}
        </>
      )}
      <PageHelp title="新建监测主题" guideAnchor="新建监测主题">
        <ol><li>输入关键词（如“土航”），可加补充说明帮助 AI 理解。</li><li>确认 AI 补全的跟踪词，可修改、取消勾选或手工补充。</li><li>确认监测范围：AI 生成的官网、社媒、媒体、ICT 供应商等，可手工添加。</li><li>点击“开始建立基线”。添加后不会自动开始。</li></ol>
      </PageHelp>
    </div>
  );
}
