// agent-model-connection · UI panel. Talks to the module's REST router (default /api/model).
// Host app supplies: confirm / toast (optional), subscribeCalls (live call log), renderCalls (its shared table).
// Uses the host's design-system classes: card, btn, input, seg, switch, tag, st, callout, field, row, muted, small.
import React, { useEffect, useMemo, useState } from 'react';

export type McProfile = { id?: string; name: string; provider: string; protocol: 'openai' | 'anthropic' | 'command'; baseUrl: string; model: string; command?: string; timeoutSec: number; maxTokens?: number; hasKey?: boolean; local?: boolean };
export type McFeature = { name: string; label: string; description: string; enabled: boolean; profileId: string | null; status: { ready: boolean; reason?: string; engine?: string } };
export type McState = { version: string; networkAllowed: boolean; defaultProfile: string | null; profiles: McProfile[]; features: McFeature[]; hosts: string[]; mock: boolean; keysHealthy: boolean };
export type McCall = { id: string; time: string; task: string; label: string; profile: string; model: string; ok: boolean; ms: number; tokens?: number; inChars: number; outChars?: number; error?: string; hint?: string; preview?: string };
type Provider = { id: string; name: string; protocol: McProfile['protocol']; baseUrl: string; models: string[]; local?: boolean; keyHint?: string };
type Check = { name: string; ok: boolean; detail: string; hint?: string };

const json = async <T,>(base: string, method: string, p: string, body?: unknown): Promise<T> => {
  const r = await fetch(base + p, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { hint: j.hint }); return j as T;
};
const isLocal = (u: string) => /^https?:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?(\/|$)/i.test(u || '');
const fmt = (s: string) => { const d = new Date(s); const p = (n: number) => String(n).padStart(2, '0'); return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };

export function ModelConnectionPanel({ apiBase = '/api/model', confirm = async (m) => window.confirm(m), toast = () => {}, subscribeCalls, renderCalls }: {
  apiBase?: string; confirm?: (msg: string) => Promise<boolean>; toast?: (level: string, msg: string) => void;
  subscribeCalls?: (fn: (c: McCall) => void) => () => void; renderCalls?: (rows: McCall[]) => React.ReactNode;
}) {
  const [state, setState] = useState<McState | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [protocols, setProtocols] = useState<Record<string, string>>({});
  const [sel, setSel] = useState<string | null>(null);
  const [form, setForm] = useState<McProfile | null>(null);
  const [key, setKey] = useState('');
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [busy, setBusy] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [calls, setCalls] = useState<McCall[]>([]);
  const call = <T,>(m: string, p: string, b?: unknown) => json<T>(apiBase, m, p, b);

  const load = async () => { const s = await call<McState>('GET', '/state'); setState(s); return s; };
  useEffect(() => {
    call<{ providers: Provider[]; protocols: Record<string, string> }>('GET', '/providers').then((r) => { setProviders(r.providers); setProtocols(r.protocols); });
    load().then((s) => { const first = s.profiles.find((p) => p.id === s.defaultProfile) || s.profiles[0]; if (first) pick(first); else startNew(); });
    call<McCall[]>('GET', '/calls').then(setCalls);
  }, []); // eslint-disable-line
  useEffect(() => subscribeCalls?.((c) => { setCalls((cs) => [c, ...cs].slice(0, 300)); load(); }), [subscribeCalls]); // eslint-disable-line

  const pick = (p: McProfile) => { setSel(p.id!); setForm({ ...p }); setKey(''); setChecks(null); setModels([]); };
  const startNew = () => { const pr = providers[0]; setSel(null); setForm({ name: '', provider: pr?.id || 'custom', protocol: pr?.protocol || 'openai', baseUrl: pr?.baseUrl || '', model: pr?.models[0] || '', timeoutSec: 90 }); setKey(''); setChecks(null); setModels([]); };
  const applyPreset = (id: string) => { const p = providers.find((x) => x.id === id); if (!p || !form) return; setForm({ ...form, provider: id, protocol: p.protocol, baseUrl: p.baseUrl, model: p.models[0] || '', name: form.name && form.name !== providers.find((x) => x.id === form.provider)?.name ? form.name : p.name }); setModels(p.models); };
  const preset = providers.find((p) => p.id === form?.provider);
  const local = !!form && (form.protocol === 'command' || isLocal(form.baseUrl));

  const save = async () => {
    if (!form) return;
    setBusy('save');
    try {
      const p = await call<McProfile>('POST', '/profiles', { profile: { ...form, name: form.name || preset?.name || '连接' }, key: key || undefined });
      const s = await load(); setSel(p.id!); setForm({ ...p }); setKey(''); toast('success', `模型连接“${p.name}”已保存`);
      if (s.profiles.length === 1 && !s.networkAllowed && !p.local) await toggleNetwork(true, s);
    } catch (e: any) { toast('error', e.message); } finally { setBusy(''); }
  };
  const test = async () => {
    if (!form) return;
    if (!local && !state?.networkAllowed && !(await confirm(`“允许连接模型接口”当前关闭。\n仅本次连接测试，向 ${hostOf(form.baseUrl)} 发送一条测试消息（ping）？\n（不会打开联网开关）`))) return;
    setBusy('test'); setChecks(null);
    try { const r = await call<{ ok: boolean; checks: Check[] }>('POST', '/test', { profile: form, key: key || undefined }); setChecks(r.checks); } catch (e: any) { setChecks([{ name: '请求', ok: false, detail: e.message }]); } finally { setBusy(''); }
  };
  const fetchModels = async () => {
    if (!form) return; setBusy('models');
    try { const r = await call<{ models: string[] }>('POST', '/models', { profile: form, key: key || undefined }); setModels(r.models); toast('info', `获取到 ${r.models.length} 个模型`); } catch (e: any) { toast('warn', `获取模型列表失败：${e.message}${e.hint ? `（${e.hint}）` : ''}`); } finally { setBusy(''); }
  };
  const remove = async () => { if (!form?.id || !(await confirm(`删除模型连接“${form.name}”？其保存的 Key 也会删除。`))) return; const s = await call<McState>('DELETE', `/profiles/${form.id}`); setState(s); if (s.profiles[0]) pick(s.profiles[0]); else startNew(); };
  const clearKey = async () => { if (!form?.id) return; await call('POST', '/profiles', { profile: form, key: '' }); await load(); setForm({ ...form, hasKey: false }); };
  const setConfig = async (patch: Record<string, unknown>) => setState(await call<McState>('PUT', '/config', patch));
  async function toggleNetwork(v: boolean, s = state) {
    if (v) {
      const hosts = s?.hosts.length ? s.hosts.join('\n') : '（尚未配置远程连接）';
      if (!(await confirm(`允许后，使用大模型的功能会把相关内容（如关键词、网页正文）发送到：\n${hosts}\n确定允许？`))) return;
    }
    await setConfig({ networkAllowed: v });
  }
  const hostOf = (u: string) => { try { return new URL(u).host; } catch { return u; } };
  const okCount = useMemo(() => calls.filter((c) => c.ok).length, [calls]);
  if (!state || !form) return <div className="muted">正在加载…</div>;

  const F = (label: string, el: React.ReactNode, hint?: React.ReactNode) => <div className="field"><label>{label}</label><div>{el}{hint && <div className="hint">{hint}</div>}</div></div>;
  return (
    <div>
      <div className="card" style={{ marginBottom: 12 }}>
        <div className="row">
          <b>允许连接模型接口</b>
          <button type="button" className={`switch ${state.networkAllowed ? 'on' : ''}`} onClick={() => toggleNetwork(!state.networkAllowed)} />
          <span className="muted small">{state.networkAllowed ? `已允许：${state.hosts.join('、') || '—'}` : '关闭时只使用本地模型（Ollama / LM Studio / 本地脚本）'}</span>
          <span className="grow" />
          {state.mock && <span className="tag t3">测试模式：模拟模型</span>}
          {!state.keysHealthy && <span className="tag t3" title="主密钥变化，已保存的 Key 无法解密，请重新填写">Key 需重新填写</span>}
          <span className="muted small">模块 v{state.version}</span>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div className="card" style={{ width: 260, flexShrink: 0, padding: 8 }}>
          <div className="row" style={{ padding: '2px 4px 8px' }}><b className="grow">连接</b><button className="btn xs" onClick={startNew}>＋ 新建</button></div>
          {state.profiles.map((p) => (
            <div key={p.id} className={`src-row ${sel === p.id ? 'on' : ''}`} style={{ borderRadius: 8 }} onClick={() => pick(p)}>
              <div className="row" style={{ flexWrap: 'nowrap' }}><span className={`dot ${p.hasKey || p.local ? 'ok' : 'wait'}`} /><b className="grow ellipsis">{p.name}</b>{state.defaultProfile === p.id && <span className="tag t2">默认</span>}</div>
              <div className="muted small ellipsis">{providers.find((x) => x.id === p.provider)?.name || p.provider} · {p.model || p.command}</div>
            </div>
          ))}
          {!state.profiles.length && <div className="muted small" style={{ padding: 8 }}>还没有连接，右侧填写后保存。</div>}
        </div>

        <div className="card" style={{ flex: 1, minWidth: 380 }}>
          <div className="row" style={{ marginBottom: 4 }}><b>{form.id ? `编辑：${form.name}` : '新建连接'}</b><span className="grow" />
            {form.id && state.defaultProfile !== form.id && <button className="btn xs" onClick={() => setConfig({ defaultProfile: form.id })}>设为默认</button>}
            {form.id && <button className="btn xs danger" onClick={remove}>删除</button>}
          </div>
          {F('服务商', <select className="input" value={form.provider} onChange={(e) => applyPreset(e.target.value)}>{providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>, preset?.keyHint)}
          {F('名称', <input className="input" style={{ width: 260 }} value={form.name} placeholder={preset?.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />)}
          {F('接口协议', <div className="seg">{Object.entries(protocols).map(([k, v]) => <button key={k} className={form.protocol === k ? 'on' : ''} title={v} onClick={() => setForm({ ...form, protocol: k as McProfile['protocol'] })}>{{ openai: 'OpenAI 兼容', anthropic: 'Anthropic Messages', command: '本地脚本' }[k] || k}</button>)}</div>)}
          {form.protocol === 'command'
            ? F('脚本命令', <input className="input" style={{ width: '100%' }} value={form.command || ''} placeholder='例如：python "D:\\tools\\my_llm.py"' onChange={(e) => setForm({ ...form, command: e.target.value })} />, '脚本从标准输入读取 {"system","user","model","maxTokens"}，把回复文本打印到标准输出')
            : <>
              {F('接口地址', <input className="input" style={{ width: '100%' }} value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} />)}
              {F('模型', <div className="row"><input className="input" list="mc-models" style={{ width: 280 }} value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} /><datalist id="mc-models">{[...new Set([...(preset?.models || []), ...models])].map((m) => <option key={m} value={m} />)}</datalist><button className="btn sm" onClick={fetchModels} disabled={!!busy}>{busy === 'models' ? '获取中…' : '获取模型列表'}</button></div>)}
              {F('API Key', <div className="row">
                <input className="input" type="password" autoComplete="off" style={{ width: 280 }} value={key} placeholder={form.hasKey ? '已保存（留空则不修改）' : local ? '本地接口可不填' : '粘贴 API Key'} onChange={(e) => setKey(e.target.value)} />
                {form.hasKey && <button className="btn sm" onClick={clearKey}>清除</button>}
              </div>, 'Key 加密保存在本机，不会显示或回传到界面')}
            </>}
          {F('超时（秒）', <input className="input" type="number" style={{ width: 100 }} value={form.timeoutSec} onChange={(e) => setForm({ ...form, timeoutSec: Number(e.target.value) })} />)}
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
            <button className="btn" onClick={test} disabled={busy === 'test'}>🔌 {busy === 'test' ? '测试中…' : '测试'}</button>
            <button className="btn primary" onClick={save} disabled={busy === 'save'}>保存</button>
          </div>
          {checks && (
            <div className={`callout ${checks.every((c) => c.ok) ? '' : 'warn'}`} style={{ display: 'block', marginTop: 10 }}>
              {checks.map((c) => <div key={c.name}>{c.ok ? '✅' : '❌'} <b>{c.name}</b>：{c.detail}{c.hint && <div className="small" style={{ marginLeft: 22 }}>💡 {c.hint}</div>}</div>)}
              <div className="small muted" style={{ marginTop: 4 }}>测试使用当前表单中的值（未保存也可测试）。</div>
            </div>
          )}
        </div>
      </div>

      <div className="section-rule">功能使用</div>
      <div className="card" style={{ padding: 0 }}>
        {state.features.map((f) => (
          <div key={f.name} className="suggest-row">
            <div className="grow" style={{ minWidth: 0 }}><b>{f.label}</b><div className="muted small ellipsis">{f.description}</div></div>
            <label className="check small">使用大模型<button type="button" className={`switch ${f.enabled ? 'on' : ''}`} onClick={() => setConfig({ features: { [f.name]: { enabled: !f.enabled } } })} /></label>
            <select className="input sm" value={f.profileId || ''} onChange={(e) => setConfig({ features: { [f.name]: { profileId: e.target.value || null } } })}>
              <option value="">默认连接</option>{state.profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <span className={`st ${f.status.ready ? 'st-ok' : 'st-wait'}`} style={{ minWidth: 120, textAlign: 'center' }} title={f.status.engine || f.status.reason}>{f.status.ready ? '可用' : f.status.reason}</span>
          </div>
        ))}
        {!state.features.length && <div className="muted small" style={{ padding: 12 }}>此应用没有注册使用大模型的功能。</div>}
      </div>

      <div className="section-rule">调用记录<span className="r muted small">本次运行 {calls.length} 次 · 成功 {okCount} · 失败 {calls.length - okCount}</span></div>
      {renderCalls ? renderCalls(calls) : (
        <div className="card" style={{ padding: 0, maxHeight: 360, overflow: 'auto' }}>
          {calls.map((c) => <div key={c.id} className="suggest-row small"><span className="muted">{fmt(c.time)}</span><b>{c.label}</b><span>{c.profile} · {c.model}</span><span className="grow" />{c.ok ? `${c.ms} ms · ${c.tokens || 0} tokens` : <span title={c.hint}>❌ {c.error}</span>}</div>)}
          {!calls.length && <div className="muted small" style={{ padding: 12 }}>暂无调用</div>}
        </div>
      )}
    </div>
  );
}
