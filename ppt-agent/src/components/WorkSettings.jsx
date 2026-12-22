import React, { useEffect, useState } from 'react';
import { api } from '../api';
import { useApp } from '../ctx';
import { StyleSelect, WorkSkillManager } from './WorkSkills';
import { usePageData } from '../usePageData';

/** 设置 → LLMWiki 工作模式（v3.22）：联网搜集（默认关闭，打开需确认）、搜索地址、最多步数；v3.31 版面组件开关 */
export default function WorkSettings() {
  const app = useApp();
  const pd = usePageData('set.work', () => api.workState().then((s) => s.config), { light: true });
  const c = pd.data, setC = pd.setData;
  const [url, setUrl] = useState('');
  const [steps, setSteps] = useState(24);
  useEffect(() => { if (c) { setUrl(c.searchUrl || ''); setSteps(c.maxSteps || 24); } }, [pd.at]);
  const [mgr, setMgr] = useState(false);
  if (!c) return <div className="muted small">加载中…</div>;
  const save = async (patch, msg = '已保存') => { try { const r = await api.workSetConfig(patch); setC(r); setUrl(r.searchUrl || ''); setSteps(r.maxSteps); app.toast(msg, 'info', { cat: '设置' }); } catch (e) { app.toast(e.message, 'error'); } };
  const toggleWeb = async (on) => {
    if (on && !confirm('允许工作模式联网搜集？\n\n打开后，LLMWiki 工作模式的 Agent 可以访问互联网公开网页（读取网页、用下面的搜索地址搜索），访问的网址会记在工作记录与运行日志中。')) return;
    save({ allowWeb: on }, on ? '已允许工作模式联网搜集' : '已关闭工作模式联网搜集');
  };
  return (
    <div className="ws-grid">
      <label className="chk"><input type="checkbox" checked={!!c.allowWeb} onChange={(e) => toggleWeb(e.target.checked)} /> 允许工作模式联网搜集</label>
      <label className="chk ws-design"><input type="checkbox" checked={c.design !== false} onChange={(e) => save({ design: e.target.checked }, e.target.checked ? '生成 PPT 时使用版面组件' : '生成 PPT 时只填写模板占位符')} /> 生成 PPT 时使用版面组件（卡片、数字、流程、时间线等）</label>
      <div className="row ws-row">
        <span className="ws-l">视觉风格</span>
        <StyleSelect value={c.style} disabled={c.design === false} onChange={(v) => save({ style: v })} />
        <button className="btn" onClick={() => setMgr(true)}>🧩 编辑技能…</button>
      </div>
      <div className="row ws-row">
        <span className="ws-l">搜索地址</span>
        <input className="input" value={url} disabled={!c.allowWeb} placeholder="https://搜索服务/search?q={q}&format=json" onChange={(e) => setUrl(e.target.value)} />
        <button className="btn" disabled={!c.allowWeb || url === (c.searchUrl || '')} onClick={() => save({ searchUrl: url })}>保存</button>
      </div>
      <div className="row ws-row">
        <span className="ws-l">最多步数</span>
        <input className="input ws-num" type="number" min={4} max={60} value={steps} onChange={(e) => setSteps(e.target.value)} />
        <button className="btn" disabled={Number(steps) === c.maxSteps} onClick={() => save({ maxSteps: Number(steps) })}>保存</button>
      </div>
      {mgr && <WorkSkillManager pick={c.style} onClose={() => { setMgr(false); api.workState().then((s) => setC(s.config)).catch(() => {}); }} />}
    </div>
  );
}
