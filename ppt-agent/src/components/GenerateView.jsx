import React, { useEffect, useRef, useState } from 'react';
import { api, fmtSize, fmtTime, on, THEME_LABEL } from '../api';
import DataTable from './DataTable';
import { useApp } from '../ctx';
import SlidePreview from './SlidePreview';
import RefreshBar from './RefreshBar';
import { usePageData } from '../usePageData';
import { WaitBtn, WaitTip, firstWait, pending, usePending } from '../waits';
import { LastBar, findLast } from '../lastrun';

const NO_ROWS = [];

const EXAMPLES = ['航班过站保障介绍，包含封面、里程碑和 KPI', '对比格式的模板页面', '智慧机场 AI 平台架构', '时间线 路线图', '安全培训 视频'];

// 智能生成：描述 → 自动匹配候选页面 → 纵向列出不同内容的页面、横向列出每页的相似页 → 用户挑选 → 生成 PPT
export default function GenerateView({ state, setState }) {
  const app = useApp();
  const { desc = '', data = null, threshold = 0.75, theme = 'any', rows = null, made = null, mode = 'ai', pages = 0, bySection = true, histId = null, showHist = false } = state;
  // 生成历史（v3.19）：每次大纲 / 匹配结果都记录，可查询并恢复
  const stripAi = (d) => (d && d.ai ? { ...d, ai: { ...d.ai, rows: undefined } } : d);
  const saveHist = async (patch, fresh) => {
    try {
      if (fresh || !histId) { const id = await api.genHistorySave(patch); set({ histId: id }); return id; }
      await api.genHistorySave({ id: histId, ...patch }); return histId;
    } catch { return null; }
  };
  const aiOk = !!(app.config && app.config.ai && app.config.ai.ok);
  const [deck, setDeck] = useState({ job: null, feed: [] });
  const sk = usePageData('gen.skills', () => api.deckSkills(), { light: true });
  const skills = sk.data || NO_ROWS;
  const [skillMgr, setSkillMgr] = useState(false);
  const loadSkills = () => sk.reload();
  useEffect(() => { api.deckState().then(setDeck).catch(() => {}); return on('deck', setDeck); }, []);
  const activeSkill = skills.find((x) => x.active) || skills[0];
  const [input, setInput] = useState(desc);
  // 没做完的动作（离开页面再回来也知道，v3.39）：重新匹配 / 规划没完成时不能生成，生成、转换没完成时不能再点
  const [regroup, setRegroup] = useState(false); // 拖动阈值后等待重新匹配
  const planning = usePending('gen.plan');
  const making = usePending('gen.make');
  const unifying = usePending('gen.unify');
  const busy = !!planning || regroup;
  useEffect(() => { if (app.view && app.view.type === 'generate' && app.view.hist) set({ showHist: true }); else if (app.view && app.view.at && showHist) set({ showHist: false }); }, [app.view && app.view.at]); // eslint-disable-line react-hooks/exhaustive-deps
  const planWait = firstWait([mode === 'ai' && deck.job && { text: deck.job.cancelling ? '正在中止规划' : '正在规划大纲', view: null }, planning, regroup && { text: '正在重新匹配页面' }]);
  const runNo = useRef(0);
  const timer = useRef(null);
  const set = (patch) => setState((s) => ({ ...s, ...patch }));

  const run = async (text = input, th = threshold, th2 = theme, fresh = true) => {
    if (!text.trim()) return;
    const no = ++runNo.current;
    try {
      const d = await pending('gen.plan', '正在匹配页面', () => api.smartCandidates(text.trim(), { threshold: th, theme: th2 }));
      if (no !== runNo.current) return; // 又调整了阈值：以最后一次为准
      const rws = d.rows.map((r) => ({ ...r, on: true, picks: [r.pick] }));
      set({ desc: text.trim(), data: d, rows: rws, made: null, showHist: false });
      // 调整阈值 / 底色自动重新分组时更新同一条历史，主动匹配时新建一条
      saveHist(fresh ? { mode: 'match', desc: text.trim(), title: d.intent.topic || text.trim().slice(0, 40), data: { data: d, rows: rws, threshold: th, theme: th2 } } : { data: { data: d, rows: rws, threshold: th, theme: th2 } }, fresh);
    } catch (e) { app.toast('匹配失败：' + e.message, 'error'); }
  };
  // 调整相似阈值 / 底色偏好后自动重新分组
  const onThreshold = (v) => {
    set({ threshold: v });
    clearTimeout(timer.current);
    if (desc) { setRegroup(true); timer.current = setTimeout(() => { setRegroup(false); run(desc, v, theme, false); }, 350); }
  };
  const onTheme = (v) => { set({ theme: v }); if (desc && mode !== 'ai') run(desc, threshold, v, false); };
  // 大模型生成（v3.18）：PPT Skill + Wiki 资料 + 页面库 → 大纲与每页的选页（结果沿用下面的逐页挑选界面）
  const openHist = (h, more = {}) => {
    const d = h.data || {};
    const dd = d.data && d.data.ai ? { ...d.data, ai: { ...d.data.ai, rows: d.rows } } : d.data;
    setInput(h.desc || '');
    set({ showHist: false, histId: h.id, mode: h.mode === 'match' ? 'match' : 'ai', desc: h.desc, data: dd, rows: d.rows || [], threshold: d.threshold || threshold, theme: d.theme || theme, pages: d.pages || 0, bySection: d.bySection !== false,
      made: h.out_path && h.exists ? { path: h.out_path, size: 0, slides: h.slides, ids: [], pages: [], outputs: h.outputs || {}, report: h.report, sections: h.sections } : null, last: null, ...more });
  };
  const planAi = async (text = input, force = false) => {
    if (!text.trim()) return;
    const input0 = { desc: text.trim(), skillId: activeSkill && activeSkill.id, pages: Number(pages) || 0, theme };
    if (!force) { const l = await findLast('deck', input0); if (l) { openHist(l.data, { pages, theme, last: { at: l.at, changed: l.changed } }); return; } }
    set({ made: null, last: null });
    try {
      const p = await pending('gen.plan', '正在规划大纲', () => api.deckPlan(text.trim(), { skillId: activeSkill && activeSkill.id, pages: Number(pages) || 0, theme }));
      if (p.cancelled) { app.toast('已中止智能生成', 'info', { cat: '智能生成' }); return; }
      const dd = { intent: { topic: p.title, formats: [] }, candidates: p.candidates, threshold: null, ai: p };
      const rws = p.rows.map((r) => ({ ...r, on: true, picks: [r.pick] }));
      set({ desc: text.trim(), data: dd, rows: rws, showHist: false });
      saveHist({ mode: 'ai', desc: text.trim(), title: p.title, skill: p.skill.name, engine: p.engine, data: { data: stripAi(dd), rows: rws, pages, theme }, last: input0 }, true);
      app.toast(`大纲已生成：${p.rows.length} 页（${p.skill.name}）`, 'info', { cat: '智能生成' });
    } catch (e) { app.toast(e.message, 'error', { cat: '智能生成', label: aiOk ? undefined : '去设置', link: aiOk ? undefined : { type: 'view', view: { type: 'settings', focus: 'agent' } } }); }
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  // 每组可多选（相似度高的页面也可以同时加入），按组顺序、组内按页面顺序生成
  const list = (rows || []).map((r) => (r.picks ? r : { ...r, picks: r.pick ? [r.pick] : [] }));
  // 同一页面出现在多组（如大模型的备选）时只取第一次
  const chosen = [...new Set(list.filter((r) => r.on).flatMap((r) => r.items.filter((it) => r.picks.includes(it.id)).map((it) => it.id)))];
  // 按组分节（v3.19）：同一组（大模型生成为同一章节）的页面放在 PPT 的同一节
  const sectionMap = () => { const m = {}; for (const r of list.filter((x) => x.on)) for (const id of r.picks) if (!(id in m)) m[id] = String(r.section || r.title || '其他').slice(0, 60); return m; };
  const allPicked = list.length > 0 && list.every((r) => r.on && r.items.every((it) => r.picks.includes(it.id)));
  const togglePick = (i, id) => {
    const r = list[i];
    const picks = r.picks.includes(id) ? r.picks.filter((x) => x !== id) : [...r.picks, id];
    patchRow(i, { picks, pick: picks[0] || null, on: picks.length > 0 });
  };
  const patchRow = (i, p) => set({ rows: list.map((r, k) => (k === i ? { ...r, ...p } : r)) });
  const move = (i, d) => { const n = [...list]; const j = i + d; if (j < 0 || j >= n.length) return; [n[i], n[j]] = [n[j], n[i]]; set({ rows: n }); };
  const make = async () => {
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-T:]/g, '');
    const out = await api.saveFile(`智能生成_${((data && data.ai && data.ai.title) || desc || 'PPT').slice(0, 20).replace(/[\\/:*?"<>|\s]+/g, '_')}_${stamp}.pptx`, 'pptx', 'generate');
    if (!out) return;
    await pending('gen.make', `正在生成 PPT（${chosen.length} 页）`, () => makeNow(out));
  };
  const makeNow = async (out) => {
    try {
      // 第一步只生成新 PPT（保持原样）；之后在生成结果中逐页查看，并可另存统一为白底 / 黑底的版本
      const r = await api.generateDeck(chosen, out, { sections: bySection ? sectionMap() : null });
      const byId = new Map(list.flatMap((x) => x.items).map((it) => [it.id, it]));
      const pages = chosen.map((id) => byId.get(id)).filter((it) => it && (it.kind || 'ppt') === 'ppt'); // eslint-disable-line no-shadow
      let report = null;
      if (data && data.ai) {
        const rowOf = new Map(list.filter((x) => x.on).flatMap((x) => x.picks.map((id) => [id, x])));
        report = await api.deckReport(out, { title: data.ai.title, summary: data.ai.summary, desc, skill: data.ai.skill.name, engine: data.ai.engine, sources: data.ai.sources, rows: pages.map((it) => { const r = rowOf.get(it.id) || {}; return { ...it, section: r.section, title: r.title || it.title, purpose: r.purpose }; }) }).catch(() => null);
      }
      const secCount = bySection ? new Set(Object.values(sectionMap())).size : 0;
      set({ made: { path: out, size: r.size, slides: r.slides, ids: chosen, pages, outputs: {}, report, sections: secCount } });
      saveHist({ out_path: out, report: report || null, slides: r.slides, sections: secCount, made_at: Date.now(), data: { data: stripAi(data), rows: list, pages: state.pages, threshold, theme, bySection } });
      app.toast(`已生成 PPT：${r.slides} 页 → ${out}${r.size ? '（' + fmtSize(r.size) + '）' : ''}`, 'info', { label: '打开', link: { type: 'open', path: out }, cat: '智能生成' });
    } catch (e) { app.toast('生成失败：' + e.message, 'error'); }
  };
  const unify = async (to) => {
    if (!made) return;
    try {
      const r = await pending('gen.unify', `正在转换为${to === 'light' ? '白底' : '黑底'}`, () => api.unifyDeck(made.path, made.ids, to));
      const outputs = { ...made.outputs, [to]: { path: r.path, size: r.size, converted: r.converted, slides: r.slides } };
      set({ made: { ...made, outputs } });
      if (histId) api.genHistorySave({ id: histId, outputs }).catch(() => {});
      app.toast(`已另存${to === 'light' ? '白底' : '黑底'}版本：${r.path}（转换 ${r.converted}/${r.slides} 页）`, 'info', { label: '打开', link: { type: 'open', path: r.path }, cat: '智能生成' });
    } catch (e) { app.toast('转换失败：' + e.message, 'error'); }
  };
  const fileName = (p) => String(p || '').split(/[\\/]/).pop();
  const step = made ? 3 : chosen.length ? 2 : 1;
  const steps = <div className="gen-steps">{['挑选页面', '生成新 PPT', '统一白底 / 黑底'].map((t, k) => <span key={t} className={`gs ${step === k + 1 ? 'on' : step > k + 1 ? 'done' : ''}`}><b>{step > k + 1 ? '✓' : k + 1}</b>{t}</span>)}</div>;

  return (
    <div className="view">
      <div className="view-head">
        <div className="vh-title">✨ 智能生成</div>
        <div className="seg">{[['ai', '🤖 大模型生成'], ['match', '🧩 按页匹配（离线）']].map(([k, l]) => <button key={k} className={mode === k ? 'on' : ''} onClick={() => set({ mode: k, data: null, rows: null, made: null, last: null })}>{l}</button>)}</div>
        <button className={`btn small ${showHist ? 'primary' : 'ghost'}`} onClick={() => set({ showHist: !showHist })}>🕘 生成历史</button>
        <div className="spacer" />
        <RefreshBar compact />
        {mode === 'match' && <div className="gen-ctl" title="相似度不低于该值的页面归为同一组（横向展示）">
          <span>相似阈值</span>
          <input type="range" min="0.5" max="0.98" step="0.01" value={threshold} onChange={(e) => onThreshold(Number(e.target.value))} />
          <b>{Math.round(threshold * 100)}%</b>
        </div>}
        <div className="gen-ctl">
          <span>默认选择</span>
          <div className="seg small">{[['any', '不限'], ['light', '白底'], ['dark', '黑底']].map(([k, v]) => <button key={k} className={theme === k ? 'on' : ''} onClick={() => onTheme(k)}>{v}</button>)}</div>
        </div>
      </div>
      {showHist && <GenHistory onClose={() => set({ showHist: false })} onOpen={(h) => openHist(h)} />}
      {!showHist && <>
      <div className="search-bar">
        <textarea className="input big gen-input" rows={2} placeholder={mode === 'ai' ? '例如：给集团领导做一份航班过站保障年度汇报，约 12 页，突出准点率提升和下一步计划' : '例如：做一份航班过站保障介绍，包含封面、关键里程碑、KPI 统计和优化建议；或：需要一个对比格式的模板页面'} value={input}
          onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !planWait) (mode === 'ai' ? planAi() : run()); }} />
        {mode === 'ai'
          ? (deck.job ? <button className="btn big danger-outline" disabled={deck.job.cancelling} onClick={() => api.deckCancel()}>{deck.job.cancelling ? '正在中止…' : '⏹ 中止'}</button>
            : <button className="btn primary big" disabled={!!planWait || !aiOk} onClick={() => planAi()}>🤖 生成大纲</button>)
          : <button className="btn primary big" disabled={busy} onClick={() => run()}>{busy ? '匹配中…' : '🔎 智能匹配'}</button>}
      </div>
      {mode === 'ai' && !made && (
        <div className="deck-opts">
          <span className="muted small">PPT Skill</span>
          <select className="input" value={(activeSkill && activeSkill.id) || ''} onChange={(e) => api.deckSetSkill(e.target.value).then(sk.setData)}>{skills.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          <button className="btn small ghost" onClick={() => setSkillMgr(true)}>⚙ 管理 Skill</button>
          <span className="muted small">页数</span>
          <input className="input split-par" type="number" min="0" max="60" value={pages || ''} placeholder="按 Skill" onChange={(e) => set({ pages: e.target.value })} />
          {!aiOk && <><span className="tag warn">未配置大模型</span><button className="btn small" onClick={() => app.go({ type: 'settings', focus: 'agent' })}>⚙ PPT_Agent 设置</button></>}
          {activeSkill && <span className="muted small ellipsis deck-skill-desc" title={activeSkill.description}>{activeSkill.description}</span>}
        </div>
      )}
      {mode === 'ai' && state.last && !deck.job && <LastBar r={state.last} waits={planWait} disabled={!aiOk} onRerun={() => planAi(desc, true)} />}
      {mode === 'ai' && !made && (deck.job || (deck.feed.length > 0 && !data)) && <DeckFeed deck={deck} />}
      {skillMgr && <SkillManager onClose={() => { setSkillMgr(false); loadSkills(); }} />}
      {mode === 'match' && !data && (
        <div className="search-empty">
          <p>根据描述中的<b>主题</b>做中英文混合检索（本地 RAG），并识别<b>版式要求</b>（对比、目录、封面、时间线 / 路线图、流程、表格、图表、架构、总结、图片）。匹配结果按相似阈值分组：<b>纵向</b>每行是一种不同内容的页面，<b>横向</b>是与之相似的页面（如黑底 / 白底版本、不同版本副本），每行选择一页后生成 PPT。</p>
          <div className="chips">{EXAMPLES.map((x) => <span key={x} className="chip link" onClick={() => { setInput(x); run(x); }}>{x}</span>)}</div>
        </div>
      )}
      {made && (
        <div className="gen-made">
          {steps}
          <div className="gm-head">
            <div className="gm-title">✅ 已生成 <b title={made.path}>{fileName(made.path)}</b><span className="muted small"> · {made.slides} 页{made.sections ? ` · ${made.sections} 节` : ''}{made.size ? ` · ${fmtSize(made.size)}` : ''}</span></div>
            <div className="spacer" />
            <WaitTip w={unifying} />
            <button className="btn primary" disabled={!!unifying} onClick={() => unify('light')}>⬜ 统一为白底</button>
            <button className="btn primary" disabled={!!unifying} onClick={() => unify('dark')}>⬛ 统一为黑底</button>
            <button className="btn small ghost" title="在资源管理器中显示并选中该文件" onClick={() => { api.showItem(made.path); }}>📂</button><button className="btn" onClick={() => api.openPath(made.path)}>打开</button>
            <button className="btn ghost" onClick={() => set({ made: null })}>← 返回继续挑选</button>
          </div>
          {made.report && <div className="gm-out"><span className="tag">生成说明</span><b title={made.report}>{fileName(made.report)}</b><button className="btn tiny ghost" title="在资源管理器中显示" onClick={() => api.showItem(made.report)}>📂</button><button className="btn tiny" onClick={() => api.openPath(made.report)}>打开</button></div>}
          {['light', 'dark'].filter((k) => made.outputs[k]).map((k) => (
            <div key={k} className="gm-out"><span className={`tag theme-${k}`}>{k === 'light' ? '白底版' : '黑底版'}</span><b title={made.outputs[k].path}>{fileName(made.outputs[k].path)}</b>
              <span className="muted small">转换 {made.outputs[k].converted}/{made.outputs[k].slides} 页{made.outputs[k].size ? ` · ${fmtSize(made.outputs[k].size)}` : ''}</span>
              <button className="btn tiny ghost" title="在资源管理器中显示并选中该文件" onClick={() => { api.showItem(made.outputs[k].path); }}>📂</button><button className="btn tiny" onClick={() => api.openPath(made.outputs[k].path)}>打开</button><button className="btn tiny" onClick={() => api.showItem(made.outputs[k].path)}>📂 位置</button></div>
          ))}
          <div className="gm-pages">
            {made.pages.map((it, k) => (
              <div key={`${it.id}-${k}`} className="gm-page" onDoubleClick={() => app.openSlide(it.id, [...new Set(made.pages.map((x) => x.file_id))])}>
                <SlidePreview slide={it} />
                <div className="gc-info">
                  <div className="small"><b>第 {k + 1} 页</b> <span className={`tag theme-${it.theme}`}>{THEME_LABEL[it.theme]}</span></div>
                  <div className="small ellipsis" title={it.title}>{it.title || '（无标题）'}</div>
                  <div className="muted small ellipsis" title={it.filePath}>来自 {it.fileName} 第 {it.idx} 页</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {data && !made && (
        <>
          {data.ai ? (
            <div className="deck-plan-head">
              <div><b className="dp-title">📑 {data.ai.title}</b>{data.ai.summary ? <span className="muted small"> · {data.ai.summary}</span> : null}</div>
              <div className="small muted">PPT Skill：{data.ai.skill.name} · 大模型：{data.ai.engine} · 候选 {data.ai.candidates} 页 · 用时 {(data.ai.ms / 1000).toFixed(1)} 秒{data.ai.keywords.length ? ` · 关键词：${data.ai.keywords.join('、')}` : ''}</div>
              {data.ai.sources.length > 0 && <div className="dp-src"><span className="muted small">参考 Wiki 资料</span>{data.ai.sources.map((x) => <span key={x.slug} className="chip link" onClick={() => app.go({ type: 'llmwiki', slug: x.slug })}>📖 {x.title}</span>)}</div>}
              <div className="dp-ops"><WaitBtn before className="btn small" waits={[planWait, making]} onClick={() => planAi(desc)}>↻ 重新规划</WaitBtn><button className="btn small ghost" onClick={() => set({ data: null, rows: null })}>✎ 修改需求</button></div>
            </div>
          ) : (
          <div className="analysis">
            <span className="muted">理解：</span>
            {data.intent.topic && <span className="qgroup"><b>主题</b> {data.intent.topic}</span>}
            {data.intent.formats.map((f) => <span key={f} className="qgroup"><b>版式</b> {f}</span>)}
            <span className="muted small">候选 {data.candidates} 页 → {list.length} 组不同内容（阈值 {Math.round(data.threshold * 100)}%）</span>
          </div>)}
          <div className="gen-rows">
            {!list.length && <div className="empty-tip">没有匹配的页面，换个描述或先解析更多 PPT</div>}
            {list.map((r, i) => (
              <React.Fragment key={r.items[0].id}>
              {r.section && (i === 0 || list[i - 1].section !== r.section) && <div className="gen-section">{r.section}</div>}
              <div className={`gen-row ${r.on ? '' : 'off'}`}>
                <div className="gr-head">
                  <label className="chk"><input type="checkbox" checked={r.on} onChange={() => patchRow(i, { on: !r.on })} /> <b>{i + 1}</b></label>
                  <div className="gr-title" title={r.purpose || r.title}>{r.title}{r.purpose ? <span className="muted small gr-purpose">{r.purpose}</span> : null}</div>
                  <div className="gr-meta">{r.formats.map((f) => <span key={f} className="tag accent">{f}</span>)}<span className="muted small">{data.ai ? `候选 ${r.total}` : `相似页 ${r.total}`}{r.picks.length > 1 ? ` · 已选 ${r.picks.length} 页` : ''}</span></div>
                  <div className="gr-ops"><button className="btn tiny" onClick={() => patchRow(i, { picks: r.items.map((it) => it.id), on: true })}>本组全选</button><button className="btn tiny ghost" disabled={r.picks.length <= 1} onClick={() => patchRow(i, { picks: [r.items[0].id], pick: r.items[0].id })}>只留代表页</button></div>
                  <div className="gr-ops"><button className="btn tiny" disabled={i === 0} onClick={() => move(i, -1)}>↑</button><button className="btn tiny" disabled={i === list.length - 1} onClick={() => move(i, 1)}>↓</button></div>
                </div>
                <div className="gr-items">
                  {r.items.map((it, k) => (
                    <div key={it.id} className={`gen-card ${r.picks.includes(it.id) ? 'picked' : ''}`} onClick={() => togglePick(i, it.id)} onDoubleClick={() => app.openSlide(it.id, [...new Set(list.flatMap((x) => x.items.map((y) => y.file_id)))])}>
                      <SlidePreview slide={it} />
                      <div className="gc-info">
                        <div className="small ellipsis" title={it.filePath}>{it.fileName} · 第 {it.idx} 页</div>
                        <div className="small"><span className={`tag theme-${it.theme}`}>{THEME_LABEL[it.theme]}</span>{k === 0 ? <span className="tag hit">{data.ai ? '大模型选择' : '代表页'}</span> : data.ai ? <span className="muted">备选</span> : <span className="muted">相似 {Math.round(it.sim * 100)}%</span>}{it.notes ? <span className="muted"> · 有讲解词</span> : ''}</div>
                      </div>
                      {r.picks.includes(it.id) && <span className="gc-check">✓ 已选{r.picks.length > 1 ? ` ${r.picks.indexOf(it.id) + 1}` : ''}</span>}
                      <button className="gc-zoom" title="逐页浏览" onClick={(e) => { e.stopPropagation(); app.openSlide(it.id, [...new Set(list.flatMap((x) => x.items.map((y) => y.file_id)))]); }}>⛶</button>
                    </div>
                  ))}
                </div>
              </div>
              </React.Fragment>
            ))}
          </div>
          <div className="gen-foot">
            {steps}
            <span className="badge">将生成 {chosen.length} 页</span>
            <div className="spacer" />
            <label className="chk" title="生成的 PPT 中，同一组的页面放在同一节"><input type="checkbox" checked={bySection} onChange={(e) => set({ bySection: e.target.checked })} /> 按组分节</label>
            <button className="btn" onClick={() => set({ rows: allPicked ? list.map((r) => ({ ...r, on: true, picks: [r.items[0].id], pick: r.items[0].id })) : list.map((r) => ({ ...r, on: true, picks: r.items.map((it) => it.id), pick: r.items[0].id })) })}>{allPicked ? '↩ 每组只选一页' : '✅ 全选所有页面'}</button>
            <button className="btn" onClick={() => set({ rows: list.map((r) => ({ ...r, on: true, picks: r.picks.length ? r.picks : [r.items[0].id] })) })}>每组都选上</button>
            <button className="btn" disabled={!chosen.length || !!planWait} onClick={() => app.basket.add(chosen)}>＋ 加入导出篮</button>
            <WaitBtn before className="btn primary" waits={[planWait, making]} disabled={!chosen.length} onClick={make}>📄 生成新 PPT</WaitBtn>
          </div>
        </>
      )}
      </>}
    </div>
  );
}

const DECK_ICON = { start: '✨', understand: '💡', wiki: '📖', search: '🔎', send: '📤', reply: '📥', missing: '⚠', done: '✅', fail: '❌', cancel: '⏹' };
/** 生成过程（v3.18）：理解需求 → 查 Wiki 资料 → 检索页面 → 发送给大模型 → 收到大纲 → 校验与补全 */
function DeckFeed({ deck }) {
  const [open, setOpen] = useState(null);
  const ref = useRef(null);
  useEffect(() => { if (ref.current) ref.current.scrollTop = ref.current.scrollHeight; }, [deck.feed.length]);
  return (
    <div className="wiki-feed deck-feed">
      <div className="wf-head"><b>🧪 生成过程</b>{deck.job ? <span className="small">{deck.job.label}…</span> : <span className="muted small">上次生成的过程</span>}</div>
      <div className="wf-list" ref={ref}>
        {deck.feed.map((x) => (
          <div key={x.seq} className={`wf-row lv-${x.level} k-${x.kind}`} onClick={() => x.detail && setOpen(open === x.seq ? null : x.seq)}>
            <span className="wf-time">{new Date(x.at).toLocaleTimeString()}</span>
            <span className="wf-ic">{DECK_ICON[x.kind] || '•'}</span>
            <span className="wf-text">{x.text}{x.detail ? <span className="wf-more">{open === x.seq ? '收起' : '详情 ›'}</span> : null}{open === x.seq && <pre className="wf-detail">{x.detail}</pre>}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** PPT Skill 管理（v3.18）：内置“通用汇报”自动装载；可新建、编辑（内置的也可以，能恢复）、复制、导入（.md / .skill / .zip）、删除、设为当前 */
function SkillManager({ onClose }) {
  const app = useApp();
  const [list, setList] = useState([]);
  const [cur, setCur] = useState(null);
  const [form, setForm] = useState(null);
  const load = (pickId) => api.deckSkills().then((l) => { setList(l); const c = l.find((x) => x.id === (pickId || (cur && cur.id))) || l.find((x) => x.active) || l[0]; setCur(c); setForm(c ? { name: c.name, description: c.description || '', body: c.body } : null); });
  useEffect(() => { load(); }, []);
  const pick = (c) => { setCur(c); setForm({ name: c.name, description: c.description || '', body: c.body }); };
  const err = (e) => app.toast(e.message, 'error', { cat: '智能生成' });
  const save = () => api.deckSaveSkill({ id: cur && !cur.isNew ? cur.id : undefined, ...form }).then((s) => { app.toast(`已保存 Skill：${s.name}`, 'info', { cat: '智能生成' }); load(s.id); }).catch(err);
  const changed = cur && form && (cur.isNew || form.name !== cur.name || form.description !== (cur.description || '') || form.body !== cur.body);
  const cols = [
    { key: 'name', label: 'Skill', render: (x) => <span>{x.active ? '✅ ' : ''}{x.name}</span> },
    { key: 'builtin', label: '类型', className: 'nowrap', sort: (x) => (x.builtin ? 0 : 1), filterValue: (x) => (x.modified ? '内置（已修改）' : x.builtin ? '内置' : '自定义'), render: (x) => (x.modified ? <span className="tag warn">已修改</span> : x.builtin ? <span className="tag">内置</span> : '自定义') },
    { key: 'mtime', label: '修改时间', type: 'date', render: (x) => (x.mtime ? fmtTime(x.mtime) : '') },
  ];
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal skill-mgr" onClick={(e) => e.stopPropagation()}>
        <div className="detail-head"><div className="dh-title">⚙ PPT Skill</div><span className="muted small">{list.length} 个</span><div className="spacer" />
          <button className="btn small" onClick={() => api.deckSkillTemplate().then((t) => { setCur({ id: null, isNew: true, builtin: false, name: '新 Skill' }); const m = t.match(/^---[\s\S]*?---\n?([\s\S]*)$/); setForm({ name: '新 Skill', description: '', body: (m ? m[1] : t).trim() }); })}>＋ 新建</button>
          <button className="btn small" onClick={() => api.deckImportSkill().then((s) => { if (s) { app.toast(`已导入 Skill：${s.name}`, 'info', { cat: '智能生成' }); load(s.id); } }).catch(err)}>📥 导入…</button>
          <button className="icon-btn" onClick={onClose}>✕</button></div>
        <div className="skill-body">
          <div className="skill-list"><DataTable id="deckSkills" columns={cols} rows={list} rowKey={(x) => x.id} onRowClick={pick} rowClass={(x) => (cur && x.id === cur.id ? 'row-sel' : '')} /></div>
          {form && (
            <div className="skill-edit">
              <div className="row"><label>名称</label><input className="input grow" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
              <div className="row"><label>说明</label><input className="input grow" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
              <textarea className="input skill-text" value={form.body} spellCheck={false} onChange={(e) => setForm({ ...form, body: e.target.value })} />
              <div className="row">
                <button className="btn primary" disabled={!changed} onClick={save}>💾 保存</button>
                {!cur.isNew && <button className="btn" disabled={cur.active} onClick={() => api.deckSetSkill(cur.id).then(() => { app.toast(`当前 Skill：${cur.name}`, 'info', { cat: '智能生成' }); load(cur.id); }).catch(err)}>{cur.active ? '✅ 当前使用' : '设为当前'}</button>}
                {!cur.isNew && <button className="btn" onClick={() => api.deckCopySkill(cur.id).then((s) => load(s.id)).catch(err)}>⧉ 复制</button>}
                {cur.path && <button className="btn ghost" title="在资源管理器中显示" onClick={() => api.showItem(cur.path)}>📂</button>}
                <div className="spacer" />
                {cur.modified && <button className="btn" onClick={() => confirm(`把「${cur.name}」恢复为内置的内容？你的修改会移到回收站（可还原）。`) && api.deckRestoreSkill(cur.id).then((s) => { app.toast(`已恢复内置 Skill：${s.name}`, 'info', { cat: '智能生成' }); load(s.id); }).catch(err)}>↺ 恢复内置</button>}
                {!cur.builtin && !cur.isNew && <button className="btn ghost" onClick={() => confirm(`把 Skill「${cur.name}」移到回收站？`) && api.deckDeleteSkill(cur.id).then(() => load()).catch(err)}>🗑 删除</button>}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** 生成历史（v3.19）：每次大纲规划 / 按页匹配的结果与生成的 PPT，可搜索、筛选、恢复到挑选界面继续调整或重新生成 */
function GenHistory({ onClose, onOpen }) {
  const app = useApp();
  const pd = usePageData('gen.history', () => api.genHistory(), { light: true });
  const rows = pd.data;
  const [sel, setSel] = useState(() => new Set());
  const load = () => pd.reload();
  const name = (p) => String(p || '').split(/[\\/]/).pop();
  const open = (r) => api.genHistoryGet(r.id).then((h) => h && onOpen({ ...h, exists: r.exists })).catch((e) => app.toast(e.message, 'error'));
  const cols = [
    { key: 'at', label: '时间', type: 'date', render: (r) => fmtTime(r.at) },
    { key: 'mode', label: '方式', className: 'nowrap', filterValue: (r) => (r.mode === 'match' ? '按页匹配' : '大模型生成'), render: (r) => (r.mode === 'match' ? '🧩 按页匹配' : '🤖 大模型') },
    { key: 'desc', label: '需求', render: (r) => <span className="link" title={r.desc} onClick={() => open(r)}>{r.desc}</span> },
    { key: 'title', label: '标题 / 主题' },
    { key: 'skill', label: 'PPT Skill', className: 'small' },
    { key: 'rows', label: '页数', type: 'number', sort: (r) => r.slides || r.rows, render: (r) => (r.slides ? `${r.slides}（${r.rows} 组）` : `${r.rows} 组`) },
    { key: 'out_path', label: '生成的 PPT', sort: (r) => r.made_at || 0, filterValue: (r) => (r.out_path ? '已生成' : '未生成'), render: (r) => (r.out_path ? <span title={r.out_path}>{r.exists ? '' : '（文件已不存在）'}{name(r.out_path)}{r.sections ? <span className="muted small"> · {r.sections} 节</span> : null}</span> : <span className="muted">未生成</span>) },
    { key: 'made_at', label: '生成时间', type: 'date', hidden: true, render: (r) => (r.made_at ? fmtTime(r.made_at) : '') },
    { key: 'ops', label: '操作', nosort: true, nofilter: true, className: 'nowrap', render: (r) => <>
      <button className="btn tiny primary" onClick={() => open(r)}>↩ 打开</button>
      {r.out_path && r.exists && <><button className="btn tiny ghost" title="在资源管理器中显示" onClick={() => api.showItem(r.out_path)}>📂</button><button className="btn tiny" onClick={() => api.openPath(r.out_path)}>打开 PPT</button></>}
      {r.report && <button className="btn tiny ghost" onClick={() => api.openPath(r.report)}>生成说明</button>}
    </> },
  ];
  return (
    <div className="gen-hist">
      <div className="wf-head"><b>🕘 生成历史</b><span className="muted small">{rows ? `${rows.length} 条` : ''}</span><div className="spacer" /><button className="btn small ghost" onClick={onClose}>✕ 关闭</button></div>
      <DataTable id="genHistory" columns={cols} rows={rows || []} rowKey={(r) => r.id} empty={rows ? '还没有生成记录' : '加载中…'} selectable selected={sel} onSelect={setSel}
        actions={<button className="btn small" disabled={!sel.size} onClick={() => confirm(`删除所选的 ${sel.size} 条生成记录移到回收站？（生成的 PPT 文件不受影响）`) && api.genHistoryDelete([...sel]).then(() => { setSel(new Set()); load(); })}>🗑 删除所选</button>} />
    </div>
  );
}
