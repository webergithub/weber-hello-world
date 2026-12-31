import React, { useEffect, useState } from 'react';
import { api, on, quietly } from '../../lib/api';
import { fmtSize, fmtTime } from '../../lib/format';
import { usePageData } from '../../lib/usePageData';
import { useApp } from '../../app/ctx';
import DataTable from '../../ui/DataTable';

// 上传过的文件（v4.8）：以前在 PPT 处理中用过的 PPT，点文件名或“复用”就加入处理，不用重新上传。
export const useUsedFiles = () => {
  const d = usePageData('pptproc.files', () => api.procFilesList(), { light: true });
  useEffect(() => on('pptProc', (x) => { if (!x.tick && x.task) quietly(d.reload); }), []); // eslint-disable-line react-hooks/exhaustive-deps
  return d;
};

/** loaded = 已在处理列表中的路径；onUse(路径数组) */
export default function UsedFiles({ data, loaded, onUse }) {
  const app = useApp(); const [sel, setSel] = useState(() => new Set()); const rows = data.data || [];
  const use = (l) => { const ok = l.filter((f) => f.exists).map((f) => f.path); if (ok.length) onUse(ok); };
  const picked = rows.filter((f) => sel.has(f.path)), ok = picked.filter((f) => f.exists);
  const del = async () => { if (!confirm(`从列表移除 ${picked.length} 个文件？（移到回收站，可还原；原文件不受影响）`)) return; try { await api.procFilesRemove(picked.map((f) => f.path)); setSel(new Set()); data.reload(); } catch (e) { app.toast(e.message, 'error', { cat: 'PPT 处理' }); } };
  const cols = [
    { key: 'name', label: '文件名', render: (f) => <span className={f.exists ? 'link' : 'muted'} title={f.path} onClick={() => use([f])}>{f.name}{!f.exists && '（文件已不存在）'}{loaded.has(f.path) && <span className="tag tiny">已在列表中</span>}</span> },
    { key: 'dir', label: '文件夹', className: 'small muted', render: (f) => <span title={f.dir}>{f.dir}</span> },
    { key: 'slides', label: '页数', type: 'number', sort: (f) => f.slides || 0, render: (f) => f.slides || '' },
    { key: 'size', label: '大小', type: 'number', sort: (f) => f.size || 0, className: 'nowrap', render: (f) => (f.size ? fmtSize(f.size) : '') },
    { key: 'times', label: '处理次数', type: 'number', render: (f) => f.times || '' },
    { key: 'last_at', label: '上次使用', type: 'date', className: 'small nowrap', render: (f) => fmtTime(f.last_at) },
    { key: 'first_at', label: '第一次使用', type: 'date', hidden: true, className: 'small nowrap', render: (f) => fmtTime(f.first_at) },
    { key: 'actions', label: '操作', nosort: true, nofilter: true, className: 'nowrap', render: (f) => <><button className="btn tiny primary" disabled={!f.exists} onClick={() => use([f])}>复用</button><button className="btn tiny ghost" title="在资源管理器中显示" disabled={!f.exists} onClick={() => api.showItem(f.path)}>📂</button><button className="btn tiny" disabled={!f.exists} onClick={() => api.openPath(f.path)}>打开</button></> },
  ];
  return <DataTable id="procFiles" columns={cols} rows={rows} rowKey={(f) => f.path} defaultSort={{ k: 'last_at', d: -1 }} empty="还没有上传过文件" selectable selected={sel} onSelect={setSel}
    actions={<><button className="btn small primary" disabled={!ok.length} onClick={() => { use(ok); setSel(new Set()); }}>复用所选（{ok.length}）</button><button className="btn small" disabled={!picked.length} onClick={del}>从列表移除</button></>} />;
}
