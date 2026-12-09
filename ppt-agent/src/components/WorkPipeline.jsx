import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, fmtTime } from '../api';
import { useApp } from '../ctx';
import { Md } from './LlmWikiView';
import DataTable from './DataTable';

// v3.25 工作模式分步生成：步骤条、plan.md / content.md 编辑（编辑 / 预览 / 保存 / 历史版本 / 单页重写）、生成检查
export const STAGES = [['analyze', '拆解'], ['plan', '计划'], ['write', '撰写'], ['content', '内容'], ['done', '生成']];
const stageIdx = (s) => { const i = STAGES.findIndex((x) => x[0] === (s === 'build' ? 'done' : s)); return i < 0 ? 0 : i; };
const fileName = (p) => String(p || '').split(/[\\/]/).pop();
// 编辑中的草稿：会话内按 工作 + 文档 记住（切换页签 / 工作不丢）
const DRAFTS = new Map();

export function Stepper({ run, job, onTab }) {
  const cur = stageIdx(job ? job.stage : run.stage);
  const running = !!job;
  return (
    <div className="wp-steps">
      {STAGES.map(([k, l], i) => (
        <React.Fragment key={k}>
          {i > 0 && <span className={`wp-line ${i <= cur ? 'on' : ''}`} />}
          <button className={`wp-step ${i < cur || (i === cur && run.stage === 'done' && !running) ? 'done' : ''} ${i === cur ? 'cur' : ''} ${i === cur && running ? 'run' : ''}`} onClick={() => onTab(k === 'plan' ? 'plan' : k === 'content' || k === 'write' ? 'content' : k === 'done' ? 'check' : 'feed')}>
            <span className="wp-dot">{i < cur || (i === cur && run.stage === 'done' && !running) ? '✓' : i + 1}</span>{l}
          </button>
        </React.Fragment>
      ))}
    </div>
  );
}

/** 当前步骤的主操作 */
export function PipeActions({ run, job, otherBusy, drafts, saveDraft }) {
  const app = useApp();
  if (job) return null;
  const st = run.stage || 'analyze';
  const call = async (fn, kind) => {
    try {
      if (kind && drafts[kind] != null) await saveDraft(kind);
      await fn();
    } catch (e) { app.toast(e.message, 'error', { cat: 'LLMWiki 工作' }); }
  };
  const write = (o) => call(() => api.workWrite(run.id, o), 'plan');
  const build = () => call(() => api.workBuild(run.id, {}), 'content');
  const redo = () => { if (confirm('按 plan.md 全部重写？当前的 content.md 先存进“历史版本”。')) write({ redo: true }); };
  const dis = otherBusy;
  return (
    <div className="wp-acts">
      {st === 'analyze' && <button className="btn primary" disabled={dis} onClick={() => call(() => api.workAnalyze(run.id))}>↻ 重新拆解</button>}
      {st === 'plan' && <>
        <button className="btn" disabled={dis} onClick={() => { if (confirm('重新拆解上传的 PPT？当前的 plan.md 先存进“历史版本”。')) call(() => api.workAnalyze(run.id)); }}>↻ 重新拆解</button>
        <button className="btn primary" disabled={dis} onClick={() => write({})}>✅ 确认计划，开始撰写</button>
      </>}
      {st === 'write' && <>
        <button className="btn" disabled={dis} onClick={redo}>↻ 全部重写</button>
        <button className="btn primary" disabled={dis} onClick={() => write({})}>▶ 继续撰写</button>
      </>}
      {(st === 'content' || st === 'done') && <>
        <button className="btn" disabled={dis} onClick={redo}>↻ 全部重写</button>
        <button className="btn primary" disabled={dis} onClick={build}>📊 {st === 'done' ? '再生成一版' : '生成 PPT'}</button>
      </>}
    </div>
  );
}

/** plan.md / content.md：编辑 / 预览，保存，历史版本，content 可单页重写 */
export function DocPanel({ run, kind, job, otherBusy, rev, drafts, setDraft }) {
  const app = useApp();
  const [doc, setDoc] = useState(null);
  const [err, setErr] = useState('');
  const [mode, setMode] = useState(() => (kind === 'plan' ? 'edit' : 'preview'));
  const [redoNo, setRedoNo] = useState('');
  const [extra, setExtra] = useState('');
  const draft = drafts[kind];
  const load = () => api.workDoc(run.id, kind).then((d) => { setDoc(d); setErr(''); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, [run.id, kind, rev]);
  const text = draft != null ? draft : doc ? doc.text : '';
  const save = async () => {
    try { const d = await api.workDocSave(run.id, kind, draft); setDraft(kind, null); setDoc(d); app.toast(`已保存 ${kind}.md`, 'info', { cat: 'LLMWiki 工作' }); } catch (e) { app.toast(e.message, 'error', { cat: 'LLMWiki 工作' }); }
  };
  const rewrite = async () => {
    const no = Number(redoNo);
    if (!no) return;
    try { if (draft != null) await save(); await api.workWrite(run.id, { pages: [no], extra }); setExtra(''); } catch (e) { app.toast(e.message, 'error', { cat: 'LLMWiki 工作' }); }
  };
  if (err) return <div className="wp-doc"><div className="danger small pad">{err}</div></div>;
  if (!doc) return <div className="wp-doc"><div className="muted small pad">正在读取…</div></div>;
  const locked = !!job;
  return (
    <div className="wp-doc">
      <div className="wp-doc-bar">
        <div className="seg">{[['edit', '✏ 编辑'], ['preview', '👁 预览']].map(([k, l]) => <button key={k} className={mode === k ? 'on' : ''} onClick={() => setMode(k)}>{l}</button>)}</div>
        <b className="wp-doc-name">{kind}.md</b>
        {draft != null && <span className="tag tiny warn">未保存</span>}
        <span className="muted small">{doc.pages.length} 页{doc.mtime ? ` · ${fmtTime(doc.mtime)}` : ''}</span>
        <div className="spacer" />
        {draft != null && <button className="btn small ghost" onClick={() => setDraft(kind, null)}>↺ 放弃修改</button>}
        <button className="btn small" disabled={draft == null || locked} onClick={save}>💾 保存</button>
        {doc.exists && <button className="btn small ghost" title="在资源管理器中显示" onClick={() => api.showItem(doc.path)}>📂</button>}
        {doc.exists && <button className="btn small ghost" onClick={() => api.openPath(doc.path)}>外部打开</button>}
        {doc.versions.length > 0 && (
          <select className="input small wp-ver" value="" onChange={(e) => { const v = doc.versions.find((x) => x.path === e.target.value); if (v) api.openPath(v.path); }}>
            <option value="">🕘 历史版本（{doc.versions.length}）</option>
            {doc.versions.map((v) => <option key={v.path} value={v.path}>{v.name}</option>)}
          </select>
        )}
      </div>
      {doc.warnings.length > 0 && <div className="wp-warn">{doc.warnings.slice(0, 6).map((w) => <div key={w}>⚠ {w}</div>)}</div>}
      {kind === 'content' && doc.pages.length > 0 && (
        <div className="wp-redo">
          <select className="input small" value={redoNo} onChange={(e) => setRedoNo(e.target.value)}>
            <option value="">重写某一页…</option>
            {doc.pages.map((p) => <option key={p.no} value={p.no}>第 {p.no} 页｜{p.title}</option>)}
          </select>
          <input className="input small" value={extra} placeholder="补充要求（可选）" onChange={(e) => setExtra(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && redoNo && !locked && !otherBusy) rewrite(); }} />
          <button className="btn small" disabled={!redoNo || locked || otherBusy} onClick={rewrite}>↻ 重写此页</button>
        </div>
      )}
      {!doc.exists && draft == null ? <div className="muted small pad">{kind === 'plan' ? '拆解完成后生成 plan.md' : '确认计划、开始撰写后生成 content.md'}</div>
        : mode === 'edit'
          ? <textarea className="input wp-editor" spellCheck={false} value={text} readOnly={locked} onChange={(e) => setDraft(kind, e.target.value === doc.text ? null : e.target.value)}
            onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); if (draft != null && !locked) save(); } }} />
          : <div className="wp-preview"><Md text={text} onLink={(s) => app.go({ type: 'llmwiki', slug: s })} /></div>}
    </div>
  );
}

export function useDrafts(runId) {
  const [, force] = useState(0);
  const get = (k) => DRAFTS.get(`${runId}:${k}`) ?? null;
  const drafts = { plan: get('plan'), content: get('content') };
  const setDraft = (k, v) => { if (v == null) DRAFTS.delete(`${runId}:${k}`); else DRAFTS.set(`${runId}:${k}`, v); force((x) => x + 1); };
  const saveDraft = async (k) => { const v = get(k); if (v == null) return; await api.workDocSave(runId, k, v); setDraft(k, null); };
  return { drafts, setDraft, saveDraft };
}

const LEVEL = { error: ['错误', 'danger'], warn: ['提醒', 'warn'], info: ['信息', ''] };
/** 生成检查：标题顺序 + 检查项（DSH office-pptx：Check and deliver） */
export function CheckPanel({ run }) {
  const c = run.checks;
  const last = (run.outputs || [])[run.outputs.length - 1];
  const cols = useMemo(() => [
    { key: 'level', label: '级别', className: 'nowrap', sort: (r) => ['error', 'warn', 'info'].indexOf(r.level), filterValue: (r) => LEVEL[r.level][0], render: (r) => <span className={`tag tiny ${LEVEL[r.level][1]}`}>{LEVEL[r.level][0]}</span> },
    { key: 'no', label: '页', type: 'number', className: 'nowrap', sort: (r) => r.no ?? 0, render: (r) => r.no ?? '—' },
    { key: 'text', label: '说明' },
  ], []);
  if (!c) return <div className="wp-doc"><div className="muted small pad">生成 PPT 后显示检查结果</div></div>;
  return (
    <div className="wp-check">
      <div className="wp-check-sum">
        <span className={`tag ${c.errors ? 'danger' : 'ok'}`}>{c.errors ? `错误 ${c.errors}` : '✔ 页数与标题一致'}</span>
        <span className={`tag ${c.warns ? 'warn' : ''}`}>提醒 {c.warns}</span>
        {last && <span className="muted small">{fileName(last.path)} · {last.slides} 页</span>}
        <div className="spacer" />
        {last && <><button className="btn small ghost" title="在资源管理器中显示" onClick={() => api.showItem(last.path)}>📂</button><button className="btn small" onClick={() => api.openPath(last.path)}>打开 PPT</button></>}
      </div>
      <div className="wp-check-body">
        <ol className="wp-titles">{c.titles.map((t, i) => <li key={i}>{t || <span className="muted">（无标题）</span>}</li>)}</ol>
        <div className="wp-check-list"><DataTable id="workChecks" columns={cols} rows={c.items} rowKey={(r, i) => i} empty="没有发现问题" /></div>
      </div>
    </div>
  );
}

/** 分步生成的页面进度（右侧）：每页最近一次撰写结果 */
export function PageProgress({ run, job }) {
  const pages = new Map();
  for (const it of run.feed || []) {
    if (it.type === 'page-start') pages.set(it.no, { no: it.no, title: it.title, state: 'run' });
    else if (it.type === 'page') pages.set(it.no, { no: it.no, title: it.title, state: it.ok ? 'ok' : 'bad', skills: it.skills, ms: it.ms, error: it.error });
  }
  const list = [...pages.values()].sort((a, b) => a.no - b.no);
  if (!list.length) return null;
  return (
    <div className="wk-card">
      <div className="wk-card-h">📑 逐页撰写 <span className="muted small">{list.filter((x) => x.state === 'ok').length}/{list.length}</span></div>
      {list.map((p) => (
        <div key={p.no} className={`wp-pg ${p.state}`} title={p.error || (p.skills && p.skills.length ? `技能：${p.skills.join('、')}` : '')}>
          <span>{p.state === 'ok' ? '✅' : p.state === 'bad' ? '⚠' : job ? '⏳' : '⏹'}</span><span className="wp-pg-no">{p.no}</span><span className="wp-pg-t">{p.title}</span>
        </div>
      ))}
    </div>
  );
}

let SKILLS_CACHE = null;
const loadSkills = () => (SKILLS_CACHE = SKILLS_CACHE || api.workSkills().catch(() => { SKILLS_CACHE = null; return { skills: [] }; }));

/** v3.26 整体方法选择：自动（PPT Master + 按主题选叙事方法）或指定一种方法 */
export function MethodPicker({ value, onChange }) {
  const [list, setList] = useState(null);
  useEffect(() => { loadSkills().then((r) => setList((r.skills || []).filter((s) => s.kind === 'method'))); }, []);
  const cur = (list || []).find((s) => s.name === value);
  return (
    <div className="wp-methods">
      <div className="wp-method-grid">
        <button className={`wp-method${!cur ? ' on' : ''}`} onClick={() => onChange('auto')} title="PPT Master 方法 + 按主题自动选择叙事方法">✨ 自动</button>
        {(list || []).map((s) => (
          <button key={s.name} className={`wp-method${value === s.name ? ' on' : ''}`} onClick={() => onChange(s.name)} title={s.description}>
            {s.title}{!s.builtin && <span className="tag tiny ok">自定义</span>}
          </button>
        ))}
      </div>
      <div className="muted small wp-method-desc">{cur ? <>{cur.description}{cur.source && <span className="wp-src">来源：{cur.source}{cur.license ? ` · ${cur.license}` : ''}</span>}</> : 'PPT Master 方法 + 按主题自动选择叙事方法'}</div>
    </div>
  );
}

export function SkillCard({ methods = [] }) {
  const [list, setList] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { if (open && !list) loadSkills().then(setList); }, [open]);
  const using = new Set(methods);
  const groups = list ? [['整体方法', list.skills.filter((s) => s.kind === 'method')], ['页面写作', list.skills.filter((s) => s.kind !== 'method')]] : [];
  return (
    <div className="wk-card">
      <div className="wk-card-h link" onClick={() => setOpen(!open)}>🧩 写作技能 <span className="muted small">{open ? '▾' : '▸'}</span><div className="spacer" /><button className="btn tiny ghost" title="技能文件夹" onClick={(e) => { e.stopPropagation(); api.workSkillsDir(); }}>📂</button></div>
      {methods.length > 0 && <div className="wp-using">{methods.map((n) => <span key={n} className="tag tiny on">{(list && (list.skills.find((s) => s.name === n) || {}).title) || n}</span>)}</div>}
      {open && groups.map(([g, arr]) => arr.length > 0 && (
        <div key={g} className="wp-skill-group">
          <div className="muted small wp-skill-gh">{g}</div>
          {arr.map((s) => <div key={s.name} className={`wp-skill${using.has(s.name) ? ' using' : ''}`} title={`${s.description}${s.source ? `\n来源：${s.source}${s.license ? `（${s.license}）` : ''}` : ''}`}><b>{s.title}</b> <code className="muted small">{s.name}</code>{using.has(s.name) && <span className="tag tiny on">使用中</span>}{s.kind !== 'method' && !s.modelInvocable && <span className="tag tiny">自动</span>}{!s.builtin && <span className="tag tiny ok">自定义</span>}</div>)}
        </div>
      ))}
    </div>
  );
}

/** 过程记录很长时只渲染最近的部分，向上可展开更早的 */
export function useFeedWindow(feed, step = 300) {
  const [show, setShow] = useState(step);
  const ref = useRef(feed.length);
  useEffect(() => { if (feed.length < ref.current) setShow(step); ref.current = feed.length; }, [feed.length]);
  const hidden = Math.max(0, feed.length - show);
  return { items: hidden ? feed.slice(hidden) : feed, hidden, more: () => setShow((s) => s + step), all: () => setShow(feed.length) };
}
