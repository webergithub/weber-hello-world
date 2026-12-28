import React, { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useApp } from '../../app/ctx';
import ModelSettings, { protocolOf, hostOfUrl } from '../../agent-model/ModelSettings';


/**
 * 设置 → PPT_Agent（v3.11；v3.15 不默认任何服务商）：复用 DeepSeek Harness 的连接框架，服务商 / 协议（Messages 或 OpenAI 兼容）/ 地址 / 模型由用户选择。
 * “允许连接内网大模型”默认关闭，打开时二次确认（会把文档内容发给接口地址）；开关、调用方式、自动总结改了立即保存；
 * 接口地址 / 模型 / API Key / 推理强度 / 超时 / 轮询间隔 / 提示词点“保存”；没点保存的，在点“保存设置”、测试成功、离开这一页时也会保存（v4.9）；API Key 只写不读（加密保存，界面只显示是否已保存）。
 */
export default function PptAgentSettings({ saver = null }) {
  const app = useApp();
  const pa = (app.config && app.config.pptAgent) || {};
  const llm = pa.llm || {};
  const ai = (app.config && app.config.ai) || {};
  const providers = (ai.llm && ai.llm.providers) || [];
  const [f, setF] = useState(() => ({ provider: llm.provider || '', protocol: llm.protocol || '', baseURL: llm.baseURL || '', model: llm.model || '', reasoningEffort: llm.reasoningEffort || 'off', timeoutSec: llm.timeoutSec || 300, pollSec: pa.pollSec || 30, prompt: pa.prompt || '' }));
  const [saved, setSaved] = useState(f);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState('');
  const set = (p) => setF((x) => ({ ...x, ...p }));
  const apply = async (patch, msg) => {
    try { app.setConfig(await api.pptAgentSetConfig(patch)); if (msg) app.toast(msg, 'info', { cat: 'PPT_Agent' }); } catch (e) { app.toast(e.message, 'error'); }
  };
  const host = hostOfUrl(f.baseURL);
  const dirty = f !== saved && JSON.stringify(f) !== JSON.stringify(saved) || !!key.trim();
  const save = async (msg = 'PPT_Agent 设置已保存') => {
    setBusy('save');
    const patch = { llm: { provider: f.provider, protocol: protocolOf(f), baseURL: f.baseURL.trim(), model: f.model.trim(), reasoningEffort: f.reasoningEffort, timeoutSec: Math.max(10, Math.min(3600, Number(f.timeoutSec) || 300)) }, pollSec: Math.max(5, Math.min(3600, Number(f.pollSec) || 30)), prompt: f.prompt };
    if (key.trim()) patch.llm.apiKey = key.trim();
    try { app.setConfig(await api.pptAgentSetConfig(patch)); setSaved(f); setKey(''); if (msg) app.toast(msg, 'info', { cat: 'PPT_Agent' }); } finally { setBusy(''); }
  };
  const trySave = (msg) => save(msg).catch((e) => app.toast(e.message, 'error'));
  // 没点保存就离开 / 关闭程序：地址和模型都填了就保存，没填全的不保存并提示
  const last = useRef(null);
  last.current = !dirty ? null : f.baseURL.trim() && f.model.trim() ? () => trySave('大模型设置已保存') : () => app.toast('大模型设置没有保存：接口地址和模型都要填写', 'error');
  useEffect(() => {
    const bye = () => { if (last.current) last.current(); };
    window.addEventListener('beforeunload', bye);
    return () => { window.removeEventListener('beforeunload', bye); bye(); };
  }, []);
  if (saver) saver.current = dirty ? () => save('') : null;
  const mode = ai.mode || 'llm';
  // v3.20：连接部分（联网 / 服务商 / 协议 / 地址 / 模型 / Key / 🔌 测试）使用通用组件 agent-model/ModelSettings
  return (
    <div className="agent-settings plugin-settings">
      <ModelSettings form={f} setForm={set} apiKey={key} setApiKey={setKey} hasApiKey={!!llm.hasApiKey}
        onClearKey={() => apply({ llm: { apiKey: '' } }, '已清除 API Key')}
        allowNetwork={!!pa.allowNetwork} onToggleNetwork={(on) => apply({ allowNetwork: on }, on ? `已允许连接内网大模型（${host}）` : '已关闭内网大模型连接')}
        providers={providers}
        onTest={async (payload) => { const r = await api.pptAgentTest(payload); app.toast(r.ok ? `连接成功（${r.ms}ms）：${r.reply}` : `连接失败：${r.error}`, r.ok ? 'info' : 'error', { cat: 'PPT_Agent' }); if (r.ok && last.current) await last.current(); return r; }}
        labels={{ network: '允许连接内网大模型', sendWhat: '要处理的文档内容（页面标题、正文、讲解词）' }}
        afterNetwork={(
          <div className="row"><label>调用方式</label>
            <div className="seg">
              <button className={mode === 'llm' ? 'on' : ''} onClick={() => apply({ engine: 'llm' })}>内网大模型</button>
              <button className={mode === 'script' ? 'on' : ''} onClick={() => apply({ engine: 'script' })}>AI 调用脚本</button>
            </div>
            <span className={`tag ${ai.ok ? 'ok' : 'warn'}`}>{ai.ok ? `可用：${ai.model}` : '不可用'}</span>
            {!ai.ok && ai.reason ? <span className="small muted">{ai.reason}</span> : null}
          </div>
        )} />
      <div className="row"><label>超时</label><input className="input split-par" type="number" min="10" max="3600" value={f.timeoutSec} onChange={(e) => set({ timeoutSec: e.target.value })} /> <span className="muted">秒 / 文档</span>
        <label>轮询间隔</label><input className="input split-par" type="number" min="5" max="3600" value={f.pollSec} onChange={(e) => set({ pollSec: e.target.value })} /> <span className="muted">秒</span></div>
      <div className="row"><label>用于</label>
        <label className="chk"><input type="checkbox" checked={!!pa.auto} onChange={(e) => apply({ auto: e.target.checked })} /> 解析完成的文档自动总结入库（大模型接口）</label>
      </div>
      <div className="row top"><label>总结提示词</label><textarea className="input grow" rows={3} value={f.prompt} placeholder="留空使用内置提示词（标题 / 一句话概要 / 核心要点 / 各部分摘要 / 关键词）" onChange={(e) => set({ prompt: e.target.value })} /></div>
      <div className="row"><label />
        <button className="btn primary" disabled={!!busy} onClick={() => trySave()}>{busy === 'save' ? '保存中…' : '💾 保存'}</button>
        {dirty && <span className="tag warn">未保存</span>}
        <button className="btn ghost" onClick={() => app.go({ type: 'plugins' })}>🤖 打开 PPT_Agent</button>
      </div>
    </div>
  );
}
