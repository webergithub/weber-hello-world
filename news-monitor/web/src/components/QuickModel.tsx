// ⭐ 大模型快速配置: one dialog with the default address and model filled in. The API key comes from the preset next to
// the app when there is one (it never reaches this page) or is typed in; “确认保存” saves and allows networking.
import React, { useEffect, useState } from 'react';
import { GET, POST } from '../api';
import { useApp } from '../store';
import { Modal } from './ui';

type Quick = { baseURL: string; model: string; hasPresetKey: boolean; configured: boolean; current: { baseURL: string; model: string } };

export function QuickModelDialog({ onClose }: { onClose: (saved: boolean) => void }) {
  const { toast, refresh } = useApp();
  const [q, setQ] = useState<Quick | null>(null);
  const [f, setF] = useState({ baseURL: '', model: '', apiKey: '' });
  const [busy, setBusy] = useState(''); const [test, setTest] = useState<{ ok: boolean; message?: string; hint?: string; ms?: number } | null>(null);
  useEffect(() => { GET<Quick>('/api/model/quick').then((r) => { setQ(r); setF({ baseURL: r.baseURL, model: r.model, apiKey: '' }); }); }, []);
  const host = (() => { try { return new URL(f.baseURL).host; } catch { return f.baseURL; } })();
  const needKey = q && !q.hasPresetKey && !f.apiKey.trim();
  const doTest = async () => { setBusy('test'); setTest(null); try { setTest(await POST('/api/model/quick', { ...f, test: true })); } catch (e: any) { setTest({ ok: false, message: e.message }); } finally { setBusy(''); } };
  const save = async () => {
    setBusy('save');
    try { await POST('/api/model/quick', f); await refresh(); toast('success', `大模型已配置：${f.model} @ ${host}`, { category: '模型连接' }); onClose(true); }
    catch (e: any) { toast('warn', e.message, { category: '模型连接' }); } finally { setBusy(''); }
  };
  return (
    <Modal title="⭐ 大模型快速配置" onClose={() => onClose(false)} foot={<>
      <button className="btn" disabled={!!busy || !!needKey} onClick={doTest}>{busy === 'test' ? '测试中…' : '🔌 测试'}</button>
      <span className="grow" />
      <button className="btn" onClick={() => onClose(false)}>稍后</button>
      <button className="btn primary" autoFocus disabled={!!busy || !!needKey} onClick={save}>{busy === 'save' ? '保存中…' : '确认保存'}</button>
    </>}>
      {!q ? <div className="muted">正在读取…</div> : <div className="quick-form">
        <div className="field"><label>接口地址</label><input className="input" value={f.baseURL} onChange={(e) => setF({ ...f, baseURL: e.target.value })} /></div>
        <div className="field"><label>模型</label><input className="input" value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} /></div>
        <div className="field"><label>API Key</label><div>
          <input className="input" type="password" autoComplete="off" value={f.apiKey} onChange={(e) => setF({ ...f, apiKey: e.target.value })} placeholder={q.hasPresetKey ? '已预置（加密，不可见）—— 直接点“确认保存”即可' : '粘贴 API Key'} />
          <div className="hint">{q.hasPresetKey ? '已为你预置 Key；如需更换，在此填写新的 Key。' : '本应用没有预置 Key，请粘贴服务商提供的 API Key。'}Key 保存后加密存放，界面中不会显示。</div>
        </div></div>
        <div className="hint" style={{ marginTop: 6 }}>保存后将允许连接大模型：跟踪词解析、AI 识别、每日要闻、全景图等功能会把相关文字发送到 <b>{host}</b>。</div>
        {q.configured && <div className="hint">当前已配置：{q.current.model} @ {q.current.baseURL}，保存会替换它。</div>}
        {test && <div className={test.ok ? 'imp-assoc' : 'imp-warn'} style={{ marginTop: 8 }}>{test.ok ? `✅ 连接成功${test.ms ? `（${test.ms} ms）` : ''}` : `✗ ${test.message || '连接失败'}${test.hint ? ` —— ${test.hint}` : ''}`}</div>}
      </div>}
    </Modal>
  );
}

/** the starred, coloured call-to-action (welcome page, model page) */
export function QuickModelCard({ compact }: { compact?: boolean }) {
  const { state } = useApp(); const [open, setOpen] = useState(false);
  const ready = !!state?.ai.ready && state.ai.engine !== '本地测试替身';
  return <>
    <div className={`quick-card ${compact ? 'compact' : ''}`} onClick={() => setOpen(true)} role="button">
      <span className="qc-star">⭐</span>
      <div className="grow"><b>第一步：大模型快速配置</b><div className="small">{ready ? `已可用：${state!.ai.engine}。点击可重新配置。` : '默认使用 models.ascend.huawei.com · glm-5.3-flash，确认即可开始使用 AI 解析、AI 识别、每日要闻与全景图。'}</div></div>
      <button className="btn primary">⚡ {ready ? '重新配置' : '一键配置'}</button>
    </div>
    {open && <QuickModelDialog onClose={() => setOpen(false)} />}
  </>;
}
