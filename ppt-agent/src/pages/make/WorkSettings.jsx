import React, { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useApp } from '../../app/ctx';
import { StyleSelect, WorkSkillManager } from './WorkSkills';
import { usePageData } from '../../lib/usePageData';
import { SEARCH_PRESETS, confirmWeb } from './searchPresets';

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
    const p = on ? confirmWeb(c) : { allowWeb: false };
    if (!p) return;
    save(p, on ? '已允许工作模式联网搜集' : '已关闭工作模式联网搜集');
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
        <select className="input ws-preset" value={(SEARCH_PRESETS.find((p) => p[1] === url) || ['', ''])[1]} disabled={!c.allowWeb} onChange={(e) => { if (e.target.value) { setUrl(e.target.value); save({ searchUrl: e.target.value }); } }}>
          <option value="">自定义</option>
          {SEARCH_PRESETS.map(([l, u]) => <option key={u} value={u}>{l}</option>)}
        </select>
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
