import React, { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { fmtSize, fmtTime } from '../../lib/format';
import { useApp } from '../../app/ctx';
import DataTable from '../../ui/DataTable';

/**
 * 🕘 历史记录（v3.42）：以前的工作会话里选择或上传过的文件（模板与参考附件），选中后再次使用。
 * filter(f)：只列出可用的类型；single：只选一个；exclude：已经选了的路径。原文件已移动或删除时用会话中保存的副本。
 */
export default function FileHistory({ title = '🕘 历史记录', id = 'workFileHistory', single = false, filter = null, exclude = new Set(), okLabel = '使用这个文件', onClose, onPick }) {
  const app = useApp();
  const [rows, setRows] = useState(null);
  const [sel, setSel] = useState(new Set());
  useEffect(() => { let on = true; api.workFileHistory().then((l) => { if (on) setRows(l.filter((f) => !filter || filter(f))); }).catch((e) => { if (on) { setRows([]); app.toast(e.message, 'error', { cat: 'LLMWiki 工作' }); } }); return () => { on = false; }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const can = (f) => !f.gone && !exclude.has(f.path);
  const cols = [
    { key: 'name', label: '文件名', render: (f) => <span title={f.path || f.src}>{f.name}{exclude.has(f.path) && <> <span className="tag tiny">已选</span></>}</span> },
    { key: 'uses', label: '用作', className: 'nowrap', filterList: (f) => f.uses, sort: (f) => f.uses.join('、'), filterValue: (f) => f.uses.join('、'), render: (f) => f.uses.map((u) => <span key={u} className="tag tiny">{u}</span>) },
    { key: 'at', label: '上次使用', type: 'date', className: 'small nowrap', render: (f) => fmtTime(f.at) },
    { key: 'run', label: '所在会话', className: 'small', render: (f) => <span className="tm-desc" title={f.run}>{f.run}</span> },
    { key: 'project', label: '项目', className: 'small nowrap' },
    { key: 'count', label: '次数', type: 'number', className: 'nowrap' },
    { key: 'size', label: '大小', type: 'number', className: 'small nowrap', render: (f) => fmtSize(f.size) },
    { key: 'where', label: '来源', className: 'nowrap', render: (f) => <span className={`tag tiny ${f.gone ? 'warn' : ''}`} title={f.path || f.src}>{f.where}</span> },
    { key: 'src', label: '原位置', className: 'muted small', hidden: true },
    { key: 'ops', label: '', nosort: true, nofilter: true, className: 'nowrap', render: (f) => (f.gone ? null : <button className="btn tiny ghost" title="在资源管理器中显示" onClick={(e) => { e.stopPropagation(); api.showItem(f.path); }}>📂</button>) },
  ];
  const picked = (rows || []).filter((f) => sel.has(f.key) && can(f));
  const pickOne = (s) => { if (!single) return setSel(s); const add = [...s].find((x) => !sel.has(x)); return setSel(add ? new Set([add]) : new Set()); };
  const toggle = (f) => { if (!can(f)) return; if (single) { setSel(new Set([f.key])); return; } const n = new Set(sel); if (n.has(f.key)) n.delete(f.key); else n.add(f.key); setSel(n); };
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal drill-modal fh-dlg" onClick={(e) => e.stopPropagation()} data-noopen>
        <div className="detail-head"><div className="dh-title">{title}</div><span className="muted small">{rows ? `${rows.length} 个文件` : '加载中…'}</span><div className="spacer" /><button className="icon-btn" onClick={onClose}>✕</button></div>
        <div className="drill-body">{rows && <DataTable id={id} columns={cols} rows={rows} rowKey={(f) => f.key} selectable selected={sel} onSelect={pickOne} selectableRow={can} onRowClick={toggle} rowClass={(f) => (f.gone ? 'tm-off' : '')} empty="历史会话里还没有用过文件" />}</div>
        <div className="detail-head"><div className="spacer" /><button className="btn" onClick={onClose}>取消</button><button className="btn primary" disabled={!picked.length} onClick={() => onPick(picked)}>{okLabel}{single ? '' : `（${picked.length}）`}</button></div>
      </div>
    </div>
  );
}
