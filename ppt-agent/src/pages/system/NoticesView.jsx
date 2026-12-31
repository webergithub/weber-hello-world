import React, { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { fmtTime } from '../../lib/format';
import { useApp } from '../../app/ctx';
import DataTable from '../../ui/DataTable';
import RefreshBar from '../../ui/RefreshBar';
import { usePageRefresh } from '../../lib/usePageData';
import { readJson } from '../../lib/store';

const KIND = { info: ['通知', 'ok'], error: ['错误', 'warn'] };
const LINK_LABEL = { task: '查看任务', tmonitor: '解析动态', search: '查看搜索结果', open: '打开文件', reveal: '打开位置', view: '前往' };

/** 维护 → 通知管理：所有历史通知（解析任务完成、搜索完成、导出完成、错误等），点击可跳转到对应界面 */
export default function NoticesView() {
  const app = useApp();
  const { notices, setNotices } = app;
  const [sel, setSel] = useState(() => new Set());
  usePageRefresh(() => setNotices(readJson('ppta.notices', [])));
  // 打开本页时记下哪些是未读（本次仍高亮显示），并全部标为已读
  const unreadAtOpen = useRef(new Set(notices.filter((n) => !n.read).map((n) => n.id)));
  useEffect(() => { if (notices.some((n) => !n.read)) setNotices((list) => list.map((n) => (n.read ? n : { ...n, read: true }))); }, []);
  const go = (n) => { if (n.link) app.openLink(n.link); };
  // v3.24：删除的通知先移到回收站（可还原）
  const trash = (items) => { if (items.length) api.trashPut('notices', items.length === 1 ? `通知：${String(items[0].msg).slice(0, 60)}` : `${items.length} 条通知`, { items }).then(() => app.toast(`已移到回收站：${items.length} 条通知`, 'info', { cat: '回收站', label: '打开回收站', link: { type: 'view', view: { type: 'recycle' } } })).catch(() => {}); };
  const cols = [
    { key: 'at', label: '时间', type: 'date', sort: (n) => n.at, filterValue: (n) => n.at, className: 'small nowrap', render: (n) => fmtTime(n.at) },
    { key: 'cat', label: '类型', className: 'nowrap', render: (n) => <span className="tag">{n.cat || '其他'}</span> },
    { key: 'kind', label: '级别', sort: (n) => n.kind, filterValue: (n) => (KIND[n.kind] || KIND.info)[0], className: 'nowrap', render: (n) => <span className={`tag ${(KIND[n.kind] || KIND.info)[1]}`}>{(KIND[n.kind] || KIND.info)[0]}</span> },
    { key: 'msg', label: '内容', render: (n) => (n.link ? <span className="link" onClick={() => go(n)}>{n.msg}</span> : n.msg) },
    { key: 'ops', label: '操作', nosort: true, nofilter: true, className: 'nowrap', render: (n) => <>{n.link && <button className="btn tiny primary" onClick={() => go(n)}>{n.label || LINK_LABEL[n.link.type] || '前往'}</button>}<button className="btn tiny ghost" onClick={() => setNotices((l) => l.filter((x) => x.id !== n.id))}>删除</button></> },
  ];
  return (
    <div className="view">
      <div className="view-head">
        <div className="vh-title">🔔 通知管理 <span className="muted small">{notices.length} 条</span></div>
        <div className="spacer" />
        <button className="btn" disabled={!sel.size} onClick={() => { trash(notices.filter((x) => sel.has(x.id))); setNotices((l) => l.filter((x) => !sel.has(x.id))); setSel(new Set()); }}>🗑 删除所选（{sel.size}）</button>
        <RefreshBar />
        <button className="btn ghost" disabled={!notices.length} onClick={() => { trash(notices); setNotices([]); setSel(new Set()); }}>清空通知</button>
      </div>
      <div className="tab-body pad flex-col">
        <DataTable id="notices" columns={cols} rows={notices} rowKey={(n) => n.id} defaultSort={{ k: 'at', d: -1 }} empty="还没有通知"
          rowClass={(n) => (unreadAtOpen.current.has(n.id) ? 'row-unread' : '')} selectable selected={sel} onSelect={setSel} />
      </div>
    </div>
  );
}
