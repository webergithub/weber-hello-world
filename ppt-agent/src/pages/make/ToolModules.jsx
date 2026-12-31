import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, on } from '../../lib/api';
import { fmtTime } from '../../lib/format';
import { useApp } from '../../app/ctx';
import DataTable from '../../ui/DataTable';
import { KINDS, KIND_CAT, WorkSkillManager, invalidateSkills, useWorkSkills } from './WorkSkills';

/**
 * LLMWiki 问答与工作的两个模块（v3.41）：
 *   🧩 技能 —— 勾选大模型可以使用的技能（默认全选；只保存“不用”的，新加的技能自动选用）；
 *   🔌 MCP  —— 导入 / 添加 MCP 服务，打开后它们的工具供问答与工作使用。
 */
const CAT = { cat: 'LLMWiki' };
export const MODE_KINDS = { ask: ['ask'], work: ['style', 'method', 'page'] };
const usable = (st, mode) => (st ? st.skills.filter((s) => s.selectable && MODE_KINDS[mode].includes(s.kind)) : []);

export function ToolButtons({ mode, open: ask }) {
  const st = useWorkSkills();
  const [dlg, setDlg] = useState(null);
  const [m, setM] = useState(null);
  useEffect(() => { const load = () => api.mcpSummary().then(setM).catch(() => {}); load(); return on('mcp', load); }, []);
  useEffect(() => { if (ask && ask.what) setDlg(ask.what); }, [ask && ask.what, ask && ask.at]);
  const l = usable(st, mode); const n = l.filter((s) => s.used).length;
  return (
    <>
      <button className="btn small tm-skill" onClick={() => setDlg('skills')}>🧩 技能{st ? <span className={`tag tiny ${n < l.length ? 'warn' : ''}`}>{n}/{l.length}</span> : null}</button>
      <button className="btn small tm-mcp" onClick={() => setDlg('mcp')}>🔌 MCP{m && m.on > 0 ? <span className="tag tiny ok">{m.on}</span> : null}</button>
      {/* 页头是毛玻璃层（自成层叠上下文），弹窗挂到 body 才不会被侧栏盖住 */}
      {dlg === 'skills' && createPortal(<SkillPicker mode={mode} onClose={() => setDlg(null)} />, document.body)}
      {dlg === 'mcp' && createPortal(<McpManager onClose={() => setDlg(null)} />, document.body)}
    </>
  );
}

/** 勾选使用的技能：改动立即保存 */
export function SkillPicker({ mode: mode0, onClose }) {
  const app = useApp();
  const st = useWorkSkills();
  const [mode, setMode] = useState(mode0);
  const [mgr, setMgr] = useState(null);
  const [off, setOff] = useState(null); // 不用的技能（全部模式）
  const queue = useRef(Promise.resolve());
  const waiting = useRef(0);
  useEffect(() => { if (st && !waiting.current) setOff(new Set(st.skills.filter((s) => !s.used).map((s) => s.name))); }, [st]);
  const rows = useMemo(() => usable(st, mode).sort((a, b) => KINDS.findIndex((k) => k[0] === a.kind) - KINDS.findIndex((k) => k[0] === b.kind)), [st, mode]);
  const sel = new Set(rows.filter((r) => off && !off.has(r.name)).map((r) => r.name));
  const save = (picked) => {
    const next = new Set(off); for (const r of rows) { if (picked.has(r.name)) next.delete(r.name); else next.add(r.name); }
    setOff(next); waiting.current++;
    queue.current = queue.current.then(() => api.workSetConfig({ skillsOff: [...next] })).catch((e) => app.toast(e.message, 'error', CAT)).then(() => { if (!--waiting.current) invalidateSkills(); }); // 连续勾选时按顺序保存
  };
  const cols = [
    { key: 'title', label: '技能', render: (x) => <span title={x.name}>{x.title}</span> },
    { key: 'kind', label: '类型', className: 'nowrap', sort: (x) => KINDS.findIndex((k) => k[0] === x.kind), filterValue: (x) => KIND_CAT[x.kind], render: (x) => KIND_CAT[x.kind] },
    { key: 'description', label: '说明', className: 'small', render: (x) => <span className="tm-desc" title={x.description}>{x.description}</span> },
    { key: 'builtin', label: '来源', className: 'nowrap', filterValue: (x) => (x.modified ? '内置（已修改）' : x.builtin ? '内置' : '自定义'), render: (x) => (x.modified ? <span className="tag warn">已修改</span> : x.builtin ? <span className="tag">内置</span> : <span className="tag ok">自定义</span>) },
    { key: 'name', label: '标识', className: 'mono small', hidden: true },
    { key: 'op', label: '', nosort: true, className: 'nowrap', render: (x) => <button className="icon-btn" title="编辑" onClick={(e) => { e.stopPropagation(); setMgr({ pick: x.name }); }}>✎</button> },
  ];
  const all = new Set(rows.map((r) => r.name));
  return (
    <>
      <div className="overlay" onClick={onClose}>
        <div className="modal tm-dlg" onClick={(e) => e.stopPropagation()} data-noopen>
          <div className="detail-head"><div className="dh-title">🧩 使用的技能</div>
            <div className="seg small">{[['ask', '💬 问答'], ['work', '🛠 工作']].map(([k, l]) => <button key={k} className={mode === k ? 'on' : ''} onClick={() => setMode(k)}>{l}</button>)}</div>
            <span className="muted small">{sel.size} / {rows.length}</span>
            <div className="spacer" />
            <button className="btn small" onClick={() => setMgr({})}>🧩 编辑技能…</button>
            <button className="icon-btn" onClick={onClose}>✕</button></div>
          <div className="tm-body">
            {off && <DataTable key={mode} id={`skillPick.${mode}`} columns={cols} rows={rows} rowKey={(x) => x.name} selectable keepHidden selected={sel} onSelect={save}
              onRowClick={(x) => { const n = new Set(sel); if (n.has(x.name)) n.delete(x.name); else n.add(x.name); save(n); }} rowClass={(x) => (sel.has(x.name) ? '' : 'tm-off')}
              toolbar={<><button className="btn small" disabled={sel.size === rows.length} onClick={() => save(all)}>全选</button><button className="btn small" disabled={!sel.size} onClick={() => save(new Set())}>全不选</button><button className="btn small" onClick={() => save(new Set([...all].filter((x) => !sel.has(x))))}>反选</button></>} />}
          </div>
        </div>
      </div>
      {mgr && <WorkSkillManager pick={mgr.pick} kind={mode === 'ask' ? 'ask' : null} onClose={() => setMgr(null)} />}
    </>
  );
}

const STATUS = { connected: ['已连接', 'ok'], connecting: ['连接中', 'run'], failed: ['连接失败', 'danger'], idle: ['已打开', ''] };
const stOf = (s) => (!s.enabled ? ['关闭', ''] : STATUS[s.status] || STATUS.idle);
const TYPE = [['stdio', '💻 本机程序'], ['http', '🌐 HTTP'], ['sse', '🌐 SSE（旧）']];
const blankForm = () => ({ id: null, name: '', type: 'stdio', command: '', args: '', cwd: '', url: '', env: [], headers: [] });
const formOf = (s) => ({ id: s.id, name: s.name, type: s.type, command: s.command || '', args: (s.args || []).join('\n'), cwd: s.cwd || '', url: s.url || '', env: s.env.map((x) => ({ k: x.k, v: null, has: x.has })), headers: s.headers.map((x) => ({ k: x.k, v: null, has: x.has })) });
/** 打开前确认：要运行的程序 / 要连接的地址 */
const askOpen = (l) => confirm(`打开 ${l.length > 1 ? `${l.length} 个 MCP 服务` : `MCP 服务「${l[0].name}」`}？\n\n${l.map((s) => `${s.type === 'stdio' ? '运行本机程序' : '连接'}：${s.target}`).join('\n')}\n\n请只打开你信任的服务。问答和工作时，查询用的关键词会发给它。`);

function KvRows({ rows, onChange, kLabel }) {
  const set = (i, p) => onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <div className="mcp-kv">
      {rows.map((r, i) => (
        <div className="row" key={i}>
          <input className="input mono" placeholder={kLabel} value={r.k} onChange={(e) => set(i, { k: e.target.value, ...(r.v == null ? { v: r.has ? '' : r.v } : {}) })} />
          <input className="input mono grow" type="password" autoComplete="off" placeholder={r.v == null && r.has ? '•••••• 已保存' : '值'} value={r.v || ''} onChange={(e) => set(i, { v: e.target.value })} />
          <button className="icon-btn" title="删除" onClick={() => onChange(rows.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <button className="btn tiny" onClick={() => onChange([...rows, { k: '', v: '' }])}>＋ 添加</button>
    </div>
  );
}

export function McpManager({ onClose }) {
  const app = useApp();
  const [list, setList] = useState(null);
  const [sel, setSel] = useState(new Set());
  const [cur, setCur] = useState(null); // 服务 id | 'new'
  const [tab, setTab] = useState('tools');
  const [form, setForm] = useState(null);
  const base = useRef('');
  const [imp, setImp] = useState(false);
  const [testing, setTesting] = useState(new Set());
  const load = () => api.mcpList().then((l) => { setList(l); return l; }).catch((e) => { app.toast(e.message, 'error', CAT); return []; });
  useEffect(() => { load().then((l) => { if (l[0]) show(l[0]); }); return on('mcp', load); }, []);
  const err = (e) => app.toast(e.message, 'error', CAT);
  const s = (list || []).find((x) => x.id === cur) || null;
  const dirty = !!form && JSON.stringify(form) !== base.current;
  const leave = () => !dirty || confirm('有未保存的修改，放弃这些修改？');
  const fill = (f) => { setForm(f); base.current = JSON.stringify(f); };
  const show = (x, t) => { setCur(x.id); fill(formOf(x)); setTab(t || (x.tools.length ? 'tools' : 'set')); };
  const add = () => { if (!leave()) return; setCur('new'); const f = blankForm(); fill(f); setTab('set'); };
  const close = () => { if (leave()) onClose(); };
  const test = async (id) => {
    setTesting((t) => new Set(t).add(id));
    try { const r = await api.mcpTest(id); app.toast(`已连接「${r.name}」：${r.tools.length} 个工具`, 'info', CAT); return r; } catch (e) { if (!/已中止/.test(e.message)) err(e); return null; } finally { setTesting((t) => { const n = new Set(t); n.delete(id); return n; }); load(); }
  };
  const enable = async (l, on1) => {
    const todo = l.filter((x) => x.enabled !== on1 && !(on1 && x.missing.length)); const miss = on1 ? l.filter((x) => x.missing.length) : [];
    if (miss.length) app.toast(`请先填写：${miss.map((x) => `${x.name}（${x.missing.join('、')}）`).join('；')}`, 'warn', CAT);
    if (!todo.length || (on1 && !askOpen(todo))) return;
    const ok = [];
    for (const x of todo) { try { await api.mcpEnable(x.id, on1, x.target); ok.push(x.id); } catch (e) { err(e); } } // eslint-disable-line no-await-in-loop
    await load();
    if (on1) await Promise.all(ok.map((id) => test(id).then((r) => { if (r && id === curRef.current && r.tools.length) setTab('tools'); })));
  };
  const curRef = useRef(null); curRef.current = cur;
  const save = async () => {
    const sg = form.type === 'stdio';
    const args = form.args.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    try {
      const r = await api.mcpSave({ id: form.id, name: form.name, type: form.type, command: form.command, args, cwd: form.cwd, url: form.url, env: form.env.map(({ k, v }) => ({ k, v })), headers: form.headers.map(({ k, v }) => ({ k, v })) });
      app.toast(`已保存「${r.name}」${r.lost.length ? `；地址换了站点，请重新填写 ${r.lost.join('、')}` : ''}`, r.lost.length ? 'warn' : 'info', CAT);
      await load(); show(r, 'set');
      if (!r.enabled && !r.missing.length && !r.lost.length && (sg ? form.command : form.url)) enable([r], true);
    } catch (e) { err(e); }
  };
  const remove = async (l) => {
    if (!l.length || !confirm(`把 ${l.length > 1 ? `${l.length} 个 MCP 服务` : `「${l[0].name}」`}移到回收站？密钥不会保留，还原后需重新填写。`)) return;
    try { const n = await api.mcpRemove(l.map((x) => x.id)); setList(n); setSel(new Set()); if (l.some((x) => x.id === cur)) { setCur(null); setForm(null); base.current = ''; if (n[0]) show(n[0]); } } catch (e) { err(e); }
  };
  const F = (k, v) => setForm({ ...form, [k]: v });
  const picked = (list || []).filter((x) => sel.has(x.id));
  const cols = [
    { key: 'enabled', label: '使用', className: 'nowrap', sort: (x) => (x.enabled ? 1 : 0), filterValue: (x) => (x.enabled ? '打开' : '关闭'), render: (x) => <input type="checkbox" className="mcp-on" title={x.enabled ? '关闭' : '打开'} checked={x.enabled} onClick={(e) => e.stopPropagation()} onChange={() => enable([x], !x.enabled)} /> },
    { key: 'name', label: '服务', render: (x) => <span title={x.target}>{x.name}</span> },
    { key: 'status', label: '状态', className: 'nowrap', filterValue: (x) => stOf(x)[0], render: (x) => <span className={`tag ${stOf(x)[1]}`} title={x.error || ''}>{stOf(x)[0]}</span> },
    { key: 'tools', label: '工具', type: 'number', className: 'nowrap', sort: (x) => x.tools.length, filterValue: (x) => x.tools.length, render: (x) => (x.tools.length ? `${x.tools.filter((t) => t.on).length}/${x.tools.length}` : '—') },
    { key: 'typeLabel', label: '类型', className: 'nowrap', hidden: true },
    { key: 'target', label: '命令 / 地址', className: 'mono small', hidden: true },
    { key: 'okAt', label: '上次连接', type: 'date', className: 'nowrap', hidden: true, render: (x) => (x.okAt ? fmtTime(x.okAt) : '') },
  ];
  const tcols = [
    { key: 'name', label: '工具', render: (t) => <span title={t.name}>{t.title || t.name}{t.risk && ' '}{t.risk && <span className="tag tiny warn">会修改数据</span>}</span> },
    { key: 'description', label: '说明', className: 'small', render: (t) => <span className="tm-desc" title={t.description}>{t.description}</span> },
    { key: 'risk', label: '会修改数据', hidden: true, filterValue: (t) => (t.risk ? '是' : '否'), render: (t) => (t.risk ? '是' : '否') },
  ];
  const onTools = s ? new Set(s.tools.filter((t) => t.on).map((t) => t.name)) : new Set();
  const setTools = async (n) => {
    const add1 = s.tools.filter((t) => n.has(t.name) && !t.on), del = s.tools.filter((t) => !n.has(t.name) && t.on);
    const rk = add1.filter((t) => t.risk);
    if (rk.length && !confirm(`允许使用会修改数据的工具？\n\n${rk.slice(0, 15).map((t) => t.name).join('、')}${rk.length > 15 ? ` 等 ${rk.length} 个` : ''}\n\n大模型调用时不会再逐次询问。`)) return;
    setList((l) => l.map((x) => (x.id === s.id ? { ...x, tools: x.tools.map((t) => ({ ...t, on: n.has(t.name) })) } : x)));
    try { if (add1.length) await api.mcpTools(s.id, add1.map((t) => t.name), true); if (del.length) await api.mcpTools(s.id, del.map((t) => t.name), false); } catch (e) { err(e); } load();
  };
  const busy = s && (testing.has(s.id) || s.status === 'connecting');
  return (
    <>
      <div className="overlay" onClick={close}>
        <div className="modal skill-mgr ws-mgr mcp-mgr" onClick={(e) => e.stopPropagation()} data-noopen>
          <div className="detail-head"><div className="dh-title">🔌 MCP 服务</div><span className="muted small">{list ? `${list.length} 个` : ''}</span>
            <div className="spacer" />
            <button className="btn small primary" onClick={() => leave() && setImp(true)}>📥 导入…</button>
            <button className="btn small" onClick={add}>＋ 添加</button>
            <button className="btn small ghost" disabled={!list || !list.length} onClick={() => api.mcpExport(picked.map((x) => x.id)).then((p) => p && app.toast(`已导出（不含密钥）：${p}`, 'info', CAT)).catch(err)}>📤 导出</button>
            <button className="icon-btn" onClick={close}>✕</button></div>
          <div className="skill-body">
            <div className="skill-list">{list && <DataTable id="mcpServers" columns={cols} rows={list} empty="还没有 MCP 服务" onRowClick={(x) => { if (x.id !== cur && leave()) show(x); }} rowClass={(x) => (x.id === cur ? 'row-sel' : '')}
              selectable selected={sel} onSelect={setSel} actions={sel.size > 0 && <><button className="btn small" onClick={() => enable(picked, true)}>使用 开</button><button className="btn small" onClick={() => enable(picked, false)}>使用 关</button><button className="btn small ghost" onClick={() => remove(picked)}>🗑</button></>} />}</div>
            {form ? (
              <div className="skill-edit">
                <div className="row">
                  {s && <div className="seg small"><button className={tab === 'tools' ? 'on' : ''} onClick={() => setTab('tools')}>🧰 工具 {s.tools.length ? `${onTools.size}/${s.tools.length}` : ''}</button><button className={tab === 'set' ? 'on' : ''} onClick={() => setTab('set')}>⚙ 连接</button></div>}
                  {s ? <span className={`tag ${stOf(s)[1]}`}>{stOf(s)[0]}</span> : <span className="tag ok">新建</span>}
                  {s && s.info && s.info.name && <span className="muted small">{s.info.name} {s.info.version}</span>}
                  {dirty && <span className="tag warn">未保存</span>}
                  <div className="spacer" />
                  {s && s.enabled && <button className="btn small" disabled={busy || dirty} onClick={() => test(s.id)}>{busy ? '⏳ 正在连接…' : '🔌 连接测试'}</button>}
                  {s && <button className={`btn small ${s.enabled ? '' : 'primary'}`} disabled={dirty} onClick={() => enable([s], !s.enabled)}>{s.enabled ? '关闭' : '打开'}</button>}
                </div>
                {s && s.missing.length > 0 && <div className="notice warn">还没有填写：{s.missing.join('、')}</div>}
                {s && s.error && <div className="notice danger mcp-err">{s.error}</div>}
                {s && tab === 'tools' ? (
                  <div className="mcp-tools"><DataTable key={s.id} id="mcpTools" sessionKey={`mcpTools.${s.id}`} columns={tcols} rows={s.tools} rowKey={(t) => t.name} empty={s.enabled ? '没有工具' : '打开服务后显示它的工具'} selectable keepHidden selected={onTools} onSelect={setTools} rowClass={(t) => (t.on ? '' : 'tm-off')} /></div>
                ) : (
                  <div className="ws-form">
                    <div className="row"><label>名称</label><input className="input grow" value={form.name} onChange={(e) => F('name', e.target.value)} /><label>类型</label><select className="input" value={form.type} onChange={(e) => F('type', e.target.value)}>{TYPE.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
                    {form.type === 'stdio' ? <>
                      <div className="row"><label>命令</label><input className="input mono grow" placeholder="npx" value={form.command} onChange={(e) => F('command', e.target.value)} /></div>
                      <div className="row mcp-top"><label>参数</label><textarea className="input mono grow" rows={4} placeholder={'每行一个\n-y\n@modelcontextprotocol/server-filesystem'} value={form.args} onChange={(e) => F('args', e.target.value)} /></div>
                      <div className="row"><label>目录</label><input className="input mono grow" placeholder="可选" value={form.cwd} onChange={(e) => F('cwd', e.target.value)} /></div>
                      <div className="row mcp-top"><label>环境变量</label><KvRows rows={form.env} kLabel="名称" onChange={(v) => F('env', v)} /></div>
                    </> : <>
                      <div className="row"><label>地址</label><input className="input mono grow" placeholder="https://example.com/mcp" value={form.url} onChange={(e) => F('url', e.target.value)} /></div>
                      <div className="row mcp-top"><label>请求头</label><KvRows rows={form.headers} kLabel="Authorization" onChange={(v) => F('headers', v)} /></div>
                    </>}
                    <div className="row"><button className="btn primary" disabled={!dirty || !(form.type === 'stdio' ? form.command.trim() : form.url.trim())} onClick={save}>💾 保存</button>
                      {dirty && s && <button className="btn ghost" onClick={() => show(s, 'set')}>放弃修改</button>}
                      <div className="spacer" />{s && <button className="btn ghost" onClick={() => remove([s])}>🗑 删除</button>}</div>
                  </div>
                )}
              </div>
            ) : <div className="empty mcp-empty">{list && !list.length ? <button className="btn primary" onClick={() => setImp(true)}>📥 导入 MCP 服务…</button> : null}</div>}
          </div>
        </div>
      </div>
      {imp && <McpImport onClose={() => setImp(false)} onDone={async (ids) => { setImp(false); const l = await load(); const x = l.find((y) => y.id === ids[0]); if (x) show(x, 'set'); const r = l.filter((y) => ids.includes(y.id) && !y.missing.length); if (r.length) enable(r, true); }} />}
    </>
  );
}

/** 导入：粘贴配置 / 选择文件 / 查找本机其他应用的配置 → 预览勾选 → 导入 */
function McpImport({ onClose, onDone }) {
  const app = useApp();
  const [text, setText] = useState('');
  const [src, setSrc] = useState(null); // { text } | { path }
  const [rows, setRows] = useState([]);
  const [sel, setSel] = useState(new Set());
  const [err, setErr] = useState('');
  const [found, setFound] = useState(null);
  const seq = useRef(0);
  const preview = (x) => {
    const k = ++seq.current; setSrc(x); setErr('');
    if (!x) { setRows([]); return; }
    api.mcpPreview(x).then((l) => { if (k !== seq.current) return; setRows(l); setSel(new Set(l.filter((r) => !r.error && !r.exists).map((r) => r.i))); }).catch((e) => { if (k === seq.current) { setRows([]); setSel(new Set()); setErr(e.message); } });
  };
  useEffect(() => { if (!text.trim()) { if (src && src.text) preview(null); return undefined; } const t = setTimeout(() => preview({ text }), 400); return () => clearTimeout(t); }, [text]);
  const cols = [
    { key: 'name', label: '服务', render: (r) => <b>{r.name}</b> },
    { key: 'typeLabel', label: '类型', className: 'nowrap', render: (r) => r.typeLabel || '' },
    { key: 'target', label: '命令 / 地址', className: 'mono small', render: (r) => (r.error ? <span className="danger">{r.error}</span> : <span className="tm-desc" title={r.target}>{r.target}</span>) },
    { key: 'secrets', label: '密钥', className: 'small', filterValue: (r) => (r.secrets || []).join('、'), render: (r) => (r.secrets || []).join('、') },
    { key: 'exists', label: '', nosort: true, className: 'nowrap', render: (r) => (r.exists ? <span className="tag">已存在</span> : r.missing && r.missing.length ? <span className="tag warn" title={r.missing.join('、')}>需填写</span> : null) },
  ];
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal tm-dlg mcp-imp" onClick={(e) => e.stopPropagation()} data-noopen>
        <div className="detail-head"><div className="dh-title">📥 导入 MCP 服务</div><div className="spacer" /><button className="icon-btn" onClick={onClose}>✕</button></div>
        <div className="tm-body">
          <div className="row">
            <button className="btn" onClick={() => api.mcpPickFile().then((p) => { if (p) { setText(''); preview({ path: p }); } }).catch((e) => setErr(e.message))}>📁 选择文件…</button>
            <button className="btn" onClick={() => api.mcpFind().then(setFound).catch((e) => setErr(e.message))}>🔎 查找本机其他应用的配置</button>
            {found && !found.length && <span className="muted small">没有找到</span>}
            {(found || []).map((f) => <button key={f.path} className={`btn small ${src && src.path === f.path ? 'primary' : ''}`} title={f.path} onClick={() => { setText(''); preview({ path: f.path }); }}>{f.app}（{f.servers.length}）</button>)}
          </div>
          <textarea className="input mono" rows={8} autoFocus value={text} spellCheck={false} placeholder={'粘贴 JSON 配置、一行命令或网址\n{ "mcpServers": { "名称": { "command": "npx", "args": ["-y", "…"] } } }'} onChange={(e) => setText(e.target.value)} />
          {src && src.path && <div className="muted small">📄 {src.path}</div>}
          {err && <div className="notice warn">{err}</div>}
          {rows.length > 0 && <div className="mcp-prev"><DataTable id="mcpPreview" columns={cols} rows={rows} rowKey={(r) => r.i} selectable selectableRow={(r) => !r.error && !r.exists} selected={sel} onSelect={setSel} /></div>}
          <div className="row"><div className="spacer" /><button className="btn ghost" onClick={onClose}>取消</button>
            <button className="btn primary" disabled={!sel.size} onClick={() => api.mcpImport(src, [...sel]).then((r) => { app.toast(`已导入 ${r.ids.length} 个 MCP 服务`, 'info', CAT); onDone(r.ids); }).catch((e) => setErr(e.message))}>{sel.size ? `导入 ${sel.size} 个` : '导入'}</button></div>
        </div>
      </div>
    </div>
  );
}
