import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { api, on, quietly } from '../../lib/api';
import { fmtSize, fmtTime, THEME_LABEL } from '../../lib/format';
import { useApp } from '../../app/ctx';
import { useIncremental } from '../../lib/useIncremental';
import { usePageData, usePageRefresh } from '../../lib/usePageData';
import DataTable from '../../ui/DataTable';
import PageTabs from '../../ui/PageTabs';
import RefreshBar from '../../ui/RefreshBar';
import FixView from './FixView';
import ProcResult, { Thumb, THUMBS } from './ProcResult';
import { RunCtl } from '../../ui/copy';
import { BasketPicker, LibraryPicker } from '../../ui/pickers';
import { UploadSlideViewer } from '../make/WorkPipeline';
import { RulesDialog, RulesSummary } from './ConvertRules';
import { WaitTip, firstWait, pending, usePending } from '../../ui/waits';
import { LastBar, findLast } from '../../ui/lastrun';
import { readJson, saveJson } from '../../lib/store';

export const canProcess = (f) => !!f && (f.kind || 'ppt') === 'ppt';

const ROLES = [['title', '标题'], ['sub', '小标题'], ['body', '内容'], ['diagram', '图示']];
const ROLE_LABEL = Object.fromEntries(ROLES);
const LANGS = [['en', '英文'], ['zh', '简体中文'], ['zh-Hant', '繁体中文'], ['ja', '日文'], ['ko', '韩文'], ['de', '德文'], ['fr', '法文'], ['es', '西班牙文'], ['pt', '葡萄牙文'], ['it', '意大利文'], ['ru', '俄文'], ['ar', '阿拉伯文'], ['th', '泰文'], ['vi', '越南文'], ['id', '印尼文']];
const langName = (t) => { const c = t.to === 'other' ? t.other.trim() : t.to; const l = LANGS.find(([k]) => k === c); return l ? l[1] : c; };
const OP_LABEL = { translate: '翻译', convert: '黑白底互转', font: '字体统一', fix: 'AI 校正字体和排版' };
const DIRS = [['auto', '黑白互换'], ['toLight', '统一白底'], ['toDark', '统一黑底']];
const LATIN = ['Arial', 'Calibri', 'Times New Roman', 'Segoe UI', 'Verdana', 'Tahoma', 'Georgia', 'Helvetica'];
const EA = ['微软雅黑', '黑体', '宋体', '等线', '仿宋', '楷体', '思源黑体', '华为黑体', '方正兰亭黑'];
const F = (latin, ea, size) => ({ latin, ea, size });
const PRESETS = [
  { key: 'yahei', label: '微软雅黑', title: F('Arial', '微软雅黑', 28), sub: F('Arial', '微软雅黑', 18), body: F('Arial', '微软雅黑', 14), diagram: F('Arial', '微软雅黑', '') },
  { key: 'hei', label: '黑体 + 宋体', title: F('Arial', '黑体', 28), sub: F('Arial', '黑体', 18), body: F('Times New Roman', '宋体', 14), diagram: F('Arial', '黑体', '') },
  { key: 'deng', label: '等线', title: F('Calibri', '等线', 28), sub: F('Calibri', '等线', 18), body: F('Calibri', '等线', 14), diagram: F('Calibri', '等线', '') },
];
const DEF = { ops: { translate: false, convert: true, font: false, fix: false }, fix: { font: true, layout: true, note: '', where: 'same', dir: '', lib: false }, direction: 'auto', tr: { to: 'en', other: '', notes: false, terms: '', reuse: true, fix: true }, font: { title: PRESETS[0].title, sub: PRESETS[0].sub, body: PRESETS[0].body, diagram: PRESETS[0].diagram, tables: true, masters: true }, out: { mode: 'each', keep: true, where: 'same', dir: '', lib: { each: false, merge: true } } };
const LS = 'ppta.pptproc';
const readSet = () => { const v = readJson(LS, {}); return { ...DEF, ...v, ops: { ...DEF.ops, ...v.ops }, tr: { ...DEF.tr, ...v.tr }, font: { ...DEF.font, ...v.font }, fix: { ...DEF.fix, ...v.fix }, out: { ...DEF.out, ...v.out, lib: { ...DEF.out.lib, ...((v.out || {}).lib || {}) } } }; };

// ---------- 会话内的状态（离开页面再回来保持；处理在后台继续） ----------
const S = { files: [], pick: {}, dirs: {}, roles: {}, seq: [], cur: null, view: 'work', hist: null, res: null, runs: [], fixRun: null, fixLast: null, state: {}, seen: null, set: null, v: 0 };
const subs = new Set();
const put = (p) => { Object.assign(S, p); S.v++; for (const f of subs) f(); };
const useS = () => { useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => S.v); if (!S.set) S.set = readSet(); return S; };
const setSet = (p) => { const n = { ...S.set, ...p }; saveJson(LS, n); put({ set: n }); };
const patchFile = (path, p) => put({ files: S.files.map((f) => (f.path === path ? { ...f, ...p } : f)) });

// 几个处理可以同时进行，各有各的进度（v4.4）
const patchRun = (rid, p) => put({ runs: S.runs.map((r) => (r.rid === rid ? { ...r, ...p } : r)) });
const setFix = (p) => setSet({ fix: { ...S.set.fix, ...p } });
/** AI 校验单独执行：选中时取消其他处理，选其他处理时取消它 */
const setOp = (k, on) => setSet({ ops: k === 'fix' ? (on ? { translate: false, convert: false, font: false, fix: true } : { ...S.set.ops, fix: false }) : { ...S.set.ops, [k]: on, ...(on ? { fix: false } : {}) } });

let chain = Promise.resolve();
/** 加入文件：list = [{ path, pages? }]；没给 pages = 全选；已在列表中的合并勾选 */
function addFiles(list) {
  const fresh = [];
  const files = [...S.files], want = { ...S.want };
  for (const x of list) {
    const has = files.find((f) => f.path === x.path);
    if (!has) { files.push({ path: x.path, name: x.path.split(/[\\/]/).pop(), loading: true }); fresh.push(x.path); want[x.path] = x.pages || null; } else if (x.pages) {
      if (has.loading) want[x.path] = [...(want[x.path] || []), ...x.pages]; else put({ pick: { ...S.pick, [x.path]: new Set([...(S.pick[x.path] || []), ...x.pages]) } });
    }
  }
  put({ files, want, cur: list[0] ? list[0].path : S.cur, view: 'work' });
  for (const p of fresh) chain = chain.then(() => loadFile(p));
  return chain;
}
async function loadFile(p, keep = false) {
  if (!S.files.some((f) => f.path === p)) return;
  try {
    const d = await quietly(() => api.procFile(p));
    const all = new Set(d.slides.map((s) => s.no));
    const w = keep ? [...(S.pick[p] || [])] : S.want && S.want[p];
    patchFile(p, { ...d, loading: false, error: null });
    put({ pick: { ...S.pick, [p]: w ? new Set(w.filter((n) => all.has(n))) : all } });
  } catch (e) { patchFile(p, { loading: false, error: e.message }); }
}
const removeFiles = (paths) => { const r = new Set(paths); const files = S.files.filter((f) => !r.has(f.path)); const drop = (m) => Object.fromEntries(Object.entries(m).filter(([k]) => !r.has(k))); put({ files, pick: drop(S.pick), dirs: drop(S.dirs), roles: drop(S.roles), state: drop(S.state), cur: r.has(S.cur) ? (files[0] ? files[0].path : null) : S.cur }); };

/** 一页会变成什么底色（与主进程规则一致）：null = 不变 */
const dirOf = (s, own, direction) => { if (own === 'keep') return null; const d = own || direction; if (d === 'toLight') return s.theme === 'dark' ? 'toLight' : null; if (d === 'toDark') return s.theme === 'dark' ? null : 'toDark'; return s.theme === 'dark' ? 'toLight' : 'toDark'; };

/** 一页中每段文字的归类：自动识别，可手工改 */
function TextRoles({ file, no, onClose }) {
  const s = useS();
  const over = (s.roles[file.path] || {})[no] || {};
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { setRows(null); api.procTexts(file.path, no, {}).then(setRows).catch((e) => setErr(e.message)); }, [file.path, no]);
  const setRole = (r, role) => { const cur = { ...over }; if (role === r.auto) delete cur[r.key]; else cur[r.key] = role; put({ roles: { ...S.roles, [file.path]: { ...(S.roles[file.path] || {}), [no]: cur } } }); };
  const roleOf = (r) => over[r.key] || r.auto;
  const cols = [
    { key: 'text', label: '文字', render: (r) => <span title={r.text}>{r.fixed && <span className="tag tiny">{r.key}</span>}{r.table && <span className="tag tiny">表格</span>}{r.text}</span> },
    { key: 'size', label: '字号', type: 'number', className: 'nowrap', render: (r) => (r.size ? `${r.size} 磅` : '') },
    { key: 'role', label: '归类', sort: (r) => ROLES.findIndex(([k]) => k === roleOf(r)), filterValue: (r) => ROLE_LABEL[roleOf(r)] || '页脚', className: 'nowrap', render: (r) => (r.fixed || !ROLE_LABEL[r.auto] ? (ROLE_LABEL[r.auto] || '页脚') : <select className={`input tiny ${over[r.key] ? 'changed' : ''}`} value={roleOf(r)} onChange={(e) => setRole(r, e.target.value)}>{ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>) },
  ];
  const n = file.slides.length;
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal drill-modal pp-roles" data-noopen onClick={(e) => e.stopPropagation()}>
        <div className="detail-head"><div className="dh-title">🔤 文字归类：第 {no} / {n} 页</div><span className="muted small" title={file.path}>{file.name}</span><div className="spacer" />
          <button className="btn small" disabled={!Object.keys(over).length} onClick={() => { const m = { ...(S.roles[file.path] || {}) }; delete m[no]; put({ roles: { ...S.roles, [file.path]: m } }); }}>↺ 恢复自动</button>
          <button className="btn small" disabled={no <= 1} onClick={() => put({ textNo: no - 1 })}>‹ 上一页</button><button className="btn small" disabled={no >= n} onClick={() => put({ textNo: no + 1 })}>下一页 ›</button>
          <button className="icon-btn" onClick={onClose}>✕</button></div>
        <div className="pp-roles-body">
          <div className="pp-roles-slide"><Thumb path={file.path} no={no} rev={file.mtime} /></div>
          <div className="pp-roles-list">{err ? <div className="danger small pad">{err}</div> : <DataTable id="procTexts" columns={cols} rows={rows || []} rowKey={(r) => r.key} empty={rows ? '这一页没有文字' : '正在读取…'} />}</div>
        </div>
      </div>
    </div>
  );
}

/** 当前文件（所选页面）里各类文字用了什么字体 */
function FontUsage({ file, pages, onFill }) {
  const [d, setD] = useState(null);
  const key = `${file.path}|${file.mtime}|${pages.join(',')}`;
  useEffect(() => { let off = false; setD(null); const t = setTimeout(() => { quietly(() => api.procFonts(file.path, { pages })).then((x) => { if (!off) setD(x); }).catch(() => { if (!off) setD({}); }); }, 250); return () => { off = true; clearTimeout(t); }; }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const top = (m) => Object.entries(m || {}).sort((a, b) => b[1] - a[1]);
  const rows = d ? ROLES.filter(([k]) => d[k] && d[k].runs).map(([k, label]) => ({ k, label, font: top(d[k].fonts), size: top(d[k].sizes), n: d[k].runs })) : [];
  const list = (l) => l.slice(0, 3).map(([v]) => v).join('、') + (l.length > 3 ? ` 等 ${l.length} 种` : '');
  const cols = [
    { key: 'label', label: '文字' },
    { key: 'font', label: '现有字体', sort: (r) => r.font.length, filterList: (r) => r.font.map(([v]) => v), render: (r) => <span title={r.font.map(([v, c]) => `${v}：${c} 字`).join('\n')}>{list(r.font)}</span> },
    { key: 'size', label: '现有字号', sort: (r) => r.size.length, filterList: (r) => r.size.map(([v]) => v), render: (r) => <span title={r.size.map(([v, c]) => `${v}：${c} 字`).join('\n')}>{list(r.size)}</span> },
  ];
  const fill = () => { const real = (l) => (l.map(([v]) => v).find((v) => !v.startsWith('（')) || ''); const o = {}; for (const r of rows) { const ea = real(r.font), sz = parseFloat(real(r.size)); o[r.k] = { ...(ea ? { ea } : {}), ...(sz ? { size: sz } : {}) }; } onFill(o); };
  return (
    <details className="pp-usage"><summary>当前文件的字体</summary>
      <DataTable id="procFonts" columns={cols} rows={rows} rowKey={(r) => r.k} empty={d ? '没有文字' : '分析中…'} />
      <button className="btn tiny" disabled={!rows.length} onClick={fill}>沿用最常用的字体与字号</button>
    </details>
  );
}

function History({ hist }) {
  const app = useApp();
  const [sel, setSel] = useState(() => new Set());
  const rows = hist.data || [];
  const opsOf = (h) => (h.ops || ['convert']).map((o) => (o === 'translate' && h.lang ? `翻译为${h.lang}` : OP_LABEL[o] || o));
  const cols = [
    { key: 'at', label: '时间', type: 'date', sort: (h) => h.at, filterValue: (h) => h.at, className: 'small nowrap', render: (h) => fmtTime(h.at) },
    { key: 'ops', label: '处理', sort: (h) => opsOf(h).join(), filterList: opsOf, render: (h) => opsOf(h).map((x) => <span key={x} className="tag">{x}</span>) },
    { key: 'out', label: '输出文件', sort: (h) => h.out_path, render: (h) => <span className={h.exists ? 'link' : 'muted'} title={h.out_path} onClick={() => h.exists && api.openPath(h.out_path)}>{h.out_path.split(/[\\/]/).pop()}{!h.exists && '（文件已不存在）'}</span> },
    { key: 'slides', label: '页数', type: 'number' },
    { key: 'processed', label: '处理页数', type: 'number', sort: (h) => h.processed || h.to_light + h.to_dark, render: (h) => h.processed || h.to_light + h.to_dark || '' },
    { key: 'to_light', label: '黑→白', type: 'number', render: (h) => h.to_light || '' },
    { key: 'to_dark', label: '白→黑', type: 'number', render: (h) => h.to_dark || '' },
    { key: 'runs', label: '字体修改', type: 'number', sort: (h) => h.runs || 0, render: (h) => h.runs || '' },
    { key: 'fixed', label: '排版修正', type: 'number', sort: (h) => h.fixed || 0, render: (h) => (h.fixed == null ? '' : <>{h.fixed}{h.overflow > 0 && <span className="tag tiny warn">放不下 {h.overflow}</span>}</>) },
    { key: 'verify', label: '底色校验', sort: (h) => (h.verify_total ? h.verify_ok / h.verify_total : 1), render: (h) => (h.verify_total ? <span className={`tag ${h.verify_ok === h.verify_total ? 'ok' : 'warn'}`}>{h.verify_ok}/{h.verify_total}</span> : '') },
    { key: 'src', label: '来源文件', sort: (h) => h.srcFiles.join('、'), filterList: (h) => h.srcFiles, className: 'small', render: (h) => <span title={h.srcFiles.join('\n')}>{h.srcFiles.slice(0, 2).join('、')}{h.srcFiles.length > 2 ? ` 等 ${h.srcFiles.length} 个` : ''}</span> },
    { key: 'size', label: '大小', type: 'number', sort: (h) => h.size || 0, className: 'nowrap', hidden: true, render: (h) => fmtSize(h.size) },
    { key: 'actions', label: '操作', nosort: true, nofilter: true, className: 'nowrap', render: (h) => <>
      <button className="btn tiny primary" onClick={() => put({ hist: h.id })}>查看</button>
      {h.inLibrary && <button className="btn tiny" onClick={() => app.openFile(h.file_id)}>⛶</button>}
      <button className="btn tiny ghost" title="在资源管理器中显示" onClick={() => api.showItem(h.out_path)}>📂</button><button className="btn tiny" disabled={!h.exists} onClick={() => api.openPath(h.out_path)}>打开</button></> },
  ];
  return (
    <div className="tab-body pad flex-col">
      <DataTable id="procHistory" columns={cols} rows={rows} rowKey={(h) => h.id} defaultSort={{ k: 'at', d: -1 }} empty="还没有处理记录" selectable selected={sel} onSelect={setSel}
        actions={<button className="btn small" disabled={!sel.size} onClick={async () => { if (!confirm(`删除 ${sel.size} 条处理记录？（移到回收站，可还原；生成的文件不受影响）`)) return; await api.convertHistoryDelete([...sel]); if (S.res && S.res.ids.some((x) => sel.has(x))) { const ids = S.res.ids.filter((x) => !sel.has(x)); put({ res: ids.length ? { ...S.res, ids, id: ids[0] } : null }); } setSel(new Set()); hist.reload(); }}>删除记录</button>} />
    </div>
  );
}

/**
 * PPT 处理（v3.35）：翻译 + 黑白底互转 + 字体统一；处理后在“新结果”中看新页面（ProcResult）。左：文件（上传 / 资料库 / 导出篮）；中：逐页勾选；右：处理设置与输出。
 * 从其他页面发送：app.go({ type: 'pptproc', op: 'translate' | 'convert' | 'font', paths | slideIds, at: Date.now() })
 */
export default function PptProcView() {
  const app = useApp();
  const s = useS();
  const set = s.set;
  const [dlg, setDlg] = useState('');
  const [viewNo, setViewNo] = useState(null);
  const last = useRef(null);
  const hist = usePageData('convert.history', () => api.convertHistory(), { light: true, deps: [app.taskTick] });
  const rd = usePageData('convert.rules', () => api.getConvertRules(), { light: true });
  usePageRefresh(async () => { THUMBS.clear(); for (const f of S.files) await loadFile(f.path, true); });
  useEffect(() => on('pptProc', (d) => { if (d.path) put({ state: { ...S.state, [d.path]: d }, runs: S.runs.map((r) => (r.rid === d.rid ? { ...r, i: d.i + (d.status === 'running' ? 0 : 1), n: d.n, pct: d.status === 'running' ? d.pct || 0 : 0, label: d.label || '', job: d.job || r.job } : r)) }); if (d.imported) quietly(hist.reload); }), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => on('jobs', (d) => { for (const r of S.runs) { const j = r.job && (d.live || []).find((x) => x.id === r.job); if (j && j.status !== r.status) patchRun(r.rid, { status: j.status }); } }), []);
  const addIds = async (ids) => { const r = await pending('pptproc.add', '正在整理所选页面', () => api.procResolve(ids)); if (r.skipped) app.toast(`${r.skipped} 页不是 PPT 页面，已跳过`, 'info', { cat: 'PPT 处理' }); put({ seq: [...S.seq.filter((x) => !r.seq.some((y) => y.path === x.path && y.no === x.no)), ...r.seq] }); addFiles(r.files); };
  const v = app.view;
  useEffect(() => {
    if (!v || S.seen === v || !(v.path || v.paths || v.slideIds || v.op)) return;
    S.seen = v;
    if (v.op) setSet({ ops: { translate: v.op === 'translate', convert: v.op === 'convert', font: v.op === 'font', fix: v.op === 'fix' } });
    if (v.op === 'fix' && !(v.path || v.paths || v.slideIds)) put({ view: 'fix' }); // 任务中心 / 通知点过来：看校验结果
    if (v.path || v.paths) addFiles((v.paths || [v.path]).map((path) => ({ path })));
    if (v.slideIds) addIds(v.slideIds).catch((e) => app.toast(e.message, 'error'));
  }, [v]); // eslint-disable-line react-hooks/exhaustive-deps

  const cur = s.files.find((f) => f.path === s.cur) || s.files[0] || null;
  const pick = (cur && s.pick[cur.path]) || new Set();
  const slides = (cur && cur.slides) || [];
  const { items: shown, sentinel } = useIncremental(slides, { step: 40, resetKey: cur && cur.path });
  const ready = s.files.filter((f) => f.slides && (s.pick[f.path] || new Set()).size);
  const total = ready.reduce((n, f) => n + s.pick[f.path].size, 0);
  const setPick = (n) => put({ pick: { ...S.pick, [cur.path]: n } });
  const click = (e, no) => {
    const n = new Set(pick);
    if (e.shiftKey && last.current != null) { const [a, b] = [last.current, no].sort((x, y) => x - y); const on = !pick.has(no); for (const x of slides) if (x.no >= a && x.no <= b) { if (on) n.add(x.no); else n.delete(x.no); } } else if (n.has(no)) n.delete(no); else n.add(no);
    last.current = no; setPick(n);
  };
  const setDir = (no, d) => { const m = { ...(S.dirs[cur.path] || {}) }; if (d) m[no] = d; else delete m[no]; put({ dirs: { ...S.dirs, [cur.path]: m } }); };
  const ownDir = (no) => (cur && (s.dirs[cur.path] || {})[no]) || '';
  const willTurn = useMemo(() => { let n = 0; for (const f of ready) for (const x of f.slides) if (s.pick[f.path].has(x.no) && dirOf(x, (s.dirs[f.path] || {})[x.no], set.direction)) n++; return n; }, [s.v]); // eslint-disable-line react-hooks/exhaustive-deps
  const move = (i, d) => { const n = [...s.files]; const j = i + d; if (j < 0 || j >= n.length) return; [n[i], n[j]] = [n[j], n[i]]; put({ files: n }); };
  const setFont = (k, p) => setSet({ font: { ...S.set.font, [k]: { ...S.set.font[k], ...p } } });
  const setOut = (p) => setSet({ out: { ...S.set.out, ...p } });
  const out = set.out;
  const fontOk = ROLES.some(([k]) => set.font[k].latin || set.font[k].ea || Number(set.font[k].size) > 0);
  const tr = set.tr, trTo = tr.to === 'other' ? tr.other.trim() : tr.to;
  const ai = app.config && app.config.ai; const aiOk = !!(ai && ai.ok);
  const setTr = (p) => setSet({ tr: { ...S.set.tr, ...p } });
  // 文件没读完时不能开始：读完才知道有哪些页（v3.39）
  const adding = usePending('pptproc.add');
  const reading = s.files.filter((f) => f.loading).length;
  const wait = firstWait([adding, reading > 0 && { text: '正在读取 PPT', done: s.files.length - reading, total: s.files.length }]);
  const can = !wait && total > 0 && (set.ops.fix ? aiOk && (set.fix.font || set.fix.layout) : (!set.ops.translate || (aiOk && !!trTo)) && (set.ops.translate || (set.ops.convert && willTurn > 0) || (set.ops.font && fontOk)) && (out.mode === 'merge' || out.where === 'same' || out.dir));

  const upload = async (folder) => {
    const ps = folder ? await api.selectDir('选择包含 PPT 的文件夹（会包含子文件夹）') : await api.selectFiles('选择 PPT（可多选）');
    if (!ps || !ps.length) return;
    const l = await pending('pptproc.add', '正在查找 PPT 文件', () => api.listPptx(ps));
    if (!l.length) app.toast('所选位置中没有 PPT 文件', 'error', { cat: 'PPT 处理' }); else addFiles(l.map((f) => ({ path: f.path })));
  };
  const showDone = (rows, l = null) => { const res = rows.filter((x) => x.path && x.historyId); if (res.length) put({ ...(l || (S.view === 'work' && !S.runs.length) ? { view: 'res' } : {}), last: l, res: { id: res[0].historyId, ids: res.map((x) => x.historyId), names: Object.fromEntries(res.map((x) => [x.historyId, x.name])) } }); };
  const runFix = async (force = false) => {
    const o = { items: ready.map((f) => ({ path: f.path, pages: s.pick[f.path].size === f.slides.length ? null : [...s.pick[f.path]].sort((a, b) => a - b) })), font: set.fix.font, layout: set.fix.layout, note: set.fix.note };
    try {
      if (force !== true) { const l = await findLast('fix', o); if (l) { put({ view: 'fix', fixRun: l.data.id, fixLast: { at: l.at, changed: l.changed } }); return; } }
      const { id } = await pending('pptproc.fix', '正在准备页面', () => api.fixStart(o));
      put({ view: 'fix', fixRun: id, fixLast: null });
    } catch (e) { app.toast(e.message, 'error', { cat: 'AI 校验排版' }); }
  };
  const run = async (force = false) => {
    if (set.ops.fix) { runFix(force); return; }
    const items = ready.map((f) => ({ path: f.path, pages: s.pick[f.path].size === f.slides.length ? null : [...s.pick[f.path]], dirs: s.dirs[f.path], roles: s.roles[f.path] }));
    const picked = new Set(ready.flatMap((f) => [...s.pick[f.path]].map((n) => `${f.path}|${n}`)));
    const seq = s.seq.filter((x) => picked.has(`${x.path}|${x.no}`));
    const o = { items, seq: seq.length === picked.size ? seq : [], translate: set.ops.translate ? { to: trTo, notes: tr.notes, terms: tr.terms, fresh: !tr.reuse, fix: tr.fix } : null, convert: set.ops.convert ? { direction: set.direction } : null, font: set.ops.font ? set.font : null,
        out: { mode: out.mode, keep: out.keep, dir: out.mode === 'each' && out.where === 'dir' ? out.dir : '', library: !!out.lib[out.mode] } };
    if (force !== true) { const l = await findLast('proc', o); if (l) { showDone(l.data.rows, { at: l.at, changed: l.changed }); return; } }
    let file = '';
    if (out.mode === 'merge') {
      const base = ready[0].name.replace(/\.[^.]+$/, '');
      file = await api.saveFile(`${base}${ready.length > 1 ? `等${ready.length}个文件` : ''}${set.ops.translate ? `_${langName(tr)}` : ''}${set.ops.convert ? { auto: '_黑白互转', toLight: '_白底', toDark: '_黑底' }[set.direction] : ''}${set.ops.font ? '_字体统一' : ''}.pptx`, 'pptx', 'convert');
      if (!file) return;
    }
    const key = JSON.stringify(o); if (S.runs.some((r) => r.key === key)) { app.toast('相同的处理正在进行', 'info', { cat: 'PPT 处理' }); return; }
    const rid = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const state = { ...S.state }; for (const x of items) delete state[x.path];
    put({ state, runs: [...S.runs, { rid, key, title: items.length === 1 ? ready[0].name : `${ready[0].name} 等 ${items.length} 个文件`, i: 0, n: out.mode === 'merge' ? 1 : items.length, pct: 0, label: '', job: null, status: '' }] });
    const drop = () => { const r = S.runs.find((x) => x.rid === rid); put({ runs: S.runs.filter((x) => x.rid !== rid) }); return r; };
    try {
      const r = await quietly(() => api.procRun({ ...o, rid, out: { ...o.out, file } }));
      const done = r.rows.filter((x) => x.path);
      drop(); hist.reload();
      showDone(done);
      app.toast(`PPT 处理完成：${done.length === 1 ? done[0].name : `${r.ok} 份`}${r.failed ? `，失败 ${r.failed} 份` : ''}`, r.failed ? 'error' : 'info', { cat: 'PPT 处理', ...(done[0] ? { label: '在资源管理器中显示', link: { type: 'reveal', path: done[0].path } } : {}) });
    } catch (e) { const r = drop(); if (r && r.status === 'stopping') app.toast('已中止 PPT 处理', 'info', { cat: 'PPT 处理' }); else app.toast(e.message, 'error', { cat: 'PPT 处理' }); }
  };

  const jobAct = (r, a) => { const status = { pause: 'paused', resume: 'running', stop: 'stopping' }[a]; if (a === 'stop') patchRun(r.rid, { status }); api.jobsAct([r.job], a).then(() => patchRun(r.rid, { status })).catch((e) => app.toast(e.message, 'error', { cat: 'PPT 处理' })); };
  const sources = (big) => (
    <>
      <button className={`btn ${big ? 'primary' : 'small'}`} onClick={() => upload(false)}>📁 上传 PPT…</button>
      <button className={`btn ${big ? '' : 'small'}`} onClick={() => upload(true)}>🗀 文件夹…</button>
      <button className={`btn ${big ? '' : 'small'}`} onClick={() => setDlg('lib')}>🗂 资料库…</button>
      <button className={`btn ${big ? '' : 'small'}`} disabled={!app.basket.items.length} onClick={() => setDlg('basket')}>🧺 导出篮（{app.basket.items.length}）…</button>
    </>
  );
  const STAT = { running: ['处理中', 'running'], done: ['完成', 'done'], failed: ['失败', 'failed'] };
  return (
    <div className="view">
      {dlg === 'rules' && <RulesDialog onClose={(r) => { setDlg(''); if (r) rd.setData(r); }} />}
      {dlg === 'lib' && <LibraryPicker id="procPicker" title="🗂 从资料库选择 PPT" filter={canProcess} exclude={new Set(s.files.map((f) => f.path))} onClose={() => setDlg('')} onPick={(rows) => { setDlg(''); addFiles(rows.map((r) => ({ path: r.path }))); }} />}
      {dlg === 'basket' && <BasketPicker onClose={() => setDlg('')} onPick={(ids) => { setDlg(''); addIds(ids).catch((e) => app.toast(e.message, 'error')); }} />}
      {cur && cur.slides && s.textNo != null && <TextRoles file={cur} no={s.textNo} onClose={() => put({ textNo: null })} />}
      {cur && viewNo != null && <UploadSlideViewer src={{ file: cur.real || cur.path }} no={viewNo} total={slides.length} title={cur.name} picked={pick.has(viewNo)} onToggle={() => click({}, viewNo)} onNav={(n) => setViewNo(Math.min(slides.length, Math.max(1, n)))} onClose={() => setViewNo(null)} />}
      <div className="view-head">
        <PageTabs page="pptproc" />
        <div className="seg">
          <button className={s.view === 'work' ? 'on' : ''} onClick={() => put({ view: 'work' })}>处理</button>
          {s.res && <button className={s.view === 'res' ? 'on' : ''} onClick={() => put({ view: 'res' })}>✨ 新结果{s.res.ids.length > 1 ? `（${s.res.ids.length} 份）` : ''}</button>}
          <button className={s.view === 'fix' ? 'on' : ''} onClick={() => put({ view: 'fix' })}>🪄 AI 校验</button>
          <button className={s.view === 'hist' ? 'on' : ''} onClick={() => put({ view: 'hist', hist: null })}>🕘 处理历史（{(hist.data || []).length}）</button>
        </div>
        <div className="spacer" />
        <RefreshBar />
      </div>
      {s.view === 'hist' && (s.hist ? <ProcResult key={s.hist} id={s.hist} onBack={() => put({ hist: null })} /> : <History hist={hist} />)}
      {s.view === 'res' && s.res && s.last && <LastBar r={s.last} waits={wait} disabled={!can} onRerun={() => run(true)} />}
      {s.view === 'res' && s.res && <ProcResult id={s.res.id} ids={s.res.ids} names={s.res.names} onPick={(id) => put({ res: { ...S.res, id } })} onBack={() => put({ view: 'work' })} />}
      {s.view === 'fix' && <FixView run={s.fixRun} last={s.fixLast} set={set.fix} setFix={setFix} onOpen={(id) => put({ fixRun: id, fixLast: null })} onMade={(rows) => { hist.reload(); put({ view: 'res', last: null, res: { id: rows[0].historyId, ids: rows.map((x) => x.historyId), names: Object.fromEntries(rows.map((x) => [x.historyId, x.name])) } }); }} onRerun={() => runFix(true)} />}
      {s.view === 'work' && !s.files.length && <div className="pp-empty"><div className="pp-empty-ic">🎛</div><div className="row">{sources(true)}</div></div>}
      {s.view === 'work' && s.files.length > 0 && (
        <div className="pp-main">
          <div className="pp-files">
            <div className="pp-src">{sources(false)}</div>
            <div className="pp-files-head"><b>文件 {s.files.length}</b><span className="muted small">已选 {total} 页</span><div className="spacer" /><button className="btn tiny ghost" onClick={() => removeFiles(s.files.map((f) => f.path))}>清空</button></div>
            <div className="pp-file-list">
              {s.files.map((f, i) => {
                const n = (s.pick[f.path] || new Set()).size, st = s.state[f.path];
                return (
                  <div key={f.path} className={`pp-file ${cur && cur.path === f.path ? 'on' : ''}`} title={f.path} onClick={() => put({ cur: f.path })}>
                    <div className="pp-file-n ellipsis">{f.name}</div>
                    <div className="pp-file-m">
                      {f.error ? <span className="danger-fg small" title={f.error}>{f.error}</span> : f.loading ? <span className="muted small">读取中…</span> : <label className="chk small" onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={n === f.slides.length} ref={(el) => { if (el) el.indeterminate = n > 0 && n < f.slides.length; }} onChange={() => put({ pick: { ...S.pick, [f.path]: n === f.slides.length ? new Set() : new Set(f.slides.map((x) => x.no)) } })} /> {n} / {f.slides.length} 页</label>}
                      {st && <span className={`status s-${STAT[st.status][1]}`} title={st.error || ''}>{STAT[st.status][0]}</span>}
                      <span className="spacer" />
                      {out.mode === 'merge' && s.files.length > 1 && <><button className="icon-btn tiny" title="上移" disabled={i === 0} onClick={(e) => { e.stopPropagation(); move(i, -1); }}>↑</button><button className="icon-btn tiny" title="下移" disabled={i === s.files.length - 1} onClick={(e) => { e.stopPropagation(); move(i, 1); }}>↓</button></>}
                      <button className="icon-btn tiny" title="在资源管理器中显示" onClick={(e) => { e.stopPropagation(); api.showItem(f.path); }}>📂</button>
                      <button className="icon-btn tiny" title="移出列表" onClick={(e) => { e.stopPropagation(); removeFiles([f.path]); }}>✕</button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="pp-pages">
            <div className="pp-pages-head">
              <b className="ellipsis" title={cur.path}>{cur.name}</b><span className="muted small nowrap">{pick.size} / {slides.length} 页</span><div className="spacer" />
              <button className="btn tiny" onClick={() => setPick(new Set(slides.map((x) => x.no)))}>全选</button>
              <button className="btn tiny" onClick={() => setPick(new Set(slides.filter((x) => !pick.has(x.no)).map((x) => x.no)))}>反选</button>
              <button className="btn tiny" onClick={() => setPick(new Set())}>不选</button>
              <button className="btn tiny" onClick={() => setPick(new Set(slides.filter((x) => x.theme === 'dark').map((x) => x.no)))}>只选黑底</button>
              <button className="btn tiny" onClick={() => setPick(new Set(slides.filter((x) => x.theme !== 'dark').map((x) => x.no)))}>只选白底</button>
            </div>
            <div className="pp-grid" data-noopen>
              {shown.map((x) => {
                const onn = pick.has(x.no), d = onn && set.ops.convert ? dirOf(x, ownDir(x.no), set.direction) : null, ch = Object.keys((s.roles[cur.path] || {})[x.no] || {}).length;
                return (
                  <div key={x.no} className={`pp-card ${onn ? 'on' : ''}`} data-page={x.no} onClick={(e) => click(e, x.no)}>
                    <Thumb path={cur.path} no={x.no} rev={cur.mtime} />
                    <div className="pp-card-t small" title={x.title}><input type="checkbox" checked={onn} readOnly tabIndex={-1} /><span className="ellipsis">{x.no}. {x.title || '（无标题）'}</span></div>
                    <div className="pp-card-m" onClick={(e) => e.stopPropagation()}>
                      <span className={`tag theme-${x.theme}`}>{THEME_LABEL[x.theme]}</span>
                      {onn && set.ops.convert && <select className="input tiny" value={ownDir(x.no)} onChange={(e) => setDir(x.no, e.target.value)}><option value="">{d ? (d === 'toLight' ? '→ 白底' : '→ 黑底') : '不变'}</option><option value="toLight">转白底</option><option value="toDark">转黑底</option><option value="keep">保持</option></select>}
                      <span className="spacer" />
                      {set.ops.font && <button className={`icon-btn tiny ${ch ? 'on' : ''}`} title={`文字归类${ch ? `（已改 ${ch} 处）` : ''}`} onClick={() => put({ textNo: x.no })}>🔤</button>}
                      <button className="icon-btn tiny" title="查看" onClick={() => setViewNo(x.no)}>👁</button>
                    </div>
                  </div>
                );
              })}
              {sentinel}
            </div>
          </div>
          <div className="pp-side">
            <div className="pp-side-body">
              <section className={set.ops.translate ? 'on' : ''} data-op="translate">
                <label className="pp-op"><input type="checkbox" checked={!!set.ops.translate} onChange={(e) => setOp('translate', e.target.checked)} /> 🌐 翻译<span className="spacer" />{set.ops.translate && trTo && <span className="muted small">→ {langName(tr)}</span>}</label>
                {set.ops.translate && <>
                  <div className="row small"><span className="muted">目标语言</span><select className="input" value={tr.to} onChange={(e) => setTr({ to: e.target.value })}>{LANGS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}<option value="other">其他…</option></select>{tr.to === 'other' && <input className="input" value={tr.other} maxLength={30} placeholder="语言名称" onChange={(e) => setTr({ other: e.target.value })} />}</div>
                  <label className="chk small"><input type="checkbox" checked={tr.fix} onChange={(e) => setTr({ fix: e.target.checked })} /> 检查排版并修正（精简表达、缩小字号）</label>
                  <label className="chk small"><input type="checkbox" checked={tr.notes} onChange={(e) => setTr({ notes: e.target.checked })} /> 同时翻译讲解词</label>
                  <label className="chk small"><input type="checkbox" checked={tr.reuse} onChange={(e) => setTr({ reuse: e.target.checked })} /> 沿用以前译过的句子</label>
                  <details className="pp-usage" open={!!tr.terms || undefined}><summary>术语对照</summary><textarea className="input pp-terms" rows={4} value={tr.terms} placeholder={'近机位 = contact stand\n过站 = turnaround'} onChange={(e) => setTr({ terms: e.target.value })} /></details>
                  {!aiOk && <div className="row small"><span className="danger-fg">没有可用的大模型</span><button className="btn tiny" onClick={() => app.go({ type: 'settings', focus: 'agent' })}>⚙ 去设置</button></div>}
                </>}
              </section>
              <section className={set.ops.convert ? 'on' : ''}>
                <label className="pp-op"><input type="checkbox" checked={set.ops.convert} onChange={(e) => setOp('convert', e.target.checked)} /> 🌓 黑白底互转<span className="spacer" />{set.ops.convert && <span className="muted small">{willTurn} 页</span>}</label>
                {set.ops.convert && <>
                  <div className="seg">{DIRS.map(([k, l]) => <button key={k} className={set.direction === k ? 'on' : ''} onClick={() => setSet({ direction: k })}>{l}</button>)}</div>
                  <details className="pp-usage"><summary>转换规则</summary>{rd.data && <RulesSummary rules={rd.data} />}<button className="btn tiny" onClick={() => setDlg('rules')}>⚙ 修改规则</button></details>
                </>}
              </section>
              <section className={set.ops.font ? 'on' : ''}>
                <label className="pp-op"><input type="checkbox" checked={set.ops.font} onChange={(e) => setOp('font', e.target.checked)} /> 🔤 字体统一</label>
                {set.ops.font && <>
                  <div className="seg">{PRESETS.map((p) => <button key={p.key} className={ROLES.every(([k]) => ['latin', 'ea'].every((a) => set.font[k][a] === p[k][a]) && String(set.font[k].size) === String(p[k].size)) ? 'on' : ''} onClick={() => setSet({ font: { ...set.font, ...Object.fromEntries(ROLES.map(([k]) => [k, { ...p[k] }])) } })}>{p.label}</button>)}</div>
                  <div className="pp-fonts">
                    <span /><span className="muted small">中文</span><span className="muted small">西文</span><span className="muted small">字号</span>
                    {ROLES.map(([k, l]) => (
                      <React.Fragment key={k}>
                        <label className={k === 'title' ? 'main' : ''}>{k === 'title' ? '标题' : l}</label>
                        <input className="input" data-font={`${k}-ea`} list="pp-ea" value={set.font[k].ea} placeholder="不改" onChange={(e) => setFont(k, { ea: e.target.value })} />
                        <input className="input" data-font={`${k}-latin`} list="pp-latin" value={set.font[k].latin} placeholder="不改" onChange={(e) => setFont(k, { latin: e.target.value })} />
                        <input className="input" data-font={`${k}-size`} type="number" min="0" max="400" step="0.5" value={set.font[k].size} placeholder="不改" onChange={(e) => setFont(k, { size: e.target.value })} />
                        {k === 'title' && <div className="pp-fonts-sep">正文</div>}
                      </React.Fragment>
                    ))}
                  </div>
                  <label className="chk small"><input type="checkbox" checked={set.font.tables} onChange={(e) => setSet({ font: { ...set.font, tables: e.target.checked } })} /> 表格文字按“内容”统一</label>
                  <label className="chk small"><input type="checkbox" checked={set.font.masters} onChange={(e) => setSet({ font: { ...set.font, masters: e.target.checked } })} /> 整份处理时同时修改母版与主题字体</label>
                  {cur.slides && pick.size > 0 && <FontUsage file={cur} pages={[...pick].sort((a, b) => a - b)} onFill={(o) => setSet({ font: { ...S.set.font, ...Object.fromEntries(ROLES.filter(([k]) => o[k]).map(([k]) => [k, { ...S.set.font[k], ...o[k] }])) } })} />}
                  <datalist id="pp-latin">{LATIN.map((x) => <option key={x} value={x} />)}</datalist><datalist id="pp-ea">{EA.map((x) => <option key={x} value={x} />)}</datalist>
                </>}
              </section>
              <section className={set.ops.fix ? 'on' : ''} data-op="fix">
                <label className="pp-op"><input type="checkbox" checked={!!set.ops.fix} onChange={(e) => setOp('fix', e.target.checked)} /> 🪄 AI 校验字体和排版</label>
                {set.ops.fix && <>
                  <div className="row small"><span className="muted">校验</span><label className="chk"><input type="checkbox" checked={set.fix.font} onChange={(e) => setFix({ font: e.target.checked })} /> 字体与字号</label><label className="chk"><input type="checkbox" checked={set.fix.layout} onChange={(e) => setFix({ layout: e.target.checked })} /> 排版</label></div>
                  <textarea className="input pp-terms" rows={4} maxLength={1000} value={set.fix.note} placeholder={'补充要求（可不填），如：\n标题统一 28 磅，正文用微软雅黑'} onChange={(e) => setFix({ note: e.target.value })} />
                  {!aiOk && <div className="row small"><span className="danger-fg">没有可用的大模型</span><button className="btn tiny" onClick={() => app.go({ type: 'settings', focus: 'agent' })}>⚙ 去设置</button></div>}
                </>}
              </section>
              {!set.ops.fix && <section className="on">
                <div className="pp-op">💾 输出</div>
                <div className="seg"><button className={out.mode === 'each' ? 'on' : ''} onClick={() => setOut({ mode: 'each' })}>每个文件各一份</button><button className={out.mode === 'merge' ? 'on' : ''} onClick={() => setOut({ mode: 'merge' })}>合并为一个 PPT</button></div>
                {out.mode === 'each' && <>
                  <div className="row small"><span className="muted">没选的页面</span><div className="seg"><button className={out.keep ? 'on' : ''} onClick={() => setOut({ keep: true })}>保留原样</button><button className={!out.keep ? 'on' : ''} onClick={() => setOut({ keep: false })}>去掉</button></div></div>
                  <div className="row small"><span className="muted">保存到</span><div className="seg"><button className={out.where === 'same' ? 'on' : ''} onClick={() => setOut({ where: 'same' })}>原目录</button><button className={out.where === 'dir' ? 'on' : ''} onClick={async () => { const r = out.dir ? [out.dir] : await api.selectDir('选择输出目录', true); if (r && r[0]) setOut({ where: 'dir', dir: r[0] }); }}>指定目录</button></div></div>
                  {out.where === 'dir' && <div className="row small"><code className="ellipsis pp-dir" title={out.dir}>{out.dir}</code><button className="btn tiny" onClick={async () => { const r = await api.selectDir('选择输出目录', true); if (r && r[0]) setOut({ dir: r[0] }); }}>更改…</button></div>}
                </>}
                <label className="chk small"><input type="checkbox" checked={!!out.lib[out.mode]} onChange={(e) => setOut({ lib: { ...out.lib, [out.mode]: e.target.checked } })} /> 结果加入资料库</label>
              </section>}
            </div>
            {s.runs.length > 0 && <div className="pp-runs">{s.runs.map((r) => (
              <div key={r.rid} className="pp-prog" data-run={r.rid}>
                <div className="pp-prog-h small"><span className="ellipsis" title={r.title}>{r.title}</span><span className="muted nowrap">{r.i} / {r.n}</span>{r.job && <RunCtl job={{ paused: ['paused', 'pausing'].includes(r.status), cancelling: r.status === 'stopping' }} onPause={() => jobAct(r, 'pause')} onResume={() => jobAct(r, 'resume')} onStop={() => jobAct(r, 'stop')} />}</div>
                <div className="pp-prog-bar"><i style={{ width: `${Math.round(((r.i + (r.pct || 0)) / Math.max(1, r.n)) * 100)}%` }} /></div><div className="small muted ellipsis" title={r.label}>{r.status === 'paused' ? '已暂停 · ' : ''}{r.label || '准备中…'}</div>
              </div>))}</div>}
            {wait && <div className="pp-wait"><WaitTip w={wait} /></div>}
            <div className="pp-run">
              <button className="btn primary" disabled={!can} onClick={run}>{set.ops.fix ? `🪄 开始校验（${total} 页）` : `▶ 开始处理（${total} 页）`}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
