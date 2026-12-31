import React, { useState } from 'react';
import DataTable from './DataTable';

/**
 * “从列表里选”的窗口：标题与条数、可搜索 / 筛选 / 多选的列表、取消 / 确定。资料库、导出篮、历史文件的选择都用它。
 * rows：null = 加载中；can(行)：能不能选；single：只选一个；all：打开时全选；onPick(选中的行)。
 */
export default function PickDialog({ id, title, unit = '个文件', rows, columns, rowKey, can = () => true, single = false, all = false, okLabel = '加入所选', empty, toolbar, className = '', rowClass, onClose, onPick }) {
  const [sel, setSel] = useState(all ? null : new Set()); // null = 还没动过，全选
  const list = rows || [];
  const cur = sel || new Set(list.map(rowKey));
  const picked = list.filter((r) => cur.has(rowKey(r)) && can(r));
  const change = (s) => { if (!single) { setSel(new Set(s)); return; } const add = [...s].find((x) => !cur.has(x)); setSel(new Set(add === undefined ? [] : [add])); };
  const click = (r) => { if (!can(r)) return; const k = rowKey(r); const n = new Set(single ? [] : cur); if (!single && n.has(k)) n.delete(k); else n.add(k); setSel(n); };
  return (
    <div className="overlay" onClick={onClose}>
      <div className={`modal drill-modal ${className}`} onClick={(e) => e.stopPropagation()} data-noopen>
        <div className="detail-head"><div className="dh-title">{title}</div><span className="muted small">{rows ? `${list.length} ${unit}` : '加载中…'}</span><div className="spacer" /><button className="icon-btn" onClick={onClose}>✕</button></div>
        <div className="drill-body">{rows && <DataTable id={id} columns={columns} rows={list} rowKey={rowKey} selectable selected={cur} onSelect={change} selectableRow={can} onRowClick={click} rowClass={rowClass} empty={empty} toolbar={toolbar} />}</div>
        <div className="detail-head"><div className="spacer" /><button className="btn" onClick={onClose}>取消</button><button className="btn primary" disabled={!picked.length} onClick={() => onPick(picked)}>{okLabel}{single ? '' : `（${picked.length}）`}</button></div>
      </div>
    </div>
  );
}
