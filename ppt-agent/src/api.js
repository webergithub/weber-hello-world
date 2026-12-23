// 渲染进程与主进程之间的接口封装
const bridge = window.ppta;

// 正在进行的接口调用（v3.8）：超过 0.3 秒的显示“正在加载…”提示（对话框、轮询类接口除外）
const NO_BUSY = new Set(['tagColors', 'tagDefs', 'tagCatalog', 'panoList', 'panoState', 'jobsList', 'jobsAct', 'dataRev', 'snapInfo', 'panoTranslate', 'selectDir', 'selectFiles', 'saveFile', 'confirm', 'selectScript', 'queueState', 'tasks', 'pluginState', 'logTail', 'clientLog', 'search', 'pluginCheck', 'pluginEnable', 'userActivity', 'memInfo', 'officeProcs', 'pptAgentTest', 'pptAgentTasks', 'workState', 'workStart', 'workCancel', 'workPause', 'workResume', 'mcpTest', 'mcpPickFile', 'mcpExport', 'mcpSummary', 'wikiQuery', 'wikiAskState', 'wikiAskAct', 'clipWrite', 'workAnalyze', 'workWrite', 'workBuild', 'generateNotes', 'notesGenFile', 'notesGenCancel', 'notesSkillImport', 'workSkillImport']);
const inflight = new Map();
let callSeq = 0;
const busySubs = new Set();
const busyEmit = () => { for (const f of busySubs) f(); };
// v3.39：加载提示只属于发起它的界面——记下发起时的页面（page，含页内页签）与最上层弹窗（layer）；离开后即使还没返回也不再显示
let page = '', sub = '';
export const topLayer = () => { const l = document.querySelectorAll('.overlay'); return l.length ? l[l.length - 1] : null; };
export const setBusyPage = (p) => { if (p !== page) { page = p; sub = ''; } };
export const setBusyTab = (t) => { sub = String(t || ''); };
const here = () => `${page}|${sub}`;
export const busy = {
  subscribe: (f) => { busySubs.add(f); return () => busySubs.delete(f); },
  /** 当前界面自己发起、还没返回的最早一个 */
  oldest: () => { let o = null; const p = here(), l = topLayer(); for (const c of inflight.values()) if (c.page === p && c.layer === l && (!o || c.t0 < o.t0)) o = c; return o; },
};

// v3.23：大列表分页传输——主进程一次整理好、按页（3000 行）返回，渲染端逐页接收后合并，避免一次传几十 MB 时两边同时卡住
// 键 = 界面调用的接口名，值 = (原参数) => [分页接口名, 分页参数]
const PAGED = { library: (a) => ['libraryPage', a || {}], taskDetail: (id) => ['taskDetailPage', { id }], groups: (a) => ['groupsPage', { ...(a || {}), limit: 3000 }], wikiSources: () => ['wikiSourcesPage', {}], craftPages: () => ['craftPagesPage', {}], summaryList: () => ['summaryListPage', {}], analytics: (a) => ['analyticsPage', a || {}] };
// v3.25 分块逐步加载：第一页只取 FIRST_PAGE 行（很快到达，界面先显示），之后每页 3000 行；
// 调用方可传第二个参数 { onPage(部分结果, { loaded, total, ms, done }) }，每收到一页就拿到“目前为止”的结果，逐步显示
const FIRST_PAGE = 500;
const assemble = (out, head) => { if (!head) return out; if (head._null) return null; const { _rows, ...rest } = head; return { ...rest, [_rows]: out }; };
// v3.34：后台更新（先显示保存的数据，再悄悄取新的）时不显示“正在加载…”提示。quietly(f)：f 同步发起的调用都不计入
let hush = false;
export const quietly = (f) => { const was = hush; hush = true; try { return f(); } finally { hush = was; } };
const pagedCall = async ([method, arg], opts = {}) => {
  const quiet = hush;
  let token = null, offset = 0, out = [], head = null;
  const t0 = Date.now();
  for (let k = 0; ; k++) {
    const call = () => api[method]({ ...arg, token, offset, ...(k === 0 ? { limit: Math.min(FIRST_PAGE, arg.limit || FIRST_PAGE) } : {}) });
    const r = await (quiet ? quietly(call) : call()); // eslint-disable-line no-await-in-loop
    if (!r) break;
    if (r.restart) out = [];
    if (r.head) head = r.head;
    out = out.length ? out.concat(r.rows) : r.rows;
    const done = r.next == null;
    if (opts.onPage) { try { opts.onPage(assemble(out, head), { loaded: out.length, total: r.total ?? out.length, ms: Date.now() - t0, done }); } catch { /* 调用方出错不影响加载 */ } }
    if (done) break;
    token = r.token; offset = r.next;
  }
  return assemble(out, head);
};

export const api = new Proxy({}, {
  get: (_t, method) => PAGED[method] ? (arg, opts) => pagedCall(PAGED[method](arg), opts) : (...args) => {
    if (!bridge) return Promise.reject(new Error('请在 PPT智能体 桌面程序中运行'));
    const track = !hush && !NO_BUSY.has(method);
    const id = ++callSeq;
    if (track) { inflight.set(id, { method, t0: Date.now(), page: here(), layer: topLayer() }); busyEmit(); }
    // 去掉 Electron 附加的“Error invoking remote method …”前缀，只保留可读的错误信息
    return bridge.call(method, ...args).catch((e) => { throw new Error(String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); })
      .finally(() => { if (track) { inflight.delete(id); busyEmit(); } });
  },
});

export const on = (channel, cb) => (bridge ? bridge.on(channel, cb) : () => {});

export const assetUrl = (kind, rel) => (rel ? `ppta://${kind}/${String(rel).split('/').map(encodeURIComponent).join('/')}` : '');

export const fmtSize = (n) => {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
};

export const fmtTime = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '');

export const fmtDur = (s) => {
  s = Math.round(s || 0);
  const m = Math.floor(s / 60), r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
};

export const THEME_LABEL = { dark: '黑底', light: '白底', mixed: '黑白混合' };
export const ACTION_LABEL = { pending: '待处理', parsed: '已解析', skipped: '已解析过·跳过', duplicate: '重复文件', failed: '失败', removed: '原文件已删除·移出', running: '解析中' };
export const STATUS_LABEL = { draft: '待解析', pending: '排队中', paused: '已暂停', pausing: '暂停中…', running: '解析中', done: '已完成', failed: '失败', cancelled: '已取消', interrupted: '已中断' };
/** 任务是否仍在执行（解析中或正在暂停）：进度条、解析动态等按此显示；暂停 / 继续按钮仍按具体状态判断 */
export const isActive = (t) => !!t && (t.status === 'running' || t.status === 'pausing');
export const KIND_LABEL = { ppt: 'PPT', word: 'Word', pdf: 'PDF' };
/** 页面宽高比：版式 → 文档页面尺寸（PDF 等）→ 16:9 */
export const slideRatio = (s, f) => (s && s.layout ? s.layout.w / s.layout.h : f && f.meta && f.meta.slideSize && f.meta.slideSize.cy ? f.meta.slideSize.cx / f.meta.slideSize.cy : 16 / 9);
export const KIND_ICON = { ppt: '🖼', word: '📄', pdf: '📕' };
export const unitOf = (f) => (f && f.kind === 'word' ? '节' : '页');
