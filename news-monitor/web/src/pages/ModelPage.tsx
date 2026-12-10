import { QuickModelCard } from '../components/QuickModel';
import React, { useCallback, useEffect, useState } from 'react';
import { useApp, useEvent } from '../store';
import { GET, POST, api } from '../api';
import { DataTable, Col } from '../components/DataTable';
import { PageHelp, Switch } from '../components/ui';
import { fmtTime } from '../lib/format';
// agent-model 设置面板（技能 agent-model-connection 的参考界面，原样使用）
import ModelSettings from '../agent-model/ModelSettings.jsx';
import '../agent-model/model-settings.css';

type Llm = { provider: string; protocol: string; baseURL: string; model: string; reasoningEffort: string; hasApiKey?: boolean };
type Feature = { name: string; label: string; description: string; enabled: boolean; status: { ready: boolean; reason?: string; engine?: string } };
type ModelState = {
  config: { allowNetwork: boolean; llm: Llm };
  llm: { ok: boolean; reason?: string; model: string; providers: any[]; calls: { ok: number; failed: number; inputTokens: number; outputTokens: number } };
  engine: { ok: boolean; engine: string; model?: string; reason?: string };
  features: Feature[];
};
type Req = { time: string; url: string; model: string; bytes: number; maxTokens: number | null; stream: boolean; key: string; status: number | null; ms: number | null; requestId: string; error: string };
type Call = { id: string; time: string; label: string; model: string; engine: string; ok: boolean; ms: number; tokens: number; inChars: number; preview: string; error: string; requests?: Req[]; unsaved?: boolean };
type Diagnosis = { saved: { provider: string; protocol: string; baseURL: string; model: string; hasKey: boolean; allowNetwork: boolean; ready: boolean; reason: string }; steps: { step: string; ok: boolean; detail: string; requests?: Req[] }[]; compare?: { lastTest: string; diff: string[] } };
const lastReq = (r: Call) => (r.requests && r.requests.length ? r.requests[r.requests.length - 1] : null);
const fmtKB = (n?: number) => (n == null ? '' : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);

const EMPTY: Llm = { provider: '', protocol: '', baseURL: '', model: '', reasoningEffort: 'off' };
const callCols: Col<Call>[] = [
  { key: 'time', title: '时间', width: 140, type: 'date', render: (r) => fmtTime(r.time) },
  { key: 'label', title: '功能', width: 120 },
  { key: 'model', title: '连接 / 模型', width: 220, render: (r) => <span className="cell-clip" style={{ display: 'block' }} title={r.model}>{r.model}{r.unsaved ? <span className="tag t3" title="测试使用了未保存的设置">未保存</span> : null}</span> },
  { key: 'url', title: '请求地址', width: 260, value: (r) => lastReq(r)?.url || '', render: (r) => <span className="cell-clip small muted" style={{ display: 'block' }} title={lastReq(r)?.url}>{lastReq(r)?.url}</span> },
  { key: 'reqModel', title: '请求模型', width: 140, value: (r) => lastReq(r)?.model || '', hidden: true },
  { key: 'key', title: 'Key 尾号', width: 80, value: (r) => lastReq(r)?.key || '' },
  { key: 'bytes', title: '请求大小', width: 90, type: 'number', value: (r) => lastReq(r)?.bytes ?? null, render: (r) => fmtKB(lastReq(r)?.bytes) },
  { key: 'status', title: 'HTTP', width: 64, type: 'number', value: (r) => lastReq(r)?.status ?? null },
  { key: 'attempts', title: '尝试次数', width: 80, type: 'number', value: (r) => r.requests?.length || 0, hidden: true },
  { key: 'requestId', title: '请求 ID', width: 200, value: (r) => lastReq(r)?.requestId || '', hidden: true },
  { key: 'ok', title: '结果', width: 70, value: (r) => (r.ok ? '成功' : '失败'), render: (r) => <span className={`st ${r.ok ? 'st-ok' : 'st-err'}`}>{r.ok ? '成功' : '失败'}</span> },
  { key: 'ms', title: '耗时(ms)', width: 90, type: 'number' },
  { key: 'tokens', title: 'Tokens', width: 80, type: 'number' },
  { key: 'inChars', title: '输入字数', width: 80, type: 'number', hidden: true },
  { key: 'error', title: '错误 / 回复预览', width: 380, value: (r) => r.error || r.preview, render: (r) => <span className="cell-2 small">{r.error || r.preview}</span> },
];

export function ModelPage() {
  const { toast, refresh, confirm } = useApp();
  const [st, setSt] = useState<ModelState | null>(null);
  const [form, setFormState] = useState<Llm>(EMPTY);
  const [apiKey, setApiKey] = useState('');
  const [calls, setCalls] = useState<Call[]>([]);
  const [dirty, setDirty] = useState(false);
  const [diag, setDiag] = useState<Diagnosis | null>(null);
  const [diagBusy, setDiagBusy] = useState(false);
  const diagnose = async () => { setDiagBusy(true); setDiag(null); try { setDiag(await POST<Diagnosis>('/api/model/diagnose')); GET<Call[]>('/api/model/calls').then(setCalls); } catch (e: any) { toast('error', e.message); } finally { setDiagBusy(false); } };

  const load = useCallback(async (resetForm = false) => {
    const s = await GET<ModelState>('/api/model/state'); setSt(s);
    if (resetForm) { setFormState({ ...EMPTY, ...s.config.llm }); setDirty(false); }
    return s;
  }, []);
  useEffect(() => { load(true); GET<Call[]>('/api/model/calls').then(setCalls); }, [load]);
  useEvent('model.call', (c: Call) => { setCalls((cs) => [c, ...cs].slice(0, 300)); load(); });

  const put = async (patch: Record<string, unknown>, msg?: string) => {
    const s = await api<ModelState>('PUT', '/api/model/config', patch); setSt(s); refresh();
    if (msg) toast('success', msg, { category: '模型连接' });
    return s;
  };
  const save = async () => {
    const { provider, protocol, baseURL, model, reasoningEffort } = form;
    await put({ llm: { provider, protocol, baseURL, model, reasoningEffort, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) } }, '模型连接已保存');
    setApiKey(''); await load(true);
  };
  if (!st) return <div className="page"><div className="muted">正在加载…</div></div>;
  const c = st.llm.calls;
  const saved = st.config.llm;
  const unsaved = !!apiKey.trim() || (['provider', 'protocol', 'baseURL', 'model', 'reasoningEffort'] as const).some((k) => String(form[k] || '') !== String((saved as any)[k] || ''));

  return (
    <div className="page">
      <div className="page-head"><h1>🔌 模型连接</h1><span className="sub" title="跟踪词解析、监测范围生成、新内容摘要、来源基线小结">所有大模型功能统一使用这里保存的连接{saved.model ? `：${saved.model} @ ${(() => { try { return new URL(saved.baseURL).host; } catch { return saved.baseURL; } })()}` : ''}</span><span className="spacer" />
        {unsaved ? <span className="tag warn" title="功能调用使用已保存的设置">有未保存的修改（功能仍使用已保存的设置）</span> : null}
        <button className="btn" onClick={diagnose} disabled={diagBusy || unsaved} title={unsaved ? '先保存设置再诊断（诊断只用已保存的设置）' : '用已保存的设置，按实际功能的方式调用一次真实大小的任务'}>{diagBusy ? '诊断中…' : '🩺 诊断实际调用'}</button>
        <button className="btn primary" onClick={save} disabled={!unsaved}>💾 保存</button>
      </div>
      <QuickModelCard compact />
      <div className="card mc-panel">
        <ModelSettings
          form={form} setForm={(p: Partial<Llm>) => { setFormState((f) => ({ ...f, ...p })); setDirty(true); }}
          apiKey={apiKey} setApiKey={setApiKey} hasApiKey={!!st.config.llm.hasApiKey}
          onClearKey={async () => { await put({ llm: { apiKey: '' } }, '已清除 API Key'); await load(true); }}
          allowNetwork={!!st.config.allowNetwork} onToggleNetwork={(on: boolean) => put({ allowNetwork: on }, on ? '已允许连接大模型' : '已关闭大模型联网')}
          providers={st.llm.providers as never[]} onTest={async (payload: object) => {
            const r = await POST('/api/model/test', payload);
            // every model call in the app uses the SAVED connection: a successful test of unsaved values is offered for saving
            // show the test result first, then offer to save
            if (r.ok && unsaved) setTimeout(async () => { if (await confirm('测试成功。\n\n应用里所有大模型功能（跟踪词解析、监测范围生成、摘要、小结）都使用“已保存”的连接设置。\n现在保存这次测试的设置吗？', { ok: '保存' })) await save(); }, 300);
            return r;
          }}
          status={{ ok: st.engine.ok, model: st.engine.model, reason: st.engine.reason }}
          labels={{ network: '允许连接大模型', sendWhat: '关键词、网页正文等要处理的内容' }}
        />
      </div>

      {diag && (
        <div className={`callout ${diag.steps.every((x) => x.ok) && !(diag.compare && diag.compare.diff.length) ? '' : 'warn'}`} style={{ display: 'block', marginTop: 12 }}>
          <div className="row"><b>🩺 诊断结果</b><span className="muted small">已保存的设置：{diag.saved.provider} · {diag.saved.protocol === 'messages' ? 'Messages' : 'OpenAI 兼容'} · {diag.saved.baseURL} · 模型 {diag.saved.model} · {diag.saved.hasKey ? '已保存 Key' : '无 Key'} · {diag.saved.allowNetwork ? '已允许联网' : '未允许联网'}</span><span className="spacer" /><button className="icon-btn" onClick={() => setDiag(null)}>✕</button></div>
          {diag.steps.map((x) => (
            <div key={x.step} style={{ marginTop: 6 }}>{x.ok ? '✅' : '❌'} <b>{x.step}</b>：{x.detail}
              {(x.requests || []).map((q, i) => <div key={i} className="small muted" style={{ marginLeft: 22 }}>第 {i + 1} 次请求 → {q.url} · 模型 {q.model} · Key {q.key} · {fmtKB(q.bytes)} · HTTP {q.status ?? '—'}{q.ms != null ? ` · ${q.ms}ms` : ''}{q.requestId ? ` · 请求 ID ${q.requestId}` : ''}{q.error ? ` · ${q.error.slice(0, 160)}` : ''}</div>)}
            </div>
          ))}
          {diag.compare && (diag.compare.diff.length
            ? <div style={{ marginTop: 6 }}>⚠️ <b>与最近一次成功的测试不同</b>（{fmtTime(diag.compare.lastTest)}）：{diag.compare.diff.map((d) => <div key={d} className="small" style={{ marginLeft: 22 }}>{d}</div>)}<div className="small" style={{ marginLeft: 22 }}>实际功能使用已保存的设置；请把测试通过的设置“💾 保存”。</div></div>
            : <div className="small muted" style={{ marginTop: 6 }}>与最近一次成功的测试相比：地址、模型、Key 一致。</div>)}
          {!diag.steps.every((x) => x.ok) && diag.steps[0]?.ok && <div className="small" style={{ marginTop: 6 }}>短请求成功、真实大小的任务失败：多为中转 / 服务商对请求大小、输出长度或该模型渠道的限制，请在中转后台查看上面的请求 ID。</div>}
        </div>
      )}

      <div className="section-rule">功能使用<span className="r row" style={{ gap: 4 }}>
        <button className="btn xs" onClick={() => put({ features: Object.fromEntries(st.features.map((f) => [f.name, true])) })}>全部开启</button>
        <button className="btn xs" onClick={() => put({ features: Object.fromEntries(st.features.map((f) => [f.name, false])) })}>全部关闭</button></span></div>
      <div className="card" style={{ padding: 0 }}>
        {st.features.map((f) => (
          <div key={f.name} className="suggest-row">
            <div className="grow" style={{ minWidth: 0 }}><b>{f.label}</b><div className="muted small ellipsis">{f.description}</div></div>
            <label className="check small">使用大模型 <Switch on={f.enabled} onChange={(v) => put({ features: { [f.name]: v } })} /></label>
            <span className={`st ${f.status.ready ? 'st-ok' : 'st-wait'}`} style={{ minWidth: 130, textAlign: 'center' }} title={f.status.reason || f.status.engine}>{f.status.ready ? '可用' : f.enabled ? '未就绪' : '已关闭'}</span>
          </div>
        ))}
      </div>

      <div className="section-rule">调用记录<span className="r muted small">本次运行：成功 {c.ok} · 失败 {c.failed} · 输入 {c.inputTokens} / 输出 {c.outputTokens} tokens</span></div>
      <div style={{ height: 320, display: 'flex' }}>
        <DataTable id="model-calls" rows={calls} columns={callCols} rowKey={(r) => r.id} defaultSort={{ key: 'time', dir: 'desc' }} />
      </div>
      <PageHelp title="模型连接" guideAnchor="模型连接">
        <ol><li>选择服务商（只是一键填入，可改），确认协议、接口地址与模型，粘贴 API Key。</li><li>点“🔌 测试”查看逐项结果；没打开联网时可“只为这次测试连接一次”。</li><li>点右上角“💾 保存”，再打开“允许连接大模型”。</li><li>“功能使用”可逐项关闭大模型（改用离线方法）；“调用记录”显示每次调用的耗时、Tokens 与错误。</li></ol>
      </PageHelp>
    </div>
  );
}
