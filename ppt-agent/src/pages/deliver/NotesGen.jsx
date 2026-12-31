import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, on } from '../../lib/api';
import { fmtTime } from '../../lib/format';
import { useApp } from '../../app/ctx';
import EtaLine from '../../ui/Eta';
import { emitSlide } from '../viewer/Panels';
import SkillManager from '../../ui/SkillManager';
import { usePageData } from '../../lib/usePageData';
import { WaitBtn, pending, usePending } from '../../ui/waits';
import { LastBar, findLast } from '../../ui/lastrun';

/**
 * 讲解词生成（v3.24）：选择讲解技能（自动 = 大模型经 skill 工具选择）、是否用 LLMWiki 资料、补充要求、本页 / 整份文件；
 * 显示三步过程、结果（按技能步骤分段、关键词、Wiki 资料、初稿）与历史；“采用为修正讲解词”。
 * 讲解技能管理：NotesSkillManager（公共窗口 ui/SkillManager.jsx + 本文件的 NOTES_SKILLS 描述）。
 */

const STEP_ICON = { draft: '①', skill: '🧩', 'draft-done': '①', wiki: '②', 'wiki-done': '②', compose: '③', done: '✅' };
const PICK = { user: '指定', tool: '大模型选择', reply: '大模型选择', fallback: '未选出，用通用讲解' };
let lastOpts = null; // 会话内记住上次的选择

/** 技能下拉：自动 + 按分类分组（只列允许手动选择的） */
function SkillSelect({ skills, value, onChange, className = 'input' }) {
  const groups = useMemo(() => {
    const m = new Map();
    for (const s of skills || []) if (s.userInvocable) { if (!m.has(s.category)) m.set(s.category, []); m.get(s.category).push(s); }
    return [...m.entries()];
  }, [skills]);
  return (
    <select className={className} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="auto">🤖 自动选择（大模型按页面内容选择技能）</option>
      {groups.map(([cat, list]) => <optgroup key={cat} label={cat}>{list.map((s) => <option key={s.name} value={s.name}>{s.title}{s.builtin ? '' : ' ✎'}</option>)}</optgroup>)}
    </select>
  );
}

function RecordView({ rec, slide, onAdopt }) {
  const app = useApp();
  const [showDraft, setShowDraft] = useState(false);
  if (!rec) return null;
  return (
    <div className="ng-rec">
      <div className="ng-rec-head">
        <span className="tag">🧩 {rec.skillTitle || rec.skill}</span>
        <span className="muted small">{PICK[rec.pick] || ''} · {rec.text.length} 字 · {rec.model} · {(rec.ms / 1000).toFixed(1)} 秒 · {fmtTime(rec.at)}</span>
        <div className="spacer" />
        <button className="btn tiny" onClick={() => { navigator.clipboard.writeText(rec.text); app.toast('已复制讲解词'); }}>复制</button>
        {onAdopt && <button className="btn tiny primary" disabled={slide && slide.notes === rec.text} onClick={() => onAdopt(rec)}>{slide && slide.notes === rec.text ? '✓ 已采用' : '采用为修正讲解词'}</button>}
      </div>
      <div className="ng-sections">
        {rec.sections.map((x, i) => <div key={i} className="ng-sec"><div className="ng-sec-step">{i + 1}. {x.step}</div><div className="ng-sec-text">{x.text}</div></div>)}
      </div>
      {rec.keywords.length > 0 && <div className="ng-kw"><span className="muted small">关键词</span>{rec.keywords.map((k) => <span key={k} className="chip">{k}</span>)}</div>}
      {rec.sources.length > 0 && (
        <div className="ng-src">
          <div className="muted small">LLMWiki 资料（{rec.sources.filter((x) => x.used).length} / {rec.sources.length} 份被引用）</div>
          {rec.sources.map((x) => (
            <div key={x.slug} className={`ng-src-row${x.used ? ' used' : ''}`}>
              <span className="link" onClick={() => app.go({ type: 'llmwiki', slug: x.slug, back: true })}>{x.used ? '★ ' : ''}{x.title}</span>
              <span className="muted small">{x.summary}</span>
            </div>
          ))}
        </div>
      )}
      {rec.extra && <div className="muted small">补充要求：{rec.extra}</div>}
      {rec.draft && <div className="ng-draft"><span className="link small" onClick={() => setShowDraft(!showDraft)}>{showDraft ? '▾' : '▸'} 初稿</span>{showDraft && <div className="ng-draft-text">{rec.draft}</div>}</div>}
    </div>
  );
}

export function NotesGenDialog({ slide, onClose, onGenerated }) {
  const app = useApp();
  const [st, setSt] = useState(null);
  const [opts, setOpts] = useState(() => lastOpts || null);
  const [scope, setScope] = useState('slide');
  const [skipExisting, setSkipExisting] = useState(true);
  const gen = usePending(`notesgen.${slide.id}`); // 关闭对话框再打开也知道还在生成（v3.39）
  const busy = !!gen;
  const [steps, setSteps] = useState([]);
  const [hist, setHist] = useState([]);
  const [cur, setCur] = useState(null);
  const [job, setJob] = useState(null);
  const [fileDone, setFileDone] = useState(null);
  const [mgr, setMgr] = useState(false);
  const pid = useRef(null);
  const load = () => api.notesGenState().then((s) => { setSt(s); setJob(s.job); setOpts((o) => o || { skill: s.defaultSkill, useWiki: s.useWiki, extra: '' }); });
  const loadHist = (pick) => api.notesGenHistory(slide.id).then((h) => { setHist(h); setCur(pick ? h.find((x) => x.id === pick) || h[0] || null : h[0] || null); });
  useEffect(() => { load(); }, []);
  useEffect(() => { loadHist(); setSteps([]); }, [slide.id]);
  useEffect(() => { if (opts) lastOpts = opts; }, [opts]);
  useEffect(() => on('notesGen', (e) => {
    if (e.progressId && e.progressId === pid.current) setSteps((x) => [...x, e.step]);
    if ('job' in e) setJob(e.job);
    if (e.step && e.job && e.step.slideId === slide.id) setSteps((x) => (e.step.k === 'draft' ? [e.step] : [...x, e.step]));
    if (e.finished) {
      setFileDone(e.finished);
      loadHist();
      api.slideDetail(slide.id).then(emitSlide).catch(() => {});
      app.toast(`讲解词整份生成${e.finished.cancelled ? '已中止' : '完成'}：${e.finished.fileName}，成功 ${e.finished.done} / ${e.finished.total} 页${e.finished.failed ? `，失败 ${e.finished.failed}` : ''}`, e.finished.failed ? 'warn' : 'info', { cat: '讲解词' });
    }
  }), [slide.id]);
  const err = (e) => app.toast(e.message, 'error', { cat: '讲解词', label: /大模型/.test(e.message) ? '去设置' : undefined, link: /大模型/.test(e.message) ? { type: 'view', view: { type: 'settings', focus: 'agent' } } : undefined });
  // 内容、技能与要求都没变：默认显示上次生成的，按钮变成“重新执行”
  const [last, setLast] = useState(null);
  const [fileLast, setFileLast] = useState(null);
  useEffect(() => { setFileLast(null); if (!opts || gen) return undefined; let off = false; const t = setTimeout(() => findLast('notes', { slideId: slide.id, skill: opts.skill, useWiki: opts.useWiki, extra: opts.extra }).then((l) => { if (!off) { setLast(l); if (l) setCur((c) => hist.find((h) => h.id === l.data.id) || c); } }), 200); return () => { off = true; clearTimeout(t); }; }, [slide.id, slide.md, opts, hist, !!gen, scope]);
  const run = async (force = false) => {
    if (scope === 'file') {
      try {
        setFileDone(null); setFileLast(null);
        const r = await api.notesGenFile(slide.file_id, { skill: opts.skill, useWiki: opts.useWiki, extra: opts.extra, skipExisting: skipExisting && !force, reuse: !force });
        if (r && r.reused) setFileLast(r); else setJob(r);
      } catch (e) { err(e); }
      return;
    }
    pid.current = `ng-${Date.now()}`;
    setSteps([]);
    try {
      const r = await pending(`notesgen.${slide.id}`, '正在生成本页讲解词', () => api.generateNotes(slide.id, { skill: opts.skill, useWiki: opts.useWiki, extra: opts.extra, progressId: pid.current }));
      emitSlide(await api.slideDetail(slide.id));
      await loadHist(r.record.id);
      if (onGenerated) onGenerated();
      app.toast(`已生成讲解词（${r.record.skillTitle}，${r.text.length} 字）`, 'info', { cat: '讲解词' });
    } catch (e) { err(e); setSteps((x) => [...x, { k: 'error', text: e.message }]); }
  };
  const adopt = async (rec) => {
    try { const s = await api.updateSlideText(slide.id, { notes: rec.text }); emitSlide(s); app.toast('已采用为修正讲解词'); } catch (e) { err(e); }
  };
  const aiOk = app.config && app.config.ai && app.config.ai.ok;
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal notes-gen" onClick={(e) => e.stopPropagation()} data-noopen>
        <div className="detail-head">
          <div className="dh-title">🤖 生成讲解词</div>
          <span className="muted small">{slide.file ? slide.file.name : ''} · 第 {slide.idx} 页 {slide.title || ''}</span>
          <div className="spacer" />
          <button className="btn small" onClick={() => setMgr(true)}>🧩 讲解技能</button>
          <button className="icon-btn" onClick={onClose}>✕</button>
        </div>
        {opts && st && (
          <div className="ng-form">
            <label>技能</label>
            <SkillSelect skills={st.skills} value={opts.skill} onChange={(v) => setOpts({ ...opts, skill: v })} />
            <label className="chk"><input type="checkbox" checked={opts.useWiki} onChange={(e) => setOpts({ ...opts, useWiki: e.target.checked })} /> 检索 LLMWiki 资料</label>
            <label>补充要求</label>
            <input className="input" value={opts.extra} placeholder="例如：面向客户 CIO，突出成本" onChange={(e) => setOpts({ ...opts, extra: e.target.value })} />
            <div className="seg small">
              <button className={scope === 'slide' ? 'on' : ''} onClick={() => setScope('slide')}>本页</button>
              <button className={scope === 'file' ? 'on' : ''} onClick={() => setScope('file')}>整份文件</button>
            </div>
            {scope === 'file' && <label className="chk"><input type="checkbox" checked={skipExisting} onChange={(e) => setSkipExisting(e.target.checked)} /> 跳过已有生成讲解词的页面</label>}
            <div className="spacer" />
            {job ? <button className="btn" disabled={job.cancelling} onClick={() => api.notesGenCancel()}>{job.cancelling ? '中止中…' : '■ 中止'}</button>
              : <WaitBtn before className="btn primary" waits={gen} disabled={!aiOk} title={aiOk ? app.config.ai.model : '需要在“设置 → PPT_Agent”中配置大模型'} onClick={() => run(false)}>{last && scope === 'slide' ? '↻ 重新执行' : '🤖 生成'}</WaitBtn>}
          </div>
        )}
        {!aiOk && <div className="notice warn" style={{ margin: '0 14px' }}>需要大模型 <span className="link" onClick={() => app.go({ type: 'settings', focus: 'agent' })}>去设置</span></div>}
        {job && (
          <div className="ng-job">
            <b>整份生成：{job.fileName}</b>
            <div className="progress"><div style={{ width: `${job.total ? Math.round((job.done / job.total) * 100) : 0}%` }} /></div>
            <span className="small">{job.done} / {job.total} 页{job.failed ? ` · 失败 ${job.failed}` : ''}{job.current ? ` · 正在第 ${job.current.idx} 页` : ''}</span>
            <EtaLine eta={job.eta} compact unit="页" />
          </div>
        )}
        {!job && fileLast && <div style={{ margin: '0 14px' }}><LastBar r={fileLast} disabled={!aiOk} onRerun={() => run(true)}><span className="muted">{fileLast.reused} 页</span></LastBar></div>}
        {!job && fileDone && <div className="notice" style={{ margin: '0 14px' }}>整份生成{fileDone.cancelled ? '已中止' : '完成'}：成功 {fileDone.done} / {fileDone.total} 页{fileDone.failed ? `，失败 ${fileDone.failed} 页（见运行日志）` : ''}</div>}
        <div className="ng-body">
          <div className="ng-hist">
            <div className="muted small">本页的生成记录（{hist.length}）</div>
            {hist.map((h) => (
              <div key={h.id} className={`ng-hist-row${cur && cur.id === h.id ? ' on' : ''}`} onClick={() => setCur(h)}>
                <div>{h.skillTitle || h.skill}{slide.notes === h.text ? ' ✓' : ''}</div>
                <div className="muted small">{fmtTime(h.at)} · {h.text.length} 字</div>
              </div>
            ))}
            {!hist.length && <div className="muted small">（还没有）</div>}
          </div>
          <div className="ng-main">
            {steps.length > 0 && (
              <div className="ng-steps">
                {steps.map((x, i) => <div key={i} className={`ng-step${x.k === 'error' ? ' err' : ''}`}><span className="ng-step-i">{x.k === 'error' ? '⚠' : STEP_ICON[x.k] || '·'}</span>{x.text}</div>)}
                {busy && <div className="ng-step muted"><span className="ng-step-i">…</span>进行中</div>}
              </div>
            )}
            {cur ? <RecordView rec={cur} slide={slide} onAdopt={adopt} /> : !steps.length && <div className="muted ng-empty">（尚未生成）</div>}
          </div>
        </div>
        {mgr && <NotesSkillManager onClose={() => { setMgr(false); load(); }} />}
      </div>
    </div>
  );
}

/** 讲解技能管理窗口（公共部分在 ui/SkillManager.jsx） */
const CAT = '讲解词';
const NOTES_SKILLS = {
  id: 'notesSkills', title: '讲解技能', cat: CAT,
  list: () => api.notesGenState(), get: api.notesSkillGet, save: ({ text, category, orig }) => api.notesSkillSave({ text, category, orig }),
  template: (_k, cur) => api.notesSkillTemplate((cur && !cur.builtin && cur.category) || '我的技能'),
  load: (cur) => api.notesSkillImport((cur && !cur.builtin && cur.category) || '导入'),
  copy: api.notesSkillCopy, remove: api.notesSkillDelete, restore: api.notesSkillRestore, folder: () => api.notesSkillDir().then((d) => api.openPath(d)),
  columns: () => [
    { key: 'category', label: '分类', className: 'nowrap' },
    { key: 'steps', label: '步骤', type: 'number', sort: (x) => x.steps.length, render: (x) => x.steps.length, hidden: true },
    { key: 'modelInvocable', label: '自动选择', className: 'nowrap', filterValue: (x) => (x.modelInvocable ? '允许' : '不允许'), render: (x) => (x.modelInvocable ? '✓' : '—'), hidden: true },
  ],
  flags: () => ['model', 'user'],
  canDefault: (x) => x.userInvocable, isDefault: (st, x) => st.defaultSkill === x.name, setDefault: (x) => api.notesGenSetConfig({ defaultSkill: x.name }),
  Head: ({ st, setSt, err }) => <><label className="small muted" style={{ marginLeft: 12 }}>默认</label><SkillSelect className="input small" skills={st.skills} value={st.defaultSkill} onChange={(v) => api.notesGenSetConfig({ defaultSkill: v }).then(setSt).catch(err)} /></>,
  Fields: ({ form, F, st }) => <div className="row"><label>分类</label><input className="input grow" list="ng-cats" value={form.category} onChange={(e) => F('category', e.target.value)} /><datalist id="ng-cats">{st.categories.map((c) => <option key={c} value={c} />)}</datalist></div>,
  More: ({ form, M, cur }) => (
    <>
      <div className="row"><label>字数</label><input className="input" style={{ width: 70 }} value={form.meta.minLen || ''} onChange={(e) => M('minLen', e.target.value.replace(/\D/g, ''))} /><span>~</span><input className="input" style={{ width: 70 }} value={form.meta.maxLen || ''} onChange={(e) => M('maxLen', e.target.value.replace(/\D/g, ''))} />
        <label>语气</label><input className="input grow" value={form.meta.tone || ''} onChange={(e) => M('tone', e.target.value)} /></div>
      {cur.steps && cur.steps.length > 0 && <div className="muted small">步骤：{cur.steps.join(' → ')}</div>}
    </>
  ),
};
const NotesSkillManager = ({ onClose }) => <SkillManager def={NOTES_SKILLS} onClose={onClose} />;

/** 设置 → 讲解词生成：默认技能、是否检索 LLMWiki、资料份数、技能管理入口 */
export function NotesGenSettings() {
  const app = useApp();
  const pd = usePageData('set.notesgen', () => api.notesGenState(), { light: true });
  const st = pd.data, setSt = pd.setData;
  const [mgr, setMgr] = useState(false);
  const load = () => pd.reload();
  const set = (p) => api.notesGenSetConfig(p).then((s) => { setSt(s); app.toast('讲解词生成设置已保存'); }).catch((e) => app.toast(e.message, 'error'));
  if (!st) return <div className="muted">加载中…</div>;
  return (
    <div className="ng-settings">
      <div className="row"><label>默认技能</label><SkillSelect skills={st.skills} value={st.defaultSkill} onChange={(v) => set({ defaultSkill: v })} /></div>
      <div className="row"><label className="chk"><input type="checkbox" checked={st.useWiki} onChange={(e) => set({ useWiki: e.target.checked })} /> 检索 LLMWiki 资料</label>
        <label>最多</label><input className="input" type="number" min={1} max={20} style={{ width: 70 }} defaultValue={st.wikiTop} key={st.wikiTop} onBlur={(e) => Number(e.target.value) !== st.wikiTop && set({ wikiTop: e.target.value })} /><span>份</span></div>
      <div className="row"><button className="btn" onClick={() => setMgr(true)}>🧩 管理讲解技能（{st.skills.length}）</button>
        <button className="btn ghost" onClick={() => api.notesSkillDir().then((d) => api.openPath(d))}>📂 技能文件夹</button><span className="muted small mono">{st.root}</span></div>
      {mgr && <NotesSkillManager onClose={() => { setMgr(false); load(); }} />}
    </div>
  );
}
