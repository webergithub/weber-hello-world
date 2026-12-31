import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { KIND_LABEL, THEME_LABEL, fmtSize, fmtTime, unitOf } from '../lib/format';
import { usePageData } from '../lib/usePageData';
import { useApp } from '../app/ctx';
import PickDialog from './PickDialog';

const TASK = new Map(); // 会话内记住每个选择窗口上次选的导入任务
const reveal = (f) => <button className="btn tiny ghost" title="在资源管理器中显示" onClick={(e) => { e.stopPropagation(); api.showItem(f.path); }}>📂</button>;

/** 从资料库选择文件：可按导入任务筛选；filter 限定类型，exclude = 已经选了的路径，single = 只选一个 */
export function LibraryPicker({ id, title = '🗂 从资料库选择文件', okLabel = '加入所选', filter = null, exclude = new Set(), single = false, onClose, onPick }) {
  const [files, setFiles] = useState(null);
  const [tasks, setTasks] = useState([]);
  const [taskId, setTaskId] = useState(TASK.get(id) || 'all');
  useEffect(() => {
    api.library({}).then((r) => setFiles((r || []).filter((f) => f.status === 'parsed' && (!filter || filter(f)))));
    api.overview({ tasksOnly: true }).then((d) => setTasks((d && d.tasks) || [])).catch(() => {});
  }, []);
  const rows = useMemo(() => { const t = tasks.find((x) => String(x.id) === String(taskId)); const ids = t && new Set(t.fileIds); return files && files.filter((f) => !ids || ids.has(f.id)); }, [files, tasks, taskId]);
  const columns = [
    { key: 'name', label: '文件名', render: (f) => <span title={f.path}>{f.name}{exclude.has(f.path) ? <span className="tag"> 已选</span> : null}</span> },
    { key: 'kind', label: '类型', sort: (f) => f.kind || 'ppt', render: (f) => KIND_LABEL[f.kind || 'ppt'] },
    { key: 'slide_count', label: '页数', type: 'number', sort: (f) => f.slide_count || 0, render: (f) => `${f.slide_count || 0} ${unitOf(f)}` },
    { key: 'size', label: '大小', type: 'number', sort: (f) => f.size || 0, render: (f) => fmtSize(f.size) },
    { key: 'mtime', label: '修改时间', type: 'date', sort: (f) => f.mtime || 0, filterValue: (f) => f.mtime, className: 'small nowrap', render: (f) => fmtTime(f.mtime) },
    { key: 'dir', label: '目录', className: 'muted small', render: (f) => <span title={f.path}>{f.dir}</span> },
    { key: 'ops', label: '', nosort: true, nofilter: true, className: 'nowrap', render: reveal },
  ];
  return (
    <PickDialog {...{ id, title, okLabel, single, columns, rows, onClose, onPick }} rowKey={(f) => f.id} can={(f) => !exclude.has(f.path)} empty="资料库中没有可选的文件"
      toolbar={<select className="input" value={taskId} onChange={(e) => { TASK.set(id, e.target.value); setTaskId(e.target.value); }}>
        <option value="all">全部导入任务</option>
        {tasks.map((t) => <option key={t.id} value={t.id}>#{t.id} {t.name}（{t.fileIds.length}）</option>)}
      </select>} />
  );
}

/** 从导出篮选择 PPT 页面（打开时全选）；onPick(页面 id 数组) */
export function BasketPicker({ id = 'procBasket', onClose, onPick }) {
  const { basket } = useApp();
  const d = usePageData('basket.slides', () => Promise.all(basket.items.map((x) => api.slideDetail(x).catch(() => null))).then((l) => l.filter(Boolean)), { light: true, deps: [basket.items] });
  const rows = useMemo(() => d.data && d.data.filter((s) => basket.items.includes(s.id) && s.file && (s.file.kind || 'ppt') === 'ppt'), [d.data, basket.items]);
  const group = (s) => { const it = basket.meta.items[s.id]; const g = it && basket.meta.groups.find((x) => x.id === it.g); return g ? g.name : ''; };
  const columns = [
    { key: 'title', label: '页面', render: (s) => s.title || `第 ${s.idx} 页` },
    { key: 'idx', label: '页码', type: 'number' },
    { key: 'theme', label: '底色', filterValue: (s) => THEME_LABEL[s.theme], render: (s) => <span className={`tag theme-${s.theme}`}>{THEME_LABEL[s.theme]}</span> },
    { key: 'file', label: '来源文件', sort: (s) => s.file.name, filterValue: (s) => s.file.name, render: (s) => <span title={s.file.path}>{s.file.name}</span> },
    { key: 'group', label: '归类', sort: group, filterValue: group, render: group },
  ];
  return <PickDialog id={id} title="🧺 从导出篮选择页面" unit="页" columns={columns} rows={rows} rowKey={(s) => s.id} all empty="导出篮中没有 PPT 页面" onClose={onClose} onPick={(l) => onPick(l.map((s) => s.id))} />;
}
