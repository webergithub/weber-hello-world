import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { fmtTime, fileName } from '../../lib/format';
import { useApp } from '../../app/ctx';
import { Md } from '../refine/LlmWikiView';
import DataTable from '../../ui/DataTable';
import SlidePreview from '../viewer/SlidePreview';
import { useWorkSkills, StyleSelect, WorkSkillManager } from './WorkSkills';
import { CopyBtn } from '../../ui/copy';
import { WaitBtn, WaitTip } from '../../ui/waits';
import { useKeymap, comboOf, isTyping, keysLabel } from '../../lib/keymap';

// v3.25 工作模式分步生成：步骤条、plan.md / content.md 编辑（编辑 / 预览 / 保存 / 历史版本 / 单页重写）、生成检查
export const STAGES = [['analyze', '拆解'], ['plan', '计划'], ['write', '撰写'], ['content', '内容'], ['done', '生成']];
export const DOC_NAME = { original: 'original.md', plan: 'plan.md', research: '资料.md', content: 'content.md' };
const stageIdx = (s) => { if (s === 'research') s = 'write'; const i = STAGES.findIndex((x) => x[0] === (s === 'build' ? 'done' : s)); return i < 0 ? 0 : i; };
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
            <span className="wp-dot">{i < cur || (i === cur && run.stage === 'done' && !running) ? '✓' : i + 1}</span>{k === 'write' && run.insight ? '检索与撰写' : k === 'analyze' && !run.template ? '规划' : l}
          </button>
        </React.Fragment>
      ))}
    </div>
  );
}

/** 工作进行中的等待项：正在做的步骤与进度（v3.39） */
const DOING = { analyze: '正在拆解 PPT', research: '正在检索资料', write: '正在撰写', build: '正在生成 PPT' };
export const workWait = (job, other = false) => job && { text: `${other ? '另一项工作：' : ''}${job.cancelling ? '正在中止' : DOING[job.stage] || '工作进行中'}`, done: job.done, total: job.total, paused: job.paused && !job.pausing, view: other ? { type: 'wikichat', mode: 'work', runId: job.runId } : null };

/** 当前步骤的主操作；进行中时显示下一步的按钮（不能点），旁边提示正在等什么 */
export function PipeActions({ run, job, wait, drafts, saveDraft }) {
  const app = useApp();
  if (job) {
    const next = job.stage === 'analyze' || job.stage === 'research' ? (run.insight ? '✅ 确认计划，检索并撰写' : '✅ 确认计划，开始撰写') : '📊 生成 PPT';
    return <div className="wp-acts"><WaitTip w={wait} /><button className="btn primary" disabled>{next}</button></div>;
  }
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
  const dis = !!wait;
  return (
    <div className="wp-acts">
      <WaitTip w={wait} />
      {st === 'analyze' && <button className="btn primary" disabled={dis} onClick={() => call(() => api.workAnalyze(run.id))}>{run.template ? '↻ 重新拆解' : '↻ 重新规划'}</button>}
      {st === 'plan' && <>
        <button className="btn" disabled={dis} onClick={() => { if (confirm(`${run.template ? '重新拆解上传的 PPT' : '重新规划页面'}？当前的 plan.md 先存进“历史版本”。`)) call(() => api.workAnalyze(run.id)); }}>{run.template ? '↻ 重新拆解' : '↻ 重新规划'}</button>
        {run.insight && <button className="btn" disabled={dis} onClick={() => call(() => api.workResearch(run.id, { redo: true }), 'plan')}>🔎 只检索资料</button>}
        <button className="btn primary" disabled={dis} onClick={() => call(() => (drafts.research != null ? saveDraft('research') : null)).then(() => write({}))}>{run.insight ? '✅ 确认计划，检索并撰写' : '✅ 确认计划，开始撰写'}</button>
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
export function DocPanel({ run, kind, job, wait, rev, drafts, setDraft }) {
  const app = useApp();
  const [doc, setDoc] = useState(null);
  const [err, setErr] = useState('');
  const [mode, setMode] = useState(() => (kind === 'content' || kind === 'research' ? 'preview' : 'edit'));
  const [redoNo, setRedoNo] = useState('');
  const [extra, setExtra] = useState('');
  const draft = drafts[kind];
  const load = () => api.workDoc(run.id, kind).then((d) => { setDoc(d); setErr(''); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, [run.id, kind, rev]);
  const text = draft != null ? draft : doc ? doc.text : '';
  const save = async () => {
    try { const d = await api.workDocSave(run.id, kind, draft); setDraft(kind, null); setDoc(d); app.toast(`已保存 ${DOC_NAME[kind]}`, 'info', { cat: 'LLMWiki 工作' }); } catch (e) { app.toast(e.message, 'error', { cat: 'LLMWiki 工作' }); }
  };
  const rewrite = async () => {
    const no = Number(redoNo);
    if (!no) return;
    try { if (draft != null) await save(); if (kind === 'research') await api.workResearch(run.id, { pages: [no] }); else await api.workWrite(run.id, { pages: [no], extra }); setExtra(''); } catch (e) { app.toast(e.message, 'error', { cat: 'LLMWiki 工作' }); }
  };
  if (err) return <div className="wp-doc"><div className="danger small pad">{err}</div></div>;
  if (!doc) return <div className="wp-doc"><div className="muted small pad">正在读取…</div></div>;
  const locked = !!job || !!(wait && wait.prep);
  return (
    <div className="wp-doc">
      <div className="wp-doc-bar">
        <div className="seg">{[['edit', '✏ 编辑'], ['preview', '👁 预览']].map(([k, l]) => <button key={k} className={mode === k ? 'on' : ''} onClick={() => setMode(k)}>{l}</button>)}</div>
        <b className="wp-doc-name">{DOC_NAME[kind]}</b>
        {draft != null && <span className="tag tiny warn">未保存</span>}
        <span className="muted small">{doc.pages.length} 页{doc.mtime ? ` · ${fmtTime(doc.mtime)}` : ''}</span>
        <div className="spacer" />
        {draft != null && <button className="btn small ghost" onClick={() => setDraft(kind, null)}>↺ 放弃修改</button>}
        <button className="btn small" disabled={draft == null || locked} onClick={save}>💾 保存</button>
        {text && <CopyBtn className="btn small ghost" title={`复制 ${DOC_NAME[kind]} 全文`} cat="LLMWiki 工作" text={text} />}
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
      {(kind === 'content' || kind === 'research') && doc.pages.length > 0 && (
        <div className="wp-redo">
          <select className="input small" value={redoNo} onChange={(e) => setRedoNo(e.target.value)}>
            <option value="">{kind === 'research' ? '重新检索某一页…' : '重写某一页…'}</option>
            {doc.pages.map((p) => <option key={p.no} value={p.no}>第 {p.no} 页｜{p.title}{kind === 'research' ? `（${p.items || 0} 条${p.gaps ? `，缺 ${p.gaps} 项` : ''}）` : ''}</option>)}
          </select>
          {kind === 'content' && <input className="input small" value={extra} placeholder="补充要求（可选）" onChange={(e) => setExtra(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && redoNo && !wait) rewrite(); }} />}
          <WaitBtn className="btn small" waits={wait} disabled={!redoNo} onClick={rewrite}>{kind === 'research' ? '🔎 重新检索此页' : '↻ 重写此页'}</WaitBtn>
        </div>
      )}
      {!doc.exists && draft == null ? <div className="muted small pad">{kind === 'plan' ? `${run.template ? '拆解' : '规划'}完成后生成 plan.md` : kind === 'research' ? '检索完成后生成 资料.md' : kind === 'original' ? '在左侧选择页面后生成 original.md' : '确认计划、开始撰写后生成 content.md'}</div>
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
  const drafts = { original: get('original'), plan: get('plan'), research: get('research'), content: get('content') };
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
        <CopyBtn className="btn small ghost" title="复制检查结果" cat="LLMWiki 工作" text={() => [...c.titles.map((t, i) => `${i + 1}. ${t || '（无标题）'}`), '', ...c.items.map((x) => `[${LEVEL[x.level][0]}]${x.no != null ? ` 第 ${x.no} 页` : ''} ${x.text}`)].join('\n')} />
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
          <span>{p.state === 'ok' ? '✅' : p.state === 'bad' ? '⚠' : job ? (job.paused ? '⏸' : '⏳') : '⏹'}</span><span className="wp-pg-no">{p.no}</span><span className="wp-pg-t">{p.title}</span>
        </div>
      ))}
    </div>
  );
}

/** v3.26 整体方法选择：自动（PPT Master + 按主题选叙事方法）或指定一种方法 */
export function MethodPicker({ value, onChange }) {
  const st = useWorkSkills();
  const list = st && st.skills.filter((s) => s.kind === 'method' && s.used);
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

export function SkillCard({ methods = [], run, locked, onRun }) {
  const app = useApp();
  const list = useWorkSkills();
  const [open, setOpen] = useState(false);
  const [mgr, setMgr] = useState(null); // { pick }
  const setStyle = (v) => api.workSetStyle(run.id, v).then(onRun).catch((e) => app.toast(e.message, 'error', { cat: 'LLMWiki 工作' }));
  const using = new Set(methods);
  const groups = list ? [['整体方法', list.skills.filter((s) => s.kind === 'method' && s.used)], ['页面写作', list.skills.filter((s) => s.kind === 'page' && s.used)]] : [];
  return (
    <div className="wk-card">
      <div className="wk-card-h link" onClick={() => setOpen(!open)}>🧩 写作技能 <span className="muted small">{open ? '▾' : '▸'}</span><div className="spacer" /><button className="btn tiny ghost ws-edit" onClick={(e) => { e.stopPropagation(); setMgr({ pick: run.style !== 'template' ? run.style : null }); }}>✎ 编辑</button></div>
      <div className="row ws-style-row"><span className="muted small">🎨 视觉风格</span><StyleSelect noFile={!run.template} value={run.style} disabled={locked} onChange={setStyle} /></div>
      {methods.length > 0 && <div className="wp-using">{methods.map((n) => <span key={n} className="tag tiny on">{(list && (list.skills.find((s) => s.name === n) || {}).title) || n}</span>)}</div>}
      {open && groups.map(([g, arr]) => arr.length > 0 && (
        <div key={g} className="wp-skill-group">
          <div className="muted small wp-skill-gh">{g}</div>
          {arr.map((s) => <div key={s.name} onClick={() => setMgr({ pick: s.name })} className={`wp-skill pick${using.has(s.name) ? ' using' : ''}`} title={`${s.description}${s.source ? `\n来源：${s.source}${s.license ? `（${s.license}）` : ''}` : ''}`}><b>{s.title}</b> <code className="muted small">{s.name}</code>{using.has(s.name) && <span className="tag tiny on">使用中</span>}{s.kind !== 'method' && !s.modelInvocable && <span className="tag tiny">自动</span>}{!s.builtin && <span className="tag tiny ok">自定义</span>}{s.modified && <span className="tag tiny warn">已修改</span>}</div>)}
        </div>
      ))}
      {mgr && <WorkSkillManager pick={mgr.pick} onClose={() => setMgr(null)} />}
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

// ---------- v3.27 上传的 PPT：页面列表（查看、多选）→ original.md ----------
const flagsOf = (s) => [s.hidden ? '隐藏页' : '', s.theme === 'dark' ? '黑底' : '', s.notes ? '有讲解词' : '', !s.chars ? '无文字' : ''].filter(Boolean);
/** src = { runId } | { file }；value = Set(页码)；onInfo(列表数据) */
export function UploadPages({ src, value, onChange, onInfo, onFail = null, actions = null }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [viewNo, setViewNo] = useState(null);
  const key = src.runId ? `r${src.runId}` : `f${src.file}`;
  useEffect(() => {
    let off = false;
    setData(null); setErr('');
    api.workUploadSlides(src).then((d) => { if (off) return; setData(d); if (onInfo) onInfo(d); }).catch((e) => { if (off) return; setErr(e.message); if (onFail) onFail(); });
    return () => { off = true; };
  }, [key, src.rev]); // eslint-disable-line react-hooks/exhaustive-deps
  if (err) return <div className="danger small pad">{err}</div>;
  if (!data) return <div className="muted small pad">正在读取页面…</div>;
  const cols = [
    { key: 'no', label: '页', type: 'number', className: 'nowrap', render: (s) => `第 ${s.no} 页` },
    { key: 'title', label: '标题', render: (s) => s.title || <span className="muted">（无标题）</span> },
    { key: 'text', label: '文字', className: 'muted small', render: (s) => <span title={s.text}>{s.text}</span> },
    { key: 'chars', label: '字数', type: 'number', hidden: true },
    { key: 'flags', label: '标记', sort: (s) => flagsOf(s).join(), filterList: flagsOf, render: (s) => flagsOf(s).map((f) => <span key={f} className="tag tiny">{f}</span>) },
    { key: 'view', label: '', nosort: true, nofilter: true, className: 'nowrap', render: (s) => <button className="btn tiny ghost" title="查看" onClick={(e) => { e.stopPropagation(); setViewNo(s.no); }}>👁</button> },
  ];
  return (
    <>
      <DataTable id="wpUpload" sessionKey={`wpUpload-${key}`} columns={cols} rows={data.slides} rowKey={(s) => s.no} selectable selected={value} onSelect={(n) => onChange(new Set(n))}
        onRowClick={(s) => setViewNo(s.no)} rowClass={(s) => (s.no === viewNo ? 'row-cur' : '')} empty="没有页面" actions={actions} />
      {viewNo != null && <UploadSlideViewer src={src} no={viewNo} total={data.total} title={data.name} picked={value.has(viewNo)}
        onToggle={() => { const n = new Set(value); if (n.has(viewNo)) n.delete(viewNo); else n.add(viewNo); onChange(n); }}
        onNav={(no) => setViewNo(Math.min(data.total, Math.max(1, no)))} onClose={() => setViewNo(null)} />}
    </>
  );
}

/** 查看上传 PPT 的一页：左侧版面（内置渲染，含图片），右侧文字（Markdown）；翻页 / 选中 / 关闭用快捷键设置中的按键 */
export function UploadSlideViewer({ src, no, total, title, picked, onToggle, onNav, onClose }) {
  const keys = useKeymap();
  const [d, setD] = useState(null);
  useEffect(() => { let off = false; setD(null); api.workUploadSlide({ ...src, no }).then((x) => { if (!off) setD(x); }).catch((e) => { if (!off) setD({ error: e.message }); }); return () => { off = true; }; }, [no]); // eslint-disable-line react-hooks/exhaustive-deps
  const ref = useRef({});
  ref.current = { no, onNav, onToggle, onClose };
  useEffect(() => {
    const k = (e) => {
      if (isTyping(e.target)) return;
      const a = keys.lut.get(comboOf(e));
      const c = ref.current;
      if (a === 'next') c.onNav(c.no + 1); else if (a === 'prev') c.onNav(c.no - 1); else if (a === 'first') c.onNav(1); else if (a === 'last') c.onNav(total);
      else if (a === 'basket') c.onToggle(); else if (a === 'close') c.onClose(); else return;
      e.preventDefault(); e.stopPropagation();
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [keys, total]);
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal wp-viewer" data-noopen onClick={(e) => e.stopPropagation()}>
        <div className="detail-head">
          <div className="dh-title">第 {no} / {total} 页{d && d.title ? `：${d.title}` : ''}</div>
          <span className="muted small" title={title}>{title}</span>
          <div className="spacer" />
          <label className="chk" title={keysLabel(keys.map, 'basket')}><input type="checkbox" checked={picked} onChange={onToggle} /> 选中此页</label>
          <button className="btn small" disabled={no <= 1} title={keysLabel(keys.map, 'prev')} onClick={() => onNav(no - 1)}>‹ 上一页</button>
          <button className="btn small" disabled={no >= total} title={keysLabel(keys.map, 'next')} onClick={() => onNav(no + 1)}>下一页 ›</button>
          <button className="icon-btn" title={keysLabel(keys.map, 'close')} onClick={onClose}>✕</button>
        </div>
        <div className="wp-viewer-body">
          {!d ? <div className="muted small pad">正在读取…</div> : d.error ? <div className="danger small pad">{d.error}</div> : (
            <>
              <div className="wp-viewer-slide">{d.layout ? <SlidePreview full slide={{ id: `upload-${no}`, layout: d.layout, theme: d.theme, title: d.title }} /> : <div className="muted small pad">这一页无法显示版面</div>}</div>
              <div className="wp-viewer-md"><Md text={(d.md || '').split('\n').filter((l) => !/^\s*<sub>.*<\/sub>\s*$/.test(l)).join('\n')} /></div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** 原始内容页签：左侧上传 PPT 的页面（多选、查看）→ 生成 original.md；右侧编辑 original.md */
export function OriginalPanel({ run, job, wait, rev, drafts, setDraft }) {
  const app = useApp();
  const [sel, setSel] = useState(() => new Set());
  const [info, setInfo] = useState(null);
  const [myRev, setMyRev] = useState(0);
  const locked = !!wait;
  const make = async (all) => {
    const nos = all ? [] : [...sel].sort((a, b) => a - b);
    if (!all && !nos.length) return;
    if (drafts.original != null && !confirm('original.md 有未保存的修改，重新生成会放弃这些修改。继续？')) return;
    if (drafts.original == null && !confirm(`用${all ? '全部' : `所选 ${nos.length} 个`}页面重新生成 original.md？当前的 original.md 先存进“历史版本”。`)) return;
    try { await api.workOriginal(run.id, nos); setDraft('original', null); setMyRev((x) => x + 1); app.toast(`已生成 original.md（${all ? `全部 ${info ? info.total : ''} 页` : `${nos.length} 页`}）`, 'info', { cat: 'LLMWiki 工作' }); } catch (e) { app.toast(e.message, 'error', { cat: 'LLMWiki 工作' }); }
  };
  const reanalyze = async () => {
    if (!confirm('按 original.md 重新拆解？当前的 plan.md 先存进“历史版本”。')) return;
    try { if (drafts.original != null) { await api.workDocSave(run.id, 'original', drafts.original); setDraft('original', null); } await api.workAnalyze(run.id); } catch (e) { app.toast(e.message, 'error', { cat: 'LLMWiki 工作' }); }
  };
  return (
    <div className="wp-orig">
      <div className="wp-orig-pages">
        <div className="wp-orig-head">
          <b title={info ? info.path : ''}>📎 {info ? info.name : run.template_name}</b>
          {info && <span className="muted small">{info.total} 页{info.inSession ? ' · 已存入会话' : ''}</span>}
          <div className="spacer" />
          {info && <button className="btn tiny ghost" title="在资源管理器中显示" onClick={() => api.showItem(info.path)}>📂</button>}
          {info && <button className="btn tiny" onClick={() => api.openPath(info.path)}>打开</button>}
        </div>
        <UploadPages src={{ runId: run.id, rev: myRev }} value={sel} onChange={setSel} onInfo={(d) => { setInfo(d); setSel(new Set(d.picked || d.slides.map((x) => x.no))); }}
          actions={<>
            <button className="btn small primary" disabled={locked || !sel.size} onClick={() => make(false)}>📑 用所选 {sel.size} 页生成 original.md</button>
            <button className="btn small ghost" disabled={locked} onClick={() => make(true)}>全部页面</button>
          </>} />
        <div className="wp-orig-foot"><WaitTip w={wait} /><div className="spacer" /><button className="btn small" disabled={locked} onClick={reanalyze}>↻ 按 original.md 重新拆解</button></div>
      </div>
      <DocPanel key={`original-${myRev}`} run={run} kind="original" job={job} wait={wait} rev={rev + myRev} drafts={drafts} setDraft={setDraft} />
    </div>
  );
}

/** 新建工作时选择页面（对话框） */
export function UploadPagesDialog({ file, value, onClose, onOk }) {
  const [sel, setSel] = useState(() => new Set(value || []));
  const [info, setInfo] = useState(null);
  const [reading, setReading] = useState(true);
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal drill-modal" onClick={(e) => e.stopPropagation()}>
        <div className="detail-head"><div className="dh-title">📑 选择页面：{fileName(file)}</div>{info && <span className="muted small">共 {info.total} 页</span>}<div className="spacer" /><button className="icon-btn" onClick={onClose}>✕</button></div>
        <div className="drill-body"><UploadPages src={{ file }} value={sel} onChange={setSel} onFail={() => setReading(false)} onInfo={(d) => { setInfo(d); setReading(false); if (!value) setSel(new Set(d.slides.map((x) => x.no))); }} /></div>
        <div className="detail-head"><span className="muted small">已选 {sel.size}{info ? ` / ${info.total}` : ''} 页</span><div className="spacer" /><button className="btn" onClick={onClose}>取消</button><WaitBtn before className="btn primary" waits={reading && { text: '正在读取页面' }} disabled={!sel.size} onClick={() => onOk([...sel].sort((a, b) => a - b), info ? info.total : null)}>确定</WaitBtn></div>
      </div>
    </div>
  );
}
