import React, { useEffect, useRef, useState } from 'react';
import { api, on, setBusyTab } from '../../lib/api';
import { fmtTime, fileName, dayLabel, fmtSecs } from '../../lib/format';
import { useApp } from '../../app/ctx';
import { AskPanel, Md, useSideFold, FoldedSide } from '../refine/LlmWikiView';
import { LibraryPicker } from '../../ui/pickers';
import { Stepper, PipeActions, DocPanel, CheckPanel, PageProgress, SkillCard, MethodPicker, OriginalPanel, UploadPagesDialog, useDrafts, useFeedWindow, workWait, STAGES } from './WorkPipeline';
import { WaitBtn, firstWait } from '../../ui/waits';
import { StylePicker, WorkSkillManager } from './WorkSkills';
import RefreshBar from '../../ui/RefreshBar';
import FileHistory from './FileHistory';
import { ToolButtons } from './ToolModules';
import GenerateView, { histState } from './GenerateView';
import MergeView from './MergeView';
import PageTabs from '../../ui/PageTabs';
import { usePageData } from '../../lib/usePageData';
import { confirmWeb } from './searchPresets';
import { LastBar, findLast } from '../../ui/lastrun';
import { CopyBtn, RunCtl, activeMs, selIn, toggleUnlessSelecting, useSelHold } from '../../ui/copy';
import { useJson } from '../../lib/store';

const NO_ROWS = [];

// 会话内记住模式、项目与选中的工作；项目栏折叠记在 localStorage
const MEMO = { projectId: 1, runId: null, file: '', prompt: '', refs: [], workMode: 'pipeline', method: 'auto', style: null, way: 'write', allProjects: false, tab: {} };
const STATUS = { running: ['运行中', 'run'], done: ['完成', 'ok'], review: ['待确认', 'wait'], stopped: ['已中止', 'warn'], failed: ['失败', 'danger'] };
const STAGE_NAME = Object.fromEntries(STAGES.concat([['build', '生成']]));

/**
 * LLMWiki 问答与工作（v3.22；一个菜单，页头页签切换）：左侧项目（默认 default）两边共用。mode = 'ask' | 'work'。
 * 工作的三种做法（v4.3）：撰写新内容、挑选现有页面（原智能生成，GenerateView）、合成文件（原智能合成，MergeView）；记录都在“工作记录”。
 * 问答 = 原 LLMWiki 问答（会话按项目归类）；工作 = DeepSeek Harness Agent 按上传的 PPT / 模板 + Wiki / 资料库（可选联网）生成新 PPT。
 */
export default function WikiChatView({ mode, gen, setGen }) {
  const app = useApp();
  setBusyTab(mode); // 加载提示只在这个模式显示
  const pj = usePageData('wiki.projects', () => api.wikiProjects(), { light: true });
  const projects = pj.data || NO_ROWS;
  const [pid, setPidS] = useState(MEMO.projectId);
  const setPid = (x) => { MEMO.projectId = x; setPidS(x); };
  const [collapsed, setCollapsed] = useJson('ppta.wc.projCollapsed', false);
  const loadProjects = () => pj.reload();
  useEffect(() => { if (pj.data && !pj.saved && !projects.some((p) => p.id === MEMO.projectId)) setPid(1); }, [pj.data, pj.saved]);
  // 从探索页“去问”跳转：view.ask；从通知跳到某次工作：view.runId
  const v = app.view && app.view.type === mode ? app.view : {};
  const [autoAsk, setAutoAsk] = useState(null);
  useEffect(() => { if (v.ask) setAutoAsk(v.ask); if (v.runId) MEMO.runId = v.runId; if (v.projectId) setPid(v.projectId); }, [v.askAt, v.runId, v.projectId, v.at]);
  const cur = projects.find((p) => p.id === pid) || { id: 1, name: 'default' };
  return (
    <div className="view">
      <div className="view-head">
        <PageTabs page={mode} />
        <span className="tag wc-cur" title="当前项目">🗂 {cur.name}</span>
        <ToolButtons mode={mode} open={v.mcp ? { what: 'mcp', at: v.at } : null} />
        <div className="spacer" />
        <button className="btn ghost" onClick={() => app.go({ type: 'llmwiki' })}>⚗ LLMWiki 炼丹</button>
        <RefreshBar />
      </div>
      <div className="tab-body pad flex-col wc-body">
        <div className={`wc ${collapsed ? 'wc-collapsed' : ''}`}>
          <ProjectRail projects={projects} pid={pid} setPid={setPid} reload={loadProjects} collapsed={collapsed} setCollapsed={setCollapsed} mode={mode} />
          <div className="wc-main">
            {mode === 'ask' && <AskPanel key="ask" projectId={pid} projects={projects} autoAsk={autoAsk} onChanged={loadProjects} onOpen={(slug) => app.go({ type: 'llmwiki', slug })} />}
            {mode === 'work' && <WorkPanel key="work" projectId={pid} projects={projects} onChanged={loadProjects} gen={gen} setGen={setGen} />}
          </div>
        </div>
      </div>
    </div>
  );
}

/** 项目栏：新建 / 改名 / 删除（default 不可删除，删除的项目内容移回 default），数字 = 问答会话 / 工作记录 */
function ProjectRail({ projects, pid, setPid, reload, collapsed, setCollapsed, mode }) {
  const app = useApp();
  const [edit, setEdit] = useState(null); // { id?, name }
  const save = async () => {
    try { const r = await api.wikiProjectSave({ id: edit.id, name: edit.name }); setEdit(null); await reload(); if (!edit.id) setPid(r.id); } catch (e) { app.toast(e.message, 'error', { cat: 'LLMWiki' }); }
  };
  const remove = async (p) => {
    if (!confirm(`删除项目“${p.name}”？其中的 ${p.threads} 个问答会话与 ${p.runs} 条工作记录会移到 default 项目；项目移到回收站，还原时一并移回。`)) return;
    try { await api.wikiProjectDelete(p.id); if (pid === p.id) setPid(1); reload(); app.toast(`已删除项目“${p.name}”`, 'info', { cat: 'LLMWiki' }); } catch (e) { app.toast(e.message, 'error'); }
  };
  if (collapsed) {
    return (
      <aside className="wc-proj wc-proj-mini">
        <button className="icon-btn" title="展开项目栏" onClick={() => setCollapsed(false)}>»</button>
        {projects.map((p) => <button key={p.id} className={`wc-proj-dot ${p.id === pid ? 'on' : ''}`} title={p.name} onClick={() => setPid(p.id)}>{p.name.slice(0, 1).toUpperCase()}</button>)}
      </aside>
    );
  }
  return (
    <aside className="wc-proj">
      <div className="wc-proj-head"><b>🗂 项目</b><div className="spacer" /><button className="icon-btn" title="新建项目" onClick={() => setEdit({ name: '' })}>＋</button><button className="icon-btn" title="收起项目栏" onClick={() => setCollapsed(true)}>«</button></div>
      {edit && !edit.id && <ProjectInput value={edit.name} onChange={(name) => setEdit({ ...edit, name })} onOk={save} onCancel={() => setEdit(null)} />}
      <div className="wc-proj-list">
        {projects.map((p) => edit && edit.id === p.id ? <ProjectInput key={p.id} value={edit.name} onChange={(name) => setEdit({ ...edit, name })} onOk={save} onCancel={() => setEdit(null)} /> : (
          <div key={p.id} className={`wc-proj-item ${p.id === pid ? 'on' : ''}`} onClick={() => setPid(p.id)} title={p.name}>
            <div className="wc-proj-name">{p.isDefault ? '📁' : '🗂'} {p.name}</div>
            <div className="wc-proj-cnt muted small"><span className={mode === 'ask' ? 'b' : ''}>💬 {p.threads}</span><span className={mode === 'work' ? 'b' : ''}>🛠 {p.runs}</span></div>
            {!p.isDefault && <div className="wc-proj-ops"><button className="icon-btn" title="改名" onClick={(e) => { e.stopPropagation(); setEdit({ id: p.id, name: p.name }); }}>✏</button><button className="icon-btn" title="删除项目" onClick={(e) => { e.stopPropagation(); remove(p); }}>🗑</button></div>}
          </div>
        ))}
      </div>
    </aside>
  );
}
function ProjectInput({ value, onChange, onOk, onCancel }) {
  return (
    <div className="wc-proj-edit">
      <input className="input" autoFocus value={value} placeholder="项目名称" maxLength={60} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) onOk(); if (e.key === 'Escape') onCancel(); }} />
      <button className="icon-btn" title="保存" disabled={!value.trim()} onClick={onOk}>✓</button><button className="icon-btn" title="取消" onClick={onCancel}>✕</button>
    </div>
  );
}

/** 工作模式：左侧工作记录，右侧新建表单 / 过程（Agent 交互记录 + 计划 + 生成结果）与追问 */
const WAYS = [['write', '✍ 撰写新内容'], ['pick', '🧩 挑选现有页面'], ['merge', '🧬 合成文件']];
/** 工作记录的一行：两种来源（工作 / 挑页生成）统一成 { key, at, title, tag, kind, ... } */
const rowOfRun = (r) => { const [l, k] = STATUS[r.running ? 'running' : r.status] || [r.status, '']; return { key: `r${r.id}`, id: r.id, at: r.updated, title: r.title, pid: r.project_id, tag: [l, k], stage: r.mode === 'pipeline' && r.stage ? STAGE_NAME[r.stage] || r.stage : '', outs: r.outputCount, running: r.running }; };
const rowOfGen = (g) => ({ key: `g${g.id}`, id: g.id, gen: true, at: Math.max(g.at || 0, g.made_at || 0), title: g.title || g.desc, pid: g.project_id, tag: g.out_path ? STATUS.done : ['待生成', 'wait'], stage: '🧩 挑页', outs: g.out_path ? 1 : 0 });

function WorkPanel({ projectId, projects, onChanged, gen, setGen }) {
  const app = useApp();
  const [kw, setKw] = useState('');
  const [fold, setFold] = useSideFold('work');
  const [runId, setRunIdS] = useState(MEMO.runId);
  const setRunId = (x) => { MEMO.runId = x; setRunIdS(x); };
  const [run, setRun] = useState(null);
  const [st, setSt] = useState(null);
  const [delta, setDelta] = useState('');
  const [moving, setMoving] = useState(null);
  const [allProj, setAllProjS] = useState(MEMO.allProjects);
  const setAllProj = (v) => { MEMO.allProjects = v; setAllProjS(v); };
  const [shown, setShown] = useState(200);
  const runRef = useRef(null); runRef.current = runId;
  const rn = usePageData(`work.runs.${allProj ? 'all' : projectId}.${kw}`, () => api.workRuns({ projectId: MEMO.allProjects ? null : projectId, q: kw }), { light: true, persist: !kw });
  const runs = rn.data || NO_ROWS;
  const loadRuns = () => rn.reload();
  // 挑选现有页面的记录（原“生成历史”）与工作记录一起列出
  const gh = usePageData('gen.history', () => api.genHistory(), { light: true });
  const words = kw.trim().toLowerCase();
  const gens = (gh.data || NO_ROWS).filter((g) => (allProj || (g.project_id || 1) === projectId) && (!words || `${g.title}\n${g.desc}`.toLowerCase().includes(words)));
  const [way, setWayS] = useState(MEMO.way);
  const setWay = (x) => { MEMO.way = x; setWayS(x); };
  const newGen = () => setGen((s) => ({ mode: s.mode, threshold: s.threshold, theme: s.theme, bySection: s.bySection, n: (s.n || 0) + 1 }));
  const newWork = () => { setRunId(null); newGen(); };
  const openGen = async (id) => { try { const h = await api.genHistoryGet(id); if (!h) { gh.reload(); return; } setGen((s) => ({ ...s, ...histState(h, s), n: (s.n || 0) + 1 })); setWay('pick'); setRunId(null); } catch (e) { app.toast(e.message, 'error', { cat: 'LLMWiki 工作' }); } };
  const genId = !runId && way === 'pick' && gen.data ? gen.histId : null;
  const loadRun = (id) => (id ? api.workRun(id).then((r) => { setRun(r); if (!r) setRunId(null); }) : Promise.resolve(setRun(null)));
  useEffect(() => { setShown(200); }, [projectId, kw, allProj]);
  useEffect(() => { setDelta(''); loadRun(runId); }, [runId]);
  // 全局搜索 / 通知定位到某次工作：已经在工作模式时也要切换过去
  const sentRun = app.view && app.view.type === 'work' ? app.view : {};
  useEffect(() => { if (sentRun.runId) setRunId(sentRun.runId); }, [sentRun.runId, sentRun.at]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (MEMO.sent === app.view) return; MEMO.sent = app.view; if (sentRun.genId) openGen(sentRun.genId); else if (sentRun.way) { setRunId(null); setWay(sentRun.way); } }, [app.view]); // eslint-disable-line react-hooks/exhaustive-deps
  const pidWas = useRef(projectId);
  useEffect(() => { if (pidWas.current === projectId) return; pidWas.current = projectId; const g = gen.histId && (gh.data || NO_ROWS).find((x) => x.id === gen.histId); if (g && !MEMO.allProjects && (g.project_id || 1) !== projectId) newGen(); }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (run && !MEMO.allProjects && (run.project_id || 1) !== projectId) setRunId(null); }, [projectId]);
  useEffect(() => {
    api.workState().then(setSt).catch(() => {});
    return on('work', (e) => {
      setSt(e.state);
      const ev = e.ev || {};
      if (ev.type === 'start') { loadRuns(); onChanged(); }
      if (e.runId !== runRef.current) { if (ev.type === 'finish') loadRuns(); return; }
      if (ev.type === 'delta') setDelta((d) => d + ev.text);
      else if (ev.type === 'delta-reset') setDelta(''); // 继续后重新发出请求
      else if (ev.type === 'feed') { if (ev.item.type === 'assistant') setDelta(''); setRun((r) => (r ? { ...r, feed: [...(r.feed || []), ev.item] } : r)); }
      else if (ev.type === 'tool-end') setRun((r) => (r ? { ...r, feed: (r.feed || []).map((x) => (x.type === 'tool' && x.id === ev.id ? { ...x, ...ev.item } : x)) } : r));
      else if (ev.type === 'todos') setRun((r) => (r ? { ...r, todos: ev.todos } : r));
      else if (ev.type === 'output') setRun((r) => (r ? { ...r, outputs: [...(r.outputs || []), ev.output] } : r));
      else if (ev.type === 'finish') {
        setDelta('');
        if (e.run) setRun(e.run); else loadRun(e.runId);
        loadRuns(); onChanged();
        const ok = ev.status === 'done';
        if (ev.status === 'review') { app.toast(ev.did === 'research' ? '资料已更新' : ev.stage === 'plan' ? '已生成 plan.md，请检查后确认' : '已生成 content.md，请检查后生成 PPT', 'info', { cat: 'LLMWiki 工作', label: '查看', link: { type: 'view', view: { type: 'work', runId: e.runId } } }); return; }
        app.toast(ok ? `工作完成${e.run && e.run.outputs.length ? `：${fileName(e.run.outputs[e.run.outputs.length - 1].path)}` : ''}` : ev.reason === 'cancelled' ? '工作已中止' : `工作失败：${ev.error || ev.reason}`, ok ? 'info' : ev.reason === 'cancelled' ? 'warn' : 'error', { cat: 'LLMWiki 工作', label: '查看', link: { type: 'view', view: { type: 'work', runId: e.runId } } });
      }
    });
  }, []);
  const job = st && st.job;
  const remove = async (id) => { if (!confirm('把这条工作记录移到回收站？工作文件夹（上传的文件、生成的 PPT）一并移入，可在回收站还原。')) return; try { await api.workDeleteRuns([id]); if (runId === id) setRunId(null); loadRuns(); onChanged(); } catch (e) { app.toast(e.message, 'error'); } };
  const removeGen = async (id) => { if (!confirm('把这条记录移到回收站？生成的 PPT 文件不受影响。')) return; try { await api.genHistoryDelete([id]); if (gen.histId === id) newGen(); gh.reload(); onChanged(); } catch (e) { app.toast(e.message, 'error'); } };
  const moveGen = async (id, p) => { setMoving(null); try { await api.wikiMoveToProject({ gens: [id], projectId: p }); if (gen.histId === id) newGen(); gh.reload(); onChanged(); } catch (e) { app.toast(e.message, 'error'); } };
  const move = async (id, p) => { setMoving(null); try { await api.wikiMoveToProject({ runs: [id], projectId: p }); if (runId === id) setRunId(null); loadRuns(); onChanged(); } catch (e) { app.toast(e.message, 'error'); } };
  const [last, setLastS] = useState(MEMO.last || null); // 相同内容显示的上次工作：{ runId, o, at, changed }
  const setLast = (x) => { MEMO.last = x; setLastS(x); };
  const start = async (o, force = false) => {
    if (!force) {
      const l = await findLast('work', { ...o, projectId });
      if (l) { setLast({ runId: l.data.runId, o, at: l.at, changed: l.changed }); setRunId(l.data.runId); return true; }
    }
    try { const r = await api.workStart({ ...o, projectId }); setRunId(r.runId); MEMO.prompt = ''; MEMO.refs = []; await loadRun(r.runId); loadRuns(); return true; } catch (e) { app.toast(e.message, 'error', { cat: 'LLMWiki 工作' }); return false; }
  };
  const groups = [];
  const projName = (id) => (projects.find((p) => p.id === (id || 1)) || { name: 'default' }).name;
  const all = [...runs.map(rowOfRun), ...gens.map(rowOfGen)].sort((a, b) => b.at - a.at);
  for (const r of all.slice(0, shown)) { const g = dayLabel(r.at); if (!groups.length || groups[groups.length - 1][0] !== g) groups.push([g, []]); groups[groups.length - 1][1].push(r); }
  return (
    <div className={`qa wk${fold ? ' side-off' : ''}`}>
      {fold ? <FoldedSide newLabel="新的工作" onExpand={() => setFold(false)} onNew={newWork} items={[['🕘', '工作记录', () => {}]]} /> : (
      <aside className="qa-side">
        <div className="qa-new-row"><button className="btn primary qa-new" onClick={newWork}>＋ 新的工作</button><button className="icon-btn" title="收起" onClick={() => setFold(true)}>«</button></div>
        <input className="input" placeholder="🔎 搜索工作记录" value={kw} onChange={(e) => setKw(e.target.value)} />
        <div className="wk-hist-bar muted small"><label className="chk"><input type="checkbox" checked={allProj} onChange={(e) => setAllProj(e.target.checked)} /> 全部项目</label><div className="spacer" /><span>共 {all.length} 条</span></div>
        <div className="qa-list">
          {!all.length && <div className="muted small qa-empty">还没有工作记录</div>}
          {groups.map(([g, list]) => (
            <div key={g}>
              <div className="qa-group">{g}</div>
              {list.map((r) => {
                const [sl, sk] = r.tag;
                return (
                  <div key={r.key} data-row={r.key} className={`qa-item ${r.id === (r.gen ? genId : runId) ? 'on' : ''}`} onClick={() => (r.gen ? openGen(r.id) : setRunId(r.id))}>
                    <div className="qa-item-t">{r.title}</div>
                    <div className="qa-item-m muted small"><span className={`tag tiny ${sk}`}>{sl}</span>{r.stage ? <span className="tag tiny">{r.stage}</span> : null}{r.outs ? ` 📄 ${r.outs}` : ''} · {fmtTime(r.at)}{allProj ? ` · 🗂 ${projName(r.pid)}` : ''}</div>
                    <div className="qa-item-ops">
                      {projects.length > 1 && <button className="icon-btn" title="移到其他项目" onClick={(e) => { e.stopPropagation(); setMoving(moving === r.key ? null : r.key); }}>🗂</button>}
                      <button className="icon-btn" title="删除" disabled={r.running} onClick={(e) => { e.stopPropagation(); (r.gen ? removeGen : remove)(r.id); }}>🗑</button>
                    </div>
                    {moving === r.key && <div className="qa-move" onClick={(e) => e.stopPropagation()}>{projects.filter((p) => p.id !== projectId).map((p) => <button key={p.id} className="btn tiny" onClick={() => (r.gen ? moveGen : move)(r.id, p.id)}>🗂 {p.name}</button>)}</div>}
                  </div>
                );
              })}
            </div>
          ))}
          {all.length > shown && <button className="btn small ghost wk-hist-more" onClick={() => setShown(shown + 200)}>显示更早的记录（还有 {all.length - shown} 条）</button>}
        </div>
      </aside>)}
      <section className="qa-main">
        {!run && !runId && <div className="wk-ways"><div className="seg">{WAYS.map(([k, l]) => <button key={k} data-way={k} className={way === k ? 'on' : ''} onClick={() => setWay(k)}>{l}{k === 'merge' && <span className="wip">建设中</span>}</button>)}</div></div>}
        {!run && !runId && way === 'pick' ? <GenerateView key={gen.n || 0} state={gen} setState={setGen} projectId={projectId} hist={gh} onChanged={onChanged} prompt={MEMO.prompt} onPrompt={(t) => { MEMO.prompt = t; }} />
          : !run && !runId && way === 'merge' ? <MergeView />
          : !run ? <NewWork st={st} job={job} onStart={start} /> : <RunView last={last && last.runId === run.id && !(job && job.runId === run.id) ? last : null} onRerun={() => start(last.o, true)} run={run} job={job && job.runId === run.id ? job : null} other={job && job.runId !== run.id ? job : null} prep={((st && st.prep) || []).map((p) => ({ ...p, prep: true })).find((p) => p.runId === run.id || !p.runId) || null} delta={delta} onFollow={(prompt) => start({ runId: run.id, prompt })} onRun={(r) => r && setRun((x) => (x && x.id === r.id ? { ...x, style: r.style } : x))} />}
      </section>
    </div>
  );
}

function EngineTags({ st }) {
  const app = useApp();
  if (!st) return null;
  const e = st.engine || {};
  const c = st.config || {};
  return (
    <div className="wk-tags">
      <span className={`tag ${e.ok ? 'ok' : 'warn'} link`} title={e.ok ? '' : e.reason} onClick={() => app.go({ type: 'settings', focus: 'agent' })}>🤖 {e.ok ? e.model : '未配置大模型'}</span>
      <span className={`tag ${c.allowWeb ? 'ok' : ''} link`} onClick={() => app.go({ type: 'settings', focus: 'wikiwork' })}>🌐 联网搜集：{c.allowWeb ? (c.searchUrl ? '开' : '开（无搜索地址）') : '关'}</span>
      <span className="tag link" onClick={() => app.go({ type: 'settings', focus: 'wikiwork' })}>🔁 最多 {c.maxSteps || 24} 步</span>
    </div>
  );
}

/** v3.36 参考附件：除模板外再给几份文件——案例（只学写法）/ 资料（参加检索）。value = [{ path, name, use, unit, n, error }] */
const REF_USE = [['data', '资料'], ['case', '案例']];
export function RefFiles({ value, onAdd, onUse, onRemove, busy, disabled }) {
  const [pick, setPick] = useState(false);
  const [hist, setHist] = useState(false);
  const choose = async () => { const ps = await api.selectFiles('选择参考附件', 'refs'); if (ps && ps.length) onAdd(ps); };
  return (
    <div className="wk-refs">
      {value.map((f) => (
        <div key={f.path} className={`wk-ref ${f.error ? 'bad' : ''}`}>
          <span className="wk-ref-n" title={f.path}>{KIND_IC(f.name)} {f.name}</span>
          {f.error ? <span className="danger small">{f.error}</span> : f.n ? <span className="muted small">{f.n} {f.unit || '页'}</span> : <span className="muted small">读取中…</span>}
          {!f.error && f.use && <span className="seg tiny">{REF_USE.map(([k, l]) => <button key={k} disabled={disabled} className={f.use === k ? 'on' : ''} onClick={() => f.use !== k && onUse(f, k)}>{l}</button>)}</span>}
          <button className="btn tiny ghost" title="在资源管理器中显示" onClick={() => api.showItem(f.path)}>📂</button>
          <button className="icon-btn" title="移除" disabled={disabled} onClick={() => onRemove(f)}>✕</button>
        </div>
      ))}
      <div className="wk-ref-ops">
        <button className="btn tiny" disabled={disabled || busy} onClick={choose}>📁 添加文件…</button>
        <button className="btn tiny ghost" disabled={disabled || busy} onClick={() => setPick(true)}>🗂 从资料库选择</button>
        <button className="btn tiny ghost" disabled={disabled || busy} onClick={() => setHist(true)}>🕘 历史记录</button>
        {busy && <span className="muted small">正在读取…</span>}
      </div>
      {hist && <FileHistory id="workRefHistory" title="🕘 从历史记录选择参考附件" okLabel="加入所选" exclude={new Set(value.map((f) => f.path))} onClose={() => setHist(false)} onPick={(fs) => { setHist(false); onAdd(fs.map((f) => f.path)); }} />}
      {pick && <LibraryPicker id="workRefPicker" title="🗂 从资料库选择参考附件" exclude={new Set(value.map((f) => f.path))} filter={(f) => /\.(pptx|potx|pptm|docx|pdf)$/i.test(f.path)} onClose={() => setPick(false)} onPick={(fs) => { setPick(false); onAdd((fs || []).map((f) => f.path || f)); }} />}
    </div>
  );
}
const KIND_IC = (n) => (/\.docx$/i.test(n) ? '📝' : /\.pdf$/i.test(n) ? '📕' : /\.(md|markdown|txt)$/i.test(n) ? '📄' : '📊');

/** 新的工作：上传 PPT 文档 / 模板（本机文件或资料库）+ 要求 */
function NewWork({ st, job, onStart }) {
  const app = useApp();
  const [file, setFileS] = useState(MEMO.file);
  const setFile = (f) => { MEMO.file = f; setFileS(f); };
  const [info, setInfo] = useState(null);
  const [err, setErr] = useState('');
  const [prompt, setPromptS] = useState(MEMO.prompt);
  const setPrompt = (t) => { MEMO.prompt = t; setPromptS(t); };
  const [pick, setPick] = useState(false);
  const [hist, setHist] = useState(false);
  const [pages, setPagesS] = useState(() => (MEMO.pagesFor === MEMO.file ? MEMO.pages : null));
  const setPages = (v) => { MEMO.pages = v; MEMO.pagesFor = MEMO.file; setPagesS(v); };
  const [pagePick, setPagePick] = useState(false);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    setInfo(null); setErr('');
    if (MEMO.pagesFor !== file) setPages(null);
    if (!file) return;
    if (!/\.(pptx|potx|pptm)$/i.test(file)) { setErr('只支持 .pptx / .potx / .pptm'); return; }
    api.workTemplateInfo(file).then(setInfo).catch((e) => setErr(e.message));
  }, [file]);
  const choose = async () => { const ps = await api.selectFiles('选择 PPT 文档或模板'); if (ps && ps[0]) setFile(ps[0]); };
  // v3.36 参考附件
  const [refs, setRefsS] = useState(MEMO.refs || []);
  const setRefs = (fn) => setRefsS(() => { MEMO.refs = fn(MEMO.refs || []); return MEMO.refs; });
  const [refN, setRefN] = useState(0); // 正在读取的批次
  const refBusy = refN > 0;
  const addRefs = async (ps) => {
    const add = ps.filter((p) => !(MEMO.refs || []).some((x) => x.path === p) && p !== file);
    if (!add.length) return;
    setRefs((l) => [...l, ...add.map((p) => ({ path: p, name: fileName(p) }))]);
    await probe(add);
  };
  const probe = async (add) => {
    setRefN((n) => n + 1);
    try { const got = await api.workRefProbe({ files: add, template: file || '' }); setRefs((l) => l.map((x) => got.find((g) => g.path === x.path) || x)); } catch (e) { setRefs((l) => l.map((x) => (add.includes(x.path) && !x.n ? { ...x, error: e.message } : x))); }
    setRefN((n) => n - 1);
  };
  // 换模板后重新判断没有手工改过的附件是案例还是资料
  useEffect(() => { const auto = (MEMO.refs || []).filter((x) => !x.error && !x.set && x.n); if (!file || !info || !auto.length) return; setRefN((n) => n + 1); api.workRefProbe({ files: auto.map((x) => x.path), template: file }).then((got) => setRefs((l) => l.map((x) => (x.set ? x : got.find((g) => g.path === x.path) || x)))).catch(() => {}).finally(() => setRefN((n) => n - 1)); }, [file, info]);
  // 读取到一半时离开了页面：回来后重新读取
  useEffect(() => { const left = (MEMO.refs || []).filter((x) => !x.error && !x.n).map((x) => x.path); if (left.length) probe(left); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const goodRefs = refs.filter((x) => !x.error);
  const [wmode, setWmodeS] = useState(MEMO.workMode);
  const setWmode = (m) => { MEMO.workMode = m; setWmodeS(m); };
  const [method, setMethodS] = useState(MEMO.method);
  const setMethod = (m) => { MEMO.method = m; setMethodS(m); };
  const [style, setStyleS] = useState(MEMO.style); // null = 默认风格
  const setStyle = (s) => { MEMO.style = s; setStyleS(s); };
  const [skillMgr, setSkillMgr] = useState(null);
  // v3.35 模板里的蓝色提示词：预览；没有手工选风格时默认在模板原页上填充
  const [pr, setPr] = useState(null);
  const [prBusy, setPrBusy] = useState(false);
  const [prOpen, setPrOpen] = useState(false);
  useEffect(() => { let off = false; setPr(null); setPrBusy(!!(file && info)); if (file && info) api.workTemplatePrompts({ file }).then((x) => { if (!off) setPr(x); }).catch(() => {}).finally(() => { if (!off) setPrBusy(false); }); return () => { off = true; }; }, [file, info]);
  const prs = pr && pr.count ? pr.slides.filter((s) => s.prompts.length && (!pages || pages.includes(s.no))) : [];
  const [cfg, setCfg] = useState(null);
  const web = cfg || (st && st.config) || {};
  const toggleWeb = async (on) => { const p = on ? confirmWeb(web) : { allowWeb: false }; if (!p) return; try { setCfg(await api.workSetConfig(p)); } catch (e) { app.toast(e.message, 'error', { cat: 'LLMWiki 工作' }); } };
  const useStyle = style || (pr && pr.count ? 'template' : null);
  // 开始之前要等的（v3.39）：模板分析、提示词识别（决定默认风格）、附件读取、正在准备或进行的工作
  const waits = [file && !info && !err && { text: '正在分析 PPT' }, prBusy && { text: '正在识别模板中的提示词' }, refBusy && { text: '正在读取参考附件', done: refs.filter((x) => x.n || x.error).length, total: refs.some((x) => !x.n && !x.error) ? refs.length : 0 },
    (st && (st.prep || []).find((p) => !p.runId)) || (sending && { text: '正在准备' }), workWait(job, true)];
  const ok = !firstWait(waits) && (!file || info) && prompt.trim() && st && st.engine && st.engine.ok;
  const go = async () => { setSending(true); await onStart({ template: file || undefined, prompt, refs: goodRefs.length ? goodRefs.map((x) => ({ path: x.path, use: x.use })) : undefined, mode: wmode, method: wmode === 'pipeline' ? method : undefined, style: useStyle || undefined, pages: wmode === 'pipeline' && pages ? pages : undefined }); setSending(false); };
  return (
    <div className="wk-new">
      <div className="wk-new-card">
        <div className="wk-new-t">🛠 生成新 PPT / 洞察报告</div>
        <div className="wk-step"><span className="wk-no">1</span><b>PPT 文档或模板</b><span className="muted small">可选</span></div>
        {!file ? (
          <div className="wk-drop">
            <button className="btn" onClick={choose}>📁 选择文件…</button>
            <button className="btn ghost" onClick={() => setPick(true)}>🗂 从资料库选择</button>
            <button className="btn ghost" onClick={() => setHist(true)}>🕘 历史记录</button>
          </div>
        ) : (
          <div className="wk-file">
            <span className="wk-file-icon">📊</span>
            <div className="wk-file-main">
              <b title={file}>{fileName(file)}</b>
              <div className="muted small">{err ? <span className="danger">{err}</span> : info ? `${info.layouts.length} 个版式 · 原有 ${info.slideCount} 页 · ${(info.size.cx / 914400 * 2.54).toFixed(1)}×${(info.size.cy / 914400 * 2.54).toFixed(1)} cm` : '正在分析…'}</div>
              {info && <div className="wk-layouts">{info.layouts.slice(0, 14).map((l) => <span key={l.no} className="tag tiny" title={l.placeholders.map((p) => p.type).join('、')}>{l.no}. {l.name || l.type}</span>)}</div>}
              {info && info.slideCount > 0 && wmode === 'pipeline' && <div className="wk-pages"><span className="muted small">参考页面：</span><b className="small">{pages ? `${pages.length} / ${info.slideCount} 页（${pages.length > 12 ? `${pages.slice(0, 12).join('、')}…` : pages.join('、')}）` : `全部 ${info.slideCount} 页`}</b><button className="btn tiny" onClick={() => setPagePick(true)}>📑 选择页面…</button>{pages && <button className="btn tiny ghost" onClick={() => setPages(null)}>全部</button>}</div>}
              {prs.length > 0 && <div className="wk-pages wk-prompts"><button className="btn tiny" onClick={() => setPrOpen(!prOpen)}>🔵 识别到 {prs.reduce((n, s) => n + s.prompts.length, 0)} 条提示词 · {prs.length} 页 {prOpen ? '▾' : '▸'}</button></div>}
              {prOpen && prs.length > 0 && <div className="wk-prompt-list">{prs.map((s) => <div key={s.no}><b className="small">第 {s.no} 页｜{s.title}</b>{s.prompts.map((p, i) => <div key={i} className="small"><span className="wk-pdot" />{p.label ? <span className="muted">{p.label}：</span> : null}{p.text}</div>)}</div>)}</div>}
            </div>
            <button className="btn tiny ghost" title="在资源管理器中显示" onClick={() => api.showItem(file)}>📂</button>
            <button className="btn tiny" onClick={() => api.openPath(file)}>打开</button>
            <button className="icon-btn" title="移除" onClick={() => setFile('')}>✕</button>
          </div>
        )}
        <div className="wk-step"><span className="wk-no">2</span><b>参考附件</b><span className="muted small">可选</span></div>
        <RefFiles value={refs} busy={refBusy} onAdd={addRefs} onUse={(f, use) => setRefs((l) => l.map((x) => (x.path === f.path ? { ...x, use, set: true } : x)))} onRemove={(f) => setRefs((l) => l.filter((x) => x.path !== f.path))} />
        <div className="wk-step"><span className="wk-no">3</span><b>要求</b></div>
        <textarea className="input wk-prompt" rows={5} value={prompt} placeholder={pr && pr.count ? '例如：生成一份新加坡樟宜机场的数字化洞察报告，面向销售' : '例如：为某机场做一份 12 页左右的智慧机场建设方案汇报，重点讲 A-CDM 与行李系统'} onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && ok) go(); }} />
        <div className="wk-step"><span className="wk-no">4</span><b>方式</b></div>
        <div className="seg wk-wmode">{[['pipeline', '🧭 分步生成'], ['agent', '⚡ 一次生成']].map(([k, l]) => <button key={k} className={wmode === k ? 'on' : ''} onClick={() => setWmode(k)}>{l}</button>)}</div>
        {wmode === 'pipeline' && <><div className="wk-step"><span className="wk-no">5</span><b>方法</b></div><MethodPicker value={method} onChange={setMethod} /></>}
        <div className="wk-step"><span className="wk-no">{wmode === 'pipeline' ? 6 : 5}</span><b>视觉风格</b></div><StylePicker noFile={!file} value={useStyle} onChange={setStyle} onManage={(pick) => setSkillMgr({ pick })} />
        <div className="wk-step"><span className="wk-no">{wmode === 'pipeline' ? 7 : 6}</span><b>检索范围</b></div>
        <div className="wk-scope"><label className="chk"><input type="checkbox" checked readOnly disabled /> 🏠 内部：Wiki + 资料库</label><label className="chk"><input type="checkbox" checked={!!web.allowWeb} onChange={(e) => toggleWeb(e.target.checked)} /> 🌐 外部：联网搜索</label>{web.allowWeb && <button className="btn tiny ghost" onClick={() => app.go({ type: 'settings', focus: 'wikiwork' })}>{web.searchUrl ? (() => { try { return new URL(web.searchUrl.replace('{q}', 'x')).host; } catch { return '搜索地址'; } })() : '填写搜索地址'}</button>}</div>
        <EngineTags st={st && { ...st, config: web }} />
        <div className="wk-actions">
          <div className="spacer" />
          <WaitBtn before className="btn primary" waits={waits} disabled={!ok} onClick={go}>{wmode === 'pipeline' ? (file ? '▶ 拆解并生成计划' : '▶ 规划并生成计划') : '▶ 开始工作'}</WaitBtn>
        </div>
      </div>
      {skillMgr && <WorkSkillManager pick={skillMgr.pick} onClose={() => setSkillMgr(null)} />}
      {pagePick && <UploadPagesDialog file={file} value={pages} onClose={() => setPagePick(false)} onOk={(nos, total) => { setPagePick(false); setPages(total && nos.length === total ? null : nos); }} />}
      {hist && <FileHistory id="workTplHistory" single title="🕘 从历史记录选择 PPT 文档或模板" filter={(f) => /\.(pptx|potx|pptm)$/i.test(f.name)} onClose={() => setHist(false)} onPick={(fs) => { setHist(false); if (fs[0]) setFile(fs[0].path); }} />}
      {pick && <LibraryPicker id="workPicker" single title="🗂 从资料库选择 PPT 文档或模板" okLabel="使用这个文件" filter={(f) => /\.(pptx|potx|pptm)$/i.test(f.path)} onClose={() => setPick(false)} onPick={(fs) => { setPick(false); const f = fs && fs[0]; if (f) setFile(f.path || f); }} />}
    </div>
  );
}

/** 会话的参考附件：可随时增减、改用途，重新检索 / 撰写时生效 */
function RunRefs({ run, prep }) {
  const app = useApp();
  const [list, setList] = useState(run.refs || []);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setList(run.refs || []); }, [JSON.stringify(run.refs || [])]);
  const act = async (fn) => { setBusy(true); try { const x = await fn(); setList(x.refs); if (x.bad && x.bad.length) app.toast(`未加入：${x.bad.join('；')}`, 'warn', { cat: 'LLMWiki 工作' }); } catch (e) { app.toast(e.message, 'error', { cat: 'LLMWiki 工作' }); } setBusy(false); };
  return (
    <div className="wk-card">
      <div className="wk-card-h">📚 参考附件 {list.length ? <span className="muted small">{list.length} 份</span> : null}</div>
      <RefFiles value={list.map((x) => ({ ...x, path: x.src }))} busy={busy || !!prep} disabled={run.status === 'running'}
        onAdd={(ps) => act(() => api.workRefAdd(run.id, ps.map((p) => ({ path: p }))))}
        onUse={(f, use) => act(() => api.workRefSet(run.id, f.path, { use }))}
        onRemove={(f) => act(() => api.workRefSet(run.id, f.path, { remove: true }))} />
    </div>
  );
}

/** 一次工作：进度、交互记录（工具调用默认折叠）、计划、生成结果、追问；分步生成（v3.25）另有步骤条与 plan.md / content.md / 检查页签 */
function RunView({ last, onRerun, run, job, other, prep, delta, onFollow, onRun }) {
  const app = useApp();
  const wait = firstWait([workWait(job), prep, workWait(other, true)]); // 下一步要等的（v3.39）
  const pipe = run.mode === 'pipeline';
  const [input, setInput] = useState('');
  const [now, setNow] = useState(Date.now());
  const autoTab = (r) => (r.stage === 'plan' ? (r.lastDid === 'research' ? 'research' : 'plan') : r.stage === 'content' ? 'content' : r.stage === 'done' ? 'check' : 'feed');
  const [tab, setTabS] = useState(() => MEMO.tab[run.id] || (pipe ? autoTab(run) : 'feed'));
  const setTab = (t) => { MEMO.tab[run.id] = t; setTabS(t); };
  const { drafts, setDraft, saveDraft } = useDrafts(run.id);
  const bodyRef = useRef(null);
  const stick = useRef(true);
  const feed = run.feed || [];
  const win = useFeedWindow(feed);
  useEffect(() => { if (!job) return undefined; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [!!job]);
  const liveRef = useRef(null);
  const live = useSelHold(delta, liveRef, run.id); // 正在选这段文字时先不更新
  useEffect(() => { const b = bodyRef.current; if (b && stick.current && !selIn(b)) b.scrollTop = b.scrollHeight; }, [feed.length, delta, tab]);
  const act = (fn) => fn().catch((e) => app.toast(e.message, 'error', { cat: 'LLMWiki 工作' }));
  // 步骤变化（拆解完成 → 计划，撰写完成 → 内容，生成完成 → 检查）时切到对应页签；运行中看过程
  const stageKey = `${run.stage}|${run.status}|${job ? job.stage : ''}`;
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } if (!pipe) return; if (job) { if (!(job.stage === 'write' && tab === 'content')) setTab('feed'); } else setTab(autoTab(run)); }, [stageKey]);
  // 文档在撰写过程中逐页更新：按过程中的页 / 文档事件刷新
  const rev = feed.filter((x) => x.type === 'page' || x.type === 'research' || x.type === 'doc' || x.type === 'stage-end').length;
  const [sl, sk] = job && job.paused ? ['已暂停', 'warn'] : STATUS[job ? 'running' : run.status] || [run.status, ''];
  const send = async () => { const t = input.trim(); if (!t) return; setInput(''); stick.current = true; const ok = await onFollow(t); if (ok === false) setInput(t); };
  const pct = job ? (job.total ? (job.done / job.total) * 100 : (job.step / (job.maxSteps || 24)) * 100) : 0;
  return (
    <div className="wk-run">
      <div className="qa-head">
        <b className="qa-title" title={run.prompt}>{run.title}</b>
        <span className={`tag ${sk}`}>{sl}</span>
        {run.model && <span className="tag">{run.model}</span>}
        <span className="muted small">{run.steps} 步 · {fmtSecs(run.ms + (job ? activeMs(job, now) : 0))}{run.usage ? ` · ${Math.round((run.usage.inputTokens + run.usage.outputTokens) / 100) / 10}k tokens` : ''}</span>
        <div className="spacer" />
        {feed.length > 0 && <CopyBtn className="btn small ghost" label="复制过程" title="复制全部过程文字" cat="LLMWiki 工作" text={() => feed.map(feedText).filter(Boolean).join('\n\n')} />}
        {run.dir && <button className="btn small ghost" title="在资源管理器中显示工作文件夹" onClick={() => api.workOpenDir(run.id)}>📂 工作文件夹</button>}
      </div>
      {pipe && (
        <div className="wp-head">
          <Stepper run={run} job={job} onTab={setTab} />
          <div className="spacer" />
          <PipeActions run={run} job={job} wait={wait} drafts={drafts} saveDraft={saveDraft} />
        </div>
      )}
      <LastBar r={last} waits={wait} onRerun={onRerun} />
      {job && (
        <div className="wk-prog">
          <div className="wk-prog-bar"><i style={{ width: `${Math.min(100, pct)}%` }} /></div>
          <span className="wk-prog-l" title={job.label}>{job.paused ? (job.pausing ? '⏸ 正在暂停：' : '⏸ 已暂停：') : <span className="spin" />} {job.label}</span>
          <span className="muted small">{job.total ? `${job.done} / ${job.total}` : `第 ${job.step} / ${job.maxSteps} 步`} · {fmtSecs(activeMs(job, now))}{job.eta && job.eta.remainingMs ? ` · 剩余约 ${fmtSecs(Math.max(0, job.eta.remainingMs - (activeMs(job, now) - job.eta.at)))}` : ''}</span>
          <div className="spacer" />
          <RunCtl job={job} onPause={() => act(api.workPause)} onResume={() => act(api.workResume)} onStop={() => act(api.workCancel)} />
        </div>
      )}
      {pipe && (
        <div className="tabs wp-tabs">
          {[['feed', '🧾 过程'], ...(run.template ? [['original', '📑 original.md']] : []), ['plan', '📝 plan.md'], ...(run.insight ? [['research', '🔎 资料.md']] : []), ['content', '📄 content.md'], ['check', '🔍 检查']].map(([k, l]) => (
            <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}{(k === 'plan' || k === 'content' || k === 'original' || k === 'research') && drafts[k] != null ? ' •' : ''}{k === 'check' && run.checks ? <span className={`tag tiny ${run.checks.errors ? 'danger' : run.checks.warns ? 'warn' : 'ok'}`}>{run.checks.errors + run.checks.warns}</span> : null}</button>
          ))}
        </div>
      )}
      <div className="wk-grid">
        {(!pipe || tab === 'feed') && (
          <div className="wk-feed" ref={bodyRef} onScroll={(e) => { const b = e.currentTarget; stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 40; }}>
            {win.hidden > 0 && <div className="wk-feed-more"><button className="btn small ghost" onClick={() => { stick.current = false; win.more(); }}>↑ 显示更早的 {Math.min(300, win.hidden)} 条</button><button className="btn small ghost" onClick={() => { stick.current = false; win.all(); }}>全部显示（{feed.length}）</button></div>}
            {win.items.map((it) => <FeedItem key={it.seq} it={it} />)}
            {live && <div className="wk-say live" ref={liveRef}><span className="qa-avatar">🛠</span><div className="wk-say-body"><Md text={live} onLink={(s) => app.go({ type: 'llmwiki', slug: s })} /></div></div>}
            {job && (!delta || job.paused) && <div className="qa-thinking"><span className="qa-avatar">🛠</span> {job.paused ? `⏸ ${job.pausing ? '正在暂停' : '已暂停'}` : `${job.label}…`}</div>}
          </div>
        )}
        {pipe && (tab === 'plan' || tab === 'content' || tab === 'research') && <DocPanel key={tab} run={run} kind={tab} job={job} wait={wait} rev={rev} drafts={drafts} setDraft={setDraft} />}
        {pipe && tab === 'check' && <CheckPanel run={run} />}
        {pipe && tab === 'original' && <OriginalPanel run={run} job={job} wait={wait} rev={rev} drafts={drafts} setDraft={setDraft} />}
        <RunSide onRun={onRun} run={run} job={job} prep={prep} onTab={pipe ? setTab : null} />
      </div>
      <div className="qa-input">
        <textarea className="input" rows={2} value={input} placeholder={job ? '工作进行中，可先写好，完成后发送' : pipe ? '补充要求（Enter 发送，Shift + Enter 换行）' : '继续追问或修改（Enter 发送，Shift + Enter 换行）'} onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!wait) send(); } }} />
        <WaitBtn before className="btn primary" waits={wait} disabled={!input.trim()} onClick={send}>{pipe ? '补充' : '追问'}</WaitBtn>
      </div>
    </div>
  );
}

const TOOL_ICON = { skill: '🧩', write_page: '✍', todo_write: '📋', template_info: '📐', read_slides: '📖', wiki_search: '⚗', wiki_read: '📄', library_search: '🔎', web_search: '🌐', web_fetch: '🌐', create_deck: '📊', read_output: '🔍' };
function FeedItem({ it }) {
  const app = useApp();
  const [open, setOpen] = useState(false);
  if (it.type === 'user') return <div className="qa-q"><CopyBtn title="复制要求" cat="LLMWiki 工作" text={it.text} /><div className="qa-bubble">{it.text}</div></div>;
  if (it.type === 'assistant') {
    if (!it.text || !it.text.trim()) return null;
    return <div className="wk-say"><span className="qa-avatar">🛠</span><div className="wk-say-body"><Md text={it.text} onLink={(s) => app.go({ type: 'llmwiki', slug: s })} /><div className="muted small">{it.page ? `第 ${it.page} 页 · ` : ''}第 {it.step} 步{it.ms ? ` · ${fmtSecs(it.ms)}` : ''}</div></div><CopyBtn cat="LLMWiki 工作" text={it.text} /></div>;
  }
  if (it.type === 'tool') {
    const st = it.running ? '⏳' : it.ok ? '✅' : '⚠';
    let summary = '';
    try { const a = JSON.parse(it.args || '{}'); summary = a.query || a.slug || a.url || a.title || (a.todos ? `${a.todos.length} 项` : '') || ''; } catch { /* 参数被截断 */ }
    return (
      <div className={`wk-tool ${it.ok === false ? 'bad' : ''} ${open ? 'open' : ''}`}>
        <div className="wk-tool-h" onClick={toggleUnlessSelecting(() => setOpen(!open))}>
          <span>{st}</span><span>{TOOL_ICON[it.name] || (/^mcp__/.test(it.name) ? '🔌' : '🔧')}</span><b>{it.label}</b>{summary && <span className="wk-tool-s">{String(summary).slice(0, 80)}</span>}
          <div className="spacer" />{it.ms != null && !it.running && <span className="muted small">{fmtSecs(it.ms)}</span>}<span className="muted small">{open ? '▾' : '▸'}</span>
        </div>
        {open && (
          <div className="wk-tool-b">
            <div className="wk-tool-cap muted small">参数 <code>{it.name}</code><CopyBtn title="复制参数" cat="LLMWiki 工作" text={() => fmtArgs(it.args)} /></div><pre>{fmtArgs(it.args)}</pre>
            {!it.running && <><div className="wk-tool-cap muted small">结果<CopyBtn title="复制结果" cat="LLMWiki 工作" text={it.content} /></div><pre>{it.content}</pre></>}
          </div>
        )}
      </div>
    );
  }
  if (it.type === 'stage') return <div className={`wp-feed-stage ${it.level === 'warn' ? 'warn' : ''}`} onClick={toggleUnlessSelecting(() => it.detail && setOpen(!open))}><span>{it.level === 'warn' ? '⚠' : '▸'}</span><span>{it.text}</span>{it.ms ? <span className="muted small">{fmtSecs(it.ms)}</span> : null}{it.detail ? <span className="muted small">{open ? '▾' : '▸'}</span> : null}{open && it.detail && <pre onClick={(e) => e.stopPropagation()}>{it.detail}</pre>}</div>;
  if (it.type === 'stage-end') return <div className={`wk-finish ${it.status === 'failed' ? 'bad' : it.status === 'stopped' ? 'warn' : 'ok'}`}>{it.status === 'failed' ? '✖ 失败' : it.status === 'stopped' ? '⏹ 已中止' : '✔ 完成'}{it.text ? `：${it.text}` : ''}<span className="muted small"> · {fmtSecs(it.ms || 0)}</span></div>;
  if (it.type === 'research') return <div className={`wp-feed-stage ${it.ok ? '' : 'warn'}`} onClick={toggleUnlessSelecting(() => it.detail && setOpen(!open))}><span>🔎</span><span>第 {it.no} 页资料：内部 {it.internal} 条 · 外部 {it.external} 条{it.gaps && it.gaps.length ? ` · 仍缺 ${it.gaps.length} 项` : ''}{it.error ? ` · ${it.error}` : ''}</span><span className="muted small">{fmtSecs(it.ms || 0)}</span>{it.detail ? <span className="muted small">{open ? '▾' : '▸'}</span> : null}{open && it.detail && <pre onClick={(e) => e.stopPropagation()}>{it.detail}{it.gaps && it.gaps.length ? `\n\n仍缺：\n${it.gaps.map((g) => `- ${g}`).join('\n')}` : ''}</pre>}</div>;
  if (it.type === 'page-start') return <div className="wp-feed-page">✍ 第 {it.no} 页｜{it.title}</div>;
  if (it.type === 'page') return <div className={`wp-feed-pgend ${it.ok ? 'ok' : 'bad'}`}>{it.ok ? `✅ 第 ${it.no} 页写好：${it.title}` : `⚠ 第 ${it.no} 页失败：${it.error}`}<span className="muted small">{it.ok ? `${it.slots ? ` · 填写 ${it.slots} 处` : ` · 要点 ${it.bullets} 条`} · 依据 ${it.sources} 条${it.skills && it.skills.length ? ` · 技能 ${it.skills.join('、')}` : ''}${it.issues && it.issues.length ? ` · ⚠ 待检查 ${it.issues.length} 处` : ''}` : ''} · {fmtSecs(it.ms || 0)}</span></div>;
  if (it.type === 'doc') return <div className="wp-feed-doc">📝 {it.text}</div>;
  if (it.type === 'check') return <div className={`wp-feed-doc ${it.errors ? 'bad' : ''}`}>🔍 检查 {it.file}：{it.errors ? `错误 ${it.errors} 条、` : ''}提醒 {it.warns} 条</div>;
  if (it.type === 'finish') {
    const ok = it.reason === 'completed' || it.reason === 'stopped';
    return <div className={`wk-finish ${ok ? 'ok' : it.reason === 'cancelled' ? 'warn' : 'bad'}`}>{ok ? '✔ 完成' : it.reason === 'cancelled' ? '⏹ 已中止' : it.reason === 'max-steps' ? '⏱ 达到最多步数' : '✖ 失败'}{it.error ? `：${it.error}` : ''}<span className="muted small"> · {it.steps} 步 · {fmtSecs(it.ms)}</span></div>;
  }
  return null;
}
/** 一条过程的纯文字（“复制过程”用） */
function feedText(it) {
  if (it.type === 'user') return `【要求】${it.text}`;
  if (it.type === 'assistant') return it.text || '';
  if (it.type === 'tool') return `【${it.label || it.name}】${fmtArgs(it.args)}\n${it.content || ''}`;
  if (it.type === 'stage') return `▸ ${it.text}${it.detail ? `\n${it.detail}` : ''}`;
  if (it.type === 'stage-end' || it.type === 'finish') return `■ ${it.error ? `失败：${it.error}` : it.text || '完成'}`;
  if (it.type === 'research') return `🔎 第 ${it.no} 页资料：内部 ${it.internal} 条，外部 ${it.external} 条${it.detail ? `\n${it.detail}` : ''}${it.gaps && it.gaps.length ? `\n仍缺：${it.gaps.join('；')}` : ''}`;
  if (it.type === 'page-start') return `✍ 第 ${it.no} 页｜${it.title}`;
  if (it.type === 'page') return it.ok ? `✅ 第 ${it.no} 页写好：${it.title}` : `⚠ 第 ${it.no} 页失败：${it.error}`;
  if (it.type === 'doc') return `📝 ${it.text}`;
  if (it.type === 'check') return `🔍 检查 ${it.file}：错误 ${it.errors || 0} 条，提醒 ${it.warns || 0} 条`;
  return '';
}
const fmtArgs = (s) => { try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s; } };

function RunSide({ run, job, prep, onTab, onRun }) {
  const [outline, setOutline] = useState(null);
  const todos = run.todos || [];
  const outs = [...(run.outputs || [])].reverse();
  const done = todos.filter((t) => t.status === 'completed').length;
  return (
    <aside className="wk-side">
      {run.mode === 'pipeline' && <PageProgress run={run} job={job} />}
      <SkillCard methods={run.methods || []} run={run} locked={!!job} onRun={onRun} />
      {run.mode !== 'pipeline' && <div className="wk-card">
        <div className="wk-card-h">📋 计划 {todos.length ? <span className="muted small">{done}/{todos.length}</span> : null}</div>
        {!todos.length && <div className="muted small">—</div>}
        {todos.map((t) => <div key={t.content} className={`wk-todo ${t.status}`}><span>{t.status === 'completed' ? '☑' : t.status === 'in_progress' ? '▶' : '☐'}</span><span>{t.content}</span></div>)}
      </div>}
      <div className="wk-card">
        <div className="wk-card-h">📊 生成结果 {outs.length ? <span className="muted small">{outs.length} 版</span> : null}</div>
        {!outs.length && <div className="muted small">—</div>}
        {outs.map((o) => (
          <div key={o.path} className="wk-out">
            <div className="wk-out-t" title={o.path}><b>{fileName(o.path)}</b></div>
            <div className="muted small">第 {o.version} 版 · {o.slides} 页{o.style ? ` · ${o.style}` : ''} · {fmtTime(o.at)}{o.warnings && o.warnings.length ? ` · ⚠ ${o.warnings.length}` : ''}{o.check ? ` · 检查：${o.check.errors ? `错误 ${o.check.errors}、` : ''}提醒 ${o.check.warns}` : ''}</div>
            <div className="wk-out-ops">
              <button className="btn tiny ghost" title="在资源管理器中显示" onClick={() => api.showItem(o.path)}>📂</button>
              <button className="btn tiny" onClick={() => api.openPath(o.path)}>打开</button>
              <button className="btn tiny ghost" onClick={async () => { if (outline && outline.path === o.path) { setOutline(null); return; } try { setOutline({ path: o.path, rows: await api.workOutline(o.path) }); } catch (e) { setOutline({ path: o.path, rows: [], error: e.message }); } }}>{outline && outline.path === o.path ? '收起大纲' : '大纲'}</button>
            </div>
            {o.warnings && o.warnings.length > 0 && <details className="wk-warn"><summary className="muted small">提示 {o.warnings.length} 条</summary>{o.warnings.map((w) => <div key={w} className="small">{w}</div>)}</details>}
            {outline && outline.path === o.path && <ol className="wk-outline">{outline.error ? <li className="danger">{outline.error}</li> : outline.rows.map((s) => <li key={s.no} title={s.text}><b>{s.title || '（无标题）'}</b>{s.text ? <span className="muted small"> {s.text.split('\n').slice(0, 2).join(' / ')}</span> : null}</li>)}</ol>}
          </div>
        ))}
      </div>
      {run.template && <div className="wk-card">
        <div className="wk-card-h">📎 上传的文件</div>
        <div className="wk-out-t" title={run.upload ? `已存入会话：${run.upload}\n原文件：${run.template}` : run.template}>{run.template_name}{run.upload && <span className="tag tiny ok">已存入会话</span>}</div>
        <div className="wk-out-ops"><button className="btn tiny ghost" title="在资源管理器中显示" onClick={() => (run.upload ? api.workUploadSlides({ runId: run.id }).then((d) => api.showItem(d.path)) : api.showItem(run.template))}>📂</button><button className="btn tiny" onClick={() => (run.upload ? api.workUploadSlides({ runId: run.id }).then((d) => api.openPath(d.path)) : api.openPath(run.template))}>打开</button>{onTab && <button className="btn tiny ghost" onClick={() => onTab('original')}>📑 选页</button>}</div>
      </div>}
      <RunRefs run={run} prep={prep} />
    </aside>
  );
}
