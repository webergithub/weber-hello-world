import React, { useState } from 'react';

/**
 * agent-model · 大模型连接设置面板（技能 agent-model-connection 的参考界面，不依赖宿主应用的任何模块）。
 * 受控组件：宿主保存表单 form（provider / protocol / baseURL / model / reasoningEffort）与明文 apiKey 输入框，点宿主自己的“保存”时提交。
 * 包含：联网开关（打开需二次确认）、服务商预设（不默认任何服务商）、接口协议、接口地址、模型、推理强度、API Key（只写不读）、
 * “🔌 测试”（随时可点：用未保存的表单测试，未联网时可确认“只为这次测试连接一次”）与逐项检查结果。
 *
 * props:
 *   form, setForm(patch)            连接表单
 *   apiKey, setApiKey               明文 Key 输入（保存后宿主清空）
 *   hasApiKey, onClearKey()         是否已保存 Key / 清除
 *   allowNetwork, onToggleNetwork(on)  联网开关（宿主保存）
 *   providers                       服务商预设（ModelConnection.state().providers）
 *   onTest(payload) → Promise<result>  调用 ModelConnection.test(payload)
 *   status { ok, model, reason }    当前是否可用（可选）
 *   labels { network, sendWhat }    文案：联网开关名称、会发送什么内容
 *   afterNetwork                    联网行后面插入的宿主自定义行（可选）
 */
const EFFORTS = [['off', '关闭（更快）'], ['low', '低'], ['high', '高'], ['max', '最高']];
export const protocolOf = (f) => f.protocol || (/anthropic/i.test(f.baseURL || '') ? 'messages' : 'openai');
export const isLocalUrl = (u) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(String(u || '').trim());
export const hostOfUrl = (u) => { try { return new URL(u).host; } catch { return u || ''; } };

export default function ModelSettings({ form: f, setForm: set, apiKey, setApiKey, hasApiKey, onClearKey, allowNetwork, onToggleNetwork, providers = [], onTest, status, labels = {}, afterNetwork = null }) {
  const L = { network: '允许连接内网大模型', sendWhat: '要处理的内容', ...labels };
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const prov = providers.find((p) => p.id === f.provider) || null;
  const models = prov ? prov.models : [];
  const protocol = protocolOf(f);
  const local = isLocalUrl(f.baseURL);
  const host = hostOfUrl(f.baseURL);
  const pickProvider = (id) => {
    const p = providers.find((x) => x.id === id);
    if (!p) return set({ provider: '' });
    set({ provider: id, protocol: p.protocol, baseURL: p.baseURL || f.baseURL, model: p.models.includes(f.model) ? f.model : p.models[0] || (id === 'custom' ? f.model : '') });
  };
  const toggleNet = async (on) => {
    if (on && !confirm(`${L.network}？\n\n打开后会把${L.sendWhat}发送到：\n${host || '（尚未填写接口地址）'}\n\n可随时关闭。`)) return;
    await onToggleNetwork(on);
  };
  const test = async () => {
    if (!String(f.baseURL || '').trim() || !String(f.model || '').trim()) { setResult({ ok: false, error: '还没有选择服务商 / 填写接口地址与模型', hint: '先在“服务商”中选择，或直接填写接口地址与模型', checks: [{ item: '接口地址', ok: !!String(f.baseURL || '').trim(), detail: String(f.baseURL || '').trim() || '未填写' }, { item: '模型', ok: !!String(f.model || '').trim(), detail: String(f.model || '').trim() || '未填写' }], at: Date.now() }); return; }
    if (!(String(apiKey || '').trim() || hasApiKey || local)) { setResult({ ok: false, error: 'API Key：未填写', hint: '请先填写 API Key', checks: [{ item: 'API Key', ok: false, detail: '未填写' }], at: Date.now() }); return; }
    let once = false;
    if (!allowNetwork) {
      if (!confirm(`测试需要连接：\n${host}\n\n只为这次测试连接一次（发送一条“ping”），不会打开“${L.network}”。继续？`)) return;
      once = true;
    }
    setBusy(true); setResult(null);
    try { setResult(await onTest({ provider: f.provider, protocol, baseURL: String(f.baseURL).trim(), model: String(f.model).trim(), reasoningEffort: f.reasoningEffort, once, ...(String(apiKey || '').trim() ? { apiKey: String(apiKey).trim() } : {}) })); }
    catch (e) { setResult({ ok: false, error: e.message, at: Date.now() }); } finally { setBusy(false); }
  };
  return (
    <>
      <div className="row"><label>联网</label>
        <div className="seg plugin-switch">
          <button className={allowNetwork ? 'on' : ''} onClick={() => !allowNetwork && toggleNet(true)}>● {L.network}</button>
          <button className={!allowNetwork ? 'on' : ''} onClick={() => allowNetwork && toggleNet(false)}>○ 不联网</button>
        </div>
        {allowNetwork && host ? <span className="tag warn">会向 {host} 发送{L.sendWhat}</span> : null}
      </div>
      {afterNetwork}
      {status && <div className="row"><label /><span className={`tag ${status.ok ? 'ok' : 'warn'}`}>{status.ok ? `可用：${status.model}` : '不可用'}</span>{!status.ok && status.reason ? <span className="small muted">{status.reason}</span> : null}</div>}
      <div className="row"><label>服务商</label>
        <select className="input" value={f.provider || ''} onChange={(e) => pickProvider(e.target.value)}>
          <option value="">请选择…</option>
          {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <label>接口协议</label>
        <div className="seg">
          <button className={protocol === 'openai' ? 'on' : ''} onClick={() => set({ protocol: 'openai' })}>OpenAI 兼容</button>
          <button className={protocol === 'messages' ? 'on' : ''} onClick={() => set({ protocol: 'messages' })}>Messages（Anthropic 兼容）</button>
        </div>
      </div>
      <div className="row"><label>接口地址</label><input className="input grow" value={f.baseURL || ''} placeholder="https://…/v1" onChange={(e) => set({ baseURL: e.target.value })} /></div>
      <div className="row"><label>模型</label>
        <input className="input" list="am-models" value={f.model || ''} placeholder="模型名称" onChange={(e) => set({ model: e.target.value })} />
        <datalist id="am-models">{models.map((m) => <option key={m} value={m} />)}</datalist>
        <label>推理</label>
        <select className="input" value={f.reasoningEffort || 'off'} onChange={(e) => set({ reasoningEffort: e.target.value })}>{EFFORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      </div>
      <div className="row"><label>API Key</label>
        <input className="input grow" type="password" autoComplete="off" value={apiKey || ''} placeholder={hasApiKey ? '已保存（加密，不显示）；输入新的 Key 可替换' : local ? '本机服务可不填' : '在服务商平台创建的 API Key'} onChange={(e) => setApiKey(e.target.value)} />
        {hasApiKey && <button className="btn ghost small" onClick={() => confirm('清除已保存的 API Key？') && onClearKey()}>清除</button>}
        <button className="btn" disabled={busy} onClick={test}>{busy ? '测试中…' : '🔌 测试'}</button>
      </div>
      {(result || busy) && (
        <div className={`agent-test ${busy ? '' : result.ok ? 'ok' : 'bad'}`}>
          <div className="at-head">
            <b>{busy ? '⏳ 正在测试…' : result.ok ? `✔ 连接成功（${result.ms}ms）` : '✖ 连接失败'}</b>
            {result && result.host && <span className="muted small">{result.host} · {result.model}{result.at ? ` · ${new Date(result.at).toLocaleTimeString()}` : ''}</span>}
            <div className="spacer" />
            {result && <button className="icon-btn" onClick={() => setResult(null)}>✕</button>}
          </div>
          {result && result.checks && <div className="at-checks">{result.checks.map((c) => <div key={c.item} className={c.ok ? 'ok' : 'bad'}><span>{c.ok ? '✔' : '✖'}</span><b>{c.item}</b><span className="small">{c.detail}</span></div>)}</div>}
          {result && !result.ok && !result.checks && <div className="small">{result.error}</div>}
          {result && result.hint && <div className="small muted">建议：{result.hint}</div>}
        </div>
      )}
    </>
  );
}
