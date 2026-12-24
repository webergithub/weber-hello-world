import React, { useEffect, useState } from 'react';
import { api, on, setBusyTab } from '../../lib/api';
import { fmtSize, fmtTime, KIND_LABEL } from '../../lib/format';
import { useApp } from '../../app/ctx';
import DataTable from '../../ui/DataTable';
import RefreshBar from '../../ui/RefreshBar';
import { usePageData } from '../../lib/usePageData';

/** 列表中“移到回收站”按钮 + 确认框。ids：选中的文件 id；done：完成后回调 */
export function RecycleButton({ ids, done, label = '🗑 移到回收站' }) {
  const [open, setOpen] = useState(false);
  if (!ids.length) return null;
  return (
    <>
      <button className="btn small danger-btn" onClick={() => setOpen(true)}>{label}（{ids.length}）</button>
      {open && <RecycleDialog ids={ids} onClose={(ok) => { setOpen(false); if (ok && done) done(); }} />}
    </>
  );
}

function RecycleDialog({ ids, onClose }) {
  const app = useApp();
  const [moveFile, setMoveFile] = useState(false);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const r = await api.recycleFiles(ids, { moveFile });
      app.toast(`已移到回收站：${r.ok} 个${r.errors.length ? `；失败 ${r.errors.length} 个：${r.errors.join('；')}` : ''}`, r.errors.length ? 'error' : 'info');
      app.bump();
      onClose(true);
    } catch (e) { app.toast(e.message, 'error'); onClose(false); } finally { setBusy(false); }
  };
  return (
    <div className="overlay" onClick={() => onClose(false)}>
      <div className="modal" style={{ width: 'min(560px, 92vw)' }} onClick={(e) => e.stopPropagation()}>
        <div className="detail-head"><div className="dh-title">🗑 移到回收站（{ids.length} 个文档）</div></div>
        <div className="pad">
          <label className="radio-row"><input type="radio" checked={!moveFile} onChange={() => setMoveFile(false)} /> <div><b>仅从资料库移除</b><div className="muted small">原文件保持不动，只把它的解析结果移出资料库与检索；彻底删除时也只清理解析数据。</div></div></label>
          <label className="radio-row"><input type="radio" checked={moveFile} onChange={() => setMoveFile(true)} /> <div><b>连同原文件一起移入回收站</b><div className="muted small">原文件从所在目录移动到本工具的回收站目录，可随时还原到原位置；在回收站中“彻底删除”后才真正删除。</div></div></label>
          <div className="muted small">若移除的是一组重复文件中的“主文件”，其重复副本会自动接替成为主文件，解析结果不丢失。</div>
        </div>
        <div className="detail-head"><div className="spacer" /><button className="btn" onClick={() => onClose(false)}>取消</button><button className="btn primary" disabled={busy} onClick={go}>{busy ? '处理中…' : '移到回收站'}</button></div>
      </div>
    </div>
  );
}

// 回收站（v3.24）：📄 文档（资料库中的文档）+ 🗂 其他内容（任务、搜索历史、问答、工作记录、技能、记录、词条、标签、规则、日志、通知……）；
// 应用中的一切删除都先移到这里，在这里还原或彻底删除
const NO_ROWS = [];
const RB_MEMO = { tab: 'docs' };
export default function RecycleView() {
  const [tab, setTab] = useState(RB_MEMO.tab);
  setBusyTab(tab); // 加载提示只在这个页签显示
  const [counts, setCounts] = useState({ docs: null, other: null });
  return (
    <div className="view">
      <div className="view-head">
        <div className="vh-title">🗑 回收站</div>
        <div className="seg">{[['docs', '📄 文档', counts.docs], ['other', '🗂 其他内容', counts.other]].map(([k, l, n]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => { RB_MEMO.tab = k; setTab(k); }}>{l}{n != null ? `（${n}）` : ''}</button>)}</div>
        <div className="spacer" />
        <RefreshBar />
      </div>
      {tab === 'docs' ? <DocsBin onCount={(n) => setCounts((c) => ({ ...c, docs: n }))} /> : <OtherBin onCount={(n) => setCounts((c) => ({ ...c, other: n }))} />}
    </div>
  );
}

function OtherBin({ onCount }) {
  const app = useApp();
  const pd = usePageData('trash.other', () => api.trashList(), { light: true });
  const rows = pd.data;
  const [sel, setSel] = useState(() => new Set());
  const load = () => pd.reload().then(() => setSel(new Set()));
  useEffect(() => { if (rows) onCount(rows.length); }, [rows]);
  useEffect(() => on('trash', () => load()), []);
  const picked = [...sel];
  const restore = async (ids) => {
    const r = await api.trashRestore(ids);
    app.toast(`已还原 ${r.ok} 项${r.errors.length ? `；失败：${r.errors.join('；')}` : ''}`, r.errors.length ? 'error' : 'info', { cat: '回收站' });
    app.bump(); load();
  };
  const purge = async (ids) => {
    if (!confirm(`彻底删除 ${ids.length} 项？删除后无法恢复。`)) return;
    const r = await api.trashPurge(ids);
    app.toast(`已彻底删除 ${r.ok} 项${r.errors.length ? `；失败：${r.errors.join('；')}` : ''}`, r.errors.length ? 'error' : 'info', { cat: '回收站' });
    load();
  };
  const columns = [
    { key: 'kindLabel', label: '类别', className: 'nowrap' },
    { key: 'title', label: '内容', render: (r) => <span title={r.title}>{r.title}</span> },
    { key: 'detail', label: '说明', className: 'small', render: (r) => <span title={r.detail}>{r.detail}</span> },
    { key: 'files', label: '文件', type: 'number', hidden: true, render: (r) => (r.files ? <span title={r.paths.join('\n')}>{r.files}</span> : '') },
    { key: 'size', label: '大小', type: 'number', render: (r) => fmtSize(r.size), className: 'nowrap' },
    { key: 'at', label: '删除时间', type: 'date', render: (r) => fmtTime(r.at), className: 'small nowrap' },
    { key: 'ops', label: '操作', nosort: true, nofilter: true, className: 'nowrap', render: (r) => <><button className="btn tiny" onClick={() => restore([r.id])}>还原</button><button className="btn tiny" onClick={() => purge([r.id])}>彻底删除</button></> },
  ];
  return (
    <div className="tab-body pad">
      <DataTable id="trash" columns={columns} rows={rows || []} selectable selected={sel} onSelect={setSel} defaultSort={{ k: 'at', d: -1 }} empty={rows ? '回收站是空的' : '加载中…'}
        toolbar={<button className="btn small ghost" disabled={!rows || !rows.length} onClick={() => purge(rows.map((r) => r.id))}>清空</button>}
        actions={picked.length ? <><button className="btn small" onClick={() => restore(picked)}>还原所选</button><button className="btn small danger-btn" onClick={() => purge(picked)}>彻底删除所选</button></> : null} />
    </div>
  );
}

function DocsBin({ onCount }) {
  const app = useApp();
  const pd = usePageData('trash.docs', () => api.recycleList(), { light: true, deps: [app.taskTick] });
  const rows = pd.data || NO_ROWS;
  const [sel, setSel] = useState(() => new Set());
  const load = () => pd.reload().then(() => setSel(new Set()));
  useEffect(() => { if (pd.data) onCount(rows.length); }, [pd.data]);
  const picked = [...sel];
  const restore = async (ids) => {
    const r = await api.restoreRecycled(ids);
    app.toast(`已还原 ${r.ok} 个${r.errors.length ? `；失败：${r.errors.join('；')}` : ''}`, r.errors.length ? 'error' : 'info');
    app.bump(); load();
  };
  const purge = async (ids) => {
    const moved = rows.filter((r) => ids.includes(r.id) && r.moved).length;
    if (!confirm(`彻底删除 ${ids.length} 个文档？${moved ? `\n其中 ${moved} 个回收站中的文件会被永久删除，无法恢复。` : ''}\n（“仅从资料库移除”的文档只清理解析数据，原文件不动）`)) return;
    const r = await api.purgeRecycled(ids);
    app.toast(`已彻底删除 ${r.ok} 个${r.errors.length ? `；失败：${r.errors.join('；')}` : ''}`, r.errors.length ? 'error' : 'info');
    app.bump(); load();
  };
  const columns = [
    { key: 'name', label: '文件名' },
    { key: 'kind', label: '类型', render: (r) => KIND_LABEL[r.kind || 'ppt'] },
    { key: 'orig_path', label: '原位置', className: 'small', render: (r) => <span title={r.orig_path}>{r.orig_path}</span> },
    { key: 'moved', label: '方式', sort: (r) => r.moved, render: (r) => (r.moved ? <span className="tag warn">原文件已移入回收站</span> : <span className="tag">仅移出资料库</span>) },
    { key: 'slide_count', label: '页数', sort: (r) => r.slide_count || 0 },
    { key: 'size', label: '大小', sort: (r) => r.size || 0, render: (r) => fmtSize(r.size), className: 'nowrap' },
    { key: 'at', label: '移入时间', sort: (r) => r.at, render: (r) => fmtTime(r.at), className: 'small nowrap' },
    { key: 'exists', label: '文件状态', sort: (r) => (r.exists ? 1 : 0), render: (r) => (r.exists ? '存在' : <span className="danger">已丢失</span>) },
    { key: 'bin_path', label: '回收站位置', hidden: true, className: 'small' },
    { key: 'ops', label: '操作', nosort: true, className: 'nowrap', render: (r) => <><button className="btn tiny" onClick={() => restore([r.id])}>还原</button><button className="btn tiny" onClick={() => purge([r.id])}>彻底删除</button></> },
  ];
  return (
    <>
      <div className="tab-body pad">
        <DataTable id="recycle" columns={columns} rows={rows} selectable selected={sel} onSelect={setSel} defaultSort={{ k: 'at', d: -1 }} empty={pd.data ? '回收站是空的' : '正在读取…'}
          toolbar={<button className="btn small ghost" disabled={!rows.length} onClick={() => purge(rows.map((r) => r.id))}>清空</button>}
          actions={picked.length ? <><button className="btn small" onClick={() => restore(picked)}>还原所选</button><button className="btn small danger-btn" onClick={() => purge(picked)}>彻底删除所选</button></> : null} />
      </div>
    </>
  );
}
