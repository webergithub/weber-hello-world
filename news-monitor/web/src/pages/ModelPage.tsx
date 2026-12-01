import React, { useCallback, useEffect, useState } from 'react';
import { useApp, useEvent } from '../store';
import { GET, POST, api } from '../api';
import { DataTable, Col } from '../components/DataTable';
import { PageHelp, Switch } from '../components/ui';
import { fmtTime } from '../lib/format';
// agent-model 设置面板（技能 agent-model-connection 的参考界面，原样使用）
import ModelSettings from '../agent-model/ModelSettings.jsx';
import '../agent-model/model-settings.css';

type Llm = { provider: string; protocol: string; baseURL: string; model: string; reasoningEffort: string; maxTokens: number; timeoutSec: number; hasApiKey?: boolean };
type Feature = { name: string; label: string; description: string; enabled: boolean; status: { ready: boolean; reason?: string; engine?: string } };
type ModelState = {
  config: { allowNetwork: boolean; llm: Llm };
  llm: { ok: boolean; reason?: string; model: string; providers: any[]; calls: { ok: number; failed: number; inputTokens: number; outputTokens: number } };
  engine: { ok: boolean; engine: string; model?: string; reason?: string };
  features: Feature[];
};
type Call = { id: string; time: string; label: string; model: string; engine: string; ok: boolean; ms: number; tokens: number; inChars: number; preview: string; error: string };

const EMPTY: Llm = { provider: '', protocol: '', baseURL: '', model: '', reasoningEffort: 'off', maxTokens: 4096, timeoutSec: 300 };
const callCols: Col<Call>[] = [
  { key: 'time', title: '时间', width: 140, type: 'date', render: (r) => fmtTime(r.time) },
  { key: 'label', title: '功能', width: 120 },
  { key: 'model', title: '模型', width: 200 },
  { key: 'ok', title: '结果', width: 70, value: (r) => (r.ok ? '成功' : '失败'), render: (r) => <span className={`st ${r.ok ? 'st-ok' : 'st-err'}`}>{r.ok ? '成功' : '失败'}</span> },
  { key: 'ms', title: '耗时(ms)', width: 90, type: 'number' },
  { key: 'tokens', title: 'Tokens', width: 80, type: 'number' },
  { key: 'inChars', title: '输入字数', width: 80, type: 'number', hidden: true },
  { key: 'error', title: '错误 / 回复预览', width: 380, value: (r) => r.error || r.preview, render: (r) => <span className="cell-2 small">{r.error || r.preview}</span> },
];

export function ModelPage() {
  const { toast, refresh } = useApp();
  const [st, setSt] = useState<ModelState | null>(null);
  const [form, setFormState] = useState<Llm>(EMPTY);
  const [apiKey, setApiKey] = useState('');
  const [calls, setCalls] = useState<Call[]>([]);
  const [dirty, setDirty] = useState(false);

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
    const { hasApiKey, ...llm } = form;
    await put({ llm: { ...llm, maxTokens: Number(llm.maxTokens) || 4096, timeoutSec: Number(llm.timeoutSec) || 300, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) } }, '模型连接已保存');
    setApiKey(''); await load(true);
  };
  if (!st) return <div className="page"><div className="muted">正在加载…</div></div>;
  const c = st.llm.calls;

  return (
    <div className="page">
      <div className="page-head"><h1>🔌 模型连接</h1><span className="sub">所有使用大模型的功能共用这一个连接</span><span className="spacer" />
        <button className="btn primary" onClick={save} disabled={!dirty && !apiKey}>💾 保存</button>
      </div>
      <div className="card mc-panel">
        <ModelSettings
          form={form} setForm={(p: Partial<Llm>) => { setFormState((f) => ({ ...f, ...p })); setDirty(true); }}
          apiKey={apiKey} setApiKey={setApiKey} hasApiKey={!!st.config.llm.hasApiKey}
          onClearKey={async () => { await put({ llm: { apiKey: '' } }, '已清除 API Key'); await load(true); }}
          allowNetwork={!!st.config.allowNetwork} onToggleNetwork={(on: boolean) => put({ allowNetwork: on }, on ? '已允许连接大模型' : '已关闭大模型联网')}
          providers={st.llm.providers as never[]} onTest={(payload: object) => POST('/api/model/test', payload)}
          status={{ ok: st.engine.ok, model: st.engine.model, reason: st.engine.reason }}
          labels={{ network: '允许连接大模型', sendWhat: '关键词、网页正文等要处理的内容' }}
        />
        <div className="row"><label>超时（秒）</label><input className="input" type="number" style={{ width: 100 }} value={form.timeoutSec} onChange={(e) => { setFormState({ ...form, timeoutSec: Number(e.target.value) }); setDirty(true); }} />
          <label>最大输出</label><input className="input" type="number" style={{ width: 100 }} value={form.maxTokens} onChange={(e) => { setFormState({ ...form, maxTokens: Number(e.target.value) }); setDirty(true); }} /><span className="muted small">tokens</span>
          <span className="spacer" />{dirty || apiKey ? <span className="tag warn">有未保存的修改</span> : null}
        </div>
      </div>

      <div className="section-rule">功能使用</div>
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
