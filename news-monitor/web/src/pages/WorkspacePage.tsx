// Task workspace: every file that belongs to a monitoring task — manifest, generated lists, downloaded documents,
// screenshots, reports — in one folder on disk that survives upgrades / reinstalls ("打开任务工作区" re-imports it).
import React, { useEffect, useMemo, useState } from 'react';
import { GET, POST, fileUrl } from '../api';
import { useApp } from '../store';
import { DataTable, Col } from '../components/DataTable';
import { BackButton, Empty, Modal, PageHelp, Stat } from '../components/ui';
import { fmtSize, fmtTime } from '../lib/format';
import { useTopic } from './TopicPages';

type WsFile = { ref: string; rel: string; name: string; folder: string; category: string; size: number; mtime: string; itemId: number | null; itemTitle: string };
const ICON: Record<string, string> = { 文档: '📄', 截图: '🖼', 生成文件: '🧾', 报告: '📰', 数据: '🗃', 任务清单: '📋', 说明: '📖', 其他: '📁' };
type Lock = { mine: boolean; stale: boolean; host: string; user: string; pid: number; heartbeat: string };
type Space = { dir: string; taskFile: string | null; uid: string; format: number | null; appVersion: string | null; savedAt: string | null; linked: boolean; size: number; files: number; lock: Lock | null; conflict: Lock | null };
type Check = { ok: boolean; problems: string[]; missing: { rel: string; itemId: number; title: string }[]; orphans: { rel: string; size: number; syncable: boolean }[] };
type Snap = { file: string; savedAt: string | null; name: string; terms: number; vendors: number; sources: number; folders: number };

function CheckDialog({ topicId, onClose }: { topicId: number; onClose: () => void }) {
  const { toast, refreshTopics } = useApp();
  const [c, setC] = useState<Check | null>(null); const [busy, setBusy] = useState(false);
  const [opt, setOpt] = useState({ rebuild: true, dropMissing: false, sync: true });
  useEffect(() => { GET<Check>(`/api/topics/${topicId}/space/check`).then(setC); }, [topicId]);
  const fix = async () => {
    setBusy(true);
    try { const r = await POST<{ rebuilt: boolean; dropped: number; synced: number; check: Check }>(`/api/topics/${topicId}/space/repair`, opt); setC(r.check); refreshTopics();
      toast('success', `已修复：${[r.rebuilt ? '重建任务清单与数据文件' : '', r.dropped ? `清除 ${r.dropped} 个失效引用` : '', r.synced ? `收录 ${r.synced} 个文档` : ''].filter(Boolean).join('，') || '无需修复'}`, { topicId, category: '任务空间' });
    } finally { setBusy(false); }
  };
  const syncable = c?.orphans.filter((o) => o.syncable) || [];
  return (
    <Modal title="🩺 检查与修复任务空间" onClose={onClose} foot={<><button className="btn" onClick={onClose}>关闭</button><button className="btn primary" disabled={!c || busy} onClick={fix}>{busy ? '修复中…' : '修复所选'}</button></>}>
      {!c ? <div className="muted">正在检查…</div> : <>
        <div className={c.ok ? 'imp-assoc' : 'imp-warn'} style={{ marginBottom: 8 }}>{c.ok ? '✅ 任务空间完好' : `发现 ${c.problems.length + (syncable.length ? 1 : 0)} 项需要处理`}</div>
        {c.problems.map((p) => <div key={p} className="small">• {p}</div>)}
        {c.missing.length > 0 && <details style={{ marginTop: 6 }}><summary className="small">已不在任务空间中的文件（{c.missing.length}）</summary>{c.missing.slice(0, 200).map((m) => <div key={m.rel} className="small muted path-wrap">{m.rel} — {m.title}</div>)}</details>}
        {c.orphans.length > 0 && <details style={{ marginTop: 6 }} open={syncable.length > 0}><summary className="small">没有被任何内容引用的文件（{c.orphans.length}，其中 {syncable.length} 个可收录）</summary>{c.orphans.slice(0, 200).map((o) => <div key={o.rel} className="small path-wrap">{o.syncable ? '➕' : '·'} {o.rel} <span className="muted">{fmtSize(o.size)}</span></div>)}</details>}
        <div className="imp-mode" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 6 }}>
          <label className="check small"><input type="checkbox" checked={opt.rebuild} onChange={(e) => setOpt({ ...opt, rebuild: e.target.checked })} />重建任务空间文件、任务清单、数据文件与生成文件</label>
          <label className="check small"><input type="checkbox" checked={opt.sync} onChange={(e) => setOpt({ ...opt, sync: e.target.checked })} />同步文件夹：把放进“文档/&lt;来源&gt;/”的文件收录为该来源的文档（{syncable.length} 个）</label>
          <label className="check small"><input type="checkbox" checked={opt.dropMissing} onChange={(e) => setOpt({ ...opt, dropMissing: e.target.checked })} />清除失效引用：已不在任务空间中的文件不再显示链接（{c.missing.length} 个）</label>
        </div>
      </>}
    </Modal>
  );
}

function SnapshotDialog({ topicId, onClose }: { topicId: number; onClose: () => void }) {
  const { confirm, toast, refreshTopics } = useApp();
  const [list, setList] = useState<Snap[] | null>(null);
  const load = () => GET<Snap[]>(`/api/topics/${topicId}/space/snapshots`).then(setList);
  useEffect(() => { load(); }, [topicId]); // eslint-disable-line
  const restore = async (s: Snap) => {
    if (!(await confirm(`把任务清单恢复到 ${s.savedAt ? fmtTime(s.savedAt) : s.file} 的状态？\n跟踪词 ${s.terms} 个、相关厂商 ${s.vendors} 个、监测源 ${s.sources} 个。\n快照之后新增的跟踪词 / 监测源会移入回收站；已采集的内容不受影响。当前状态会先保存为快照，可再次恢复。`, { ok: '恢复' }))) return;
    const r = await POST<{ terms: number; sources: number; removed: number }>(`/api/topics/${topicId}/space/restore`, { file: s.file });
    toast('success', `已恢复快照：跟踪词 / 厂商 ${r.terms}，监测源 ${r.sources}，移入回收站 ${r.removed}`, { topicId, category: '任务空间' });
    refreshTopics(); load();
  };
  return (
    <Modal title="🕘 历史快照" onClose={onClose} foot={<button className="btn" onClick={onClose}>关闭</button>}>
      <div className="muted small" style={{ marginBottom: 8 }}>任务清单（跟踪词、相关厂商、监测范围、收藏文件夹）每次变化时，上一个版本会保存在任务空间的 .history 文件夹中（最近 30 个）。</div>
      {!list ? <div className="muted">正在读取…</div> : !list.length ? <div className="muted">还没有快照：修改跟踪词或监测范围后会自动生成。</div> : list.map((s) => (
        <div key={s.file} className="dir-row">
          <div className="grow"><b>{s.savedAt ? fmtTime(s.savedAt) : s.file}</b> <span className="muted small">{s.name}</span>
            <div className="muted small">跟踪词 {s.terms} · 相关厂商 {s.vendors} · 监测源 {s.sources} · 收藏文件夹 {s.folders}</div></div>
          <button className="btn xs" onClick={() => restore(s)}>恢复</button>
        </div>
      ))}
    </Modal>
  );
}

export function WorkspacePage({ topicId }: { topicId: number }) {
  const t = useTopic(topicId); const { go, toast } = useApp();
  const [ws, setWs] = useState<{ path: string; files: WsFile[] } | null>(null);
  const [cat, setCat] = useState('');
  const [space, setSpace] = useState<Space | null>(null); const [dlg, setDlg] = useState('');
  const load = () => GET(`/api/topics/${topicId}/workspace`).then(setWs);
  const loadSpace = () => GET<Space>(`/api/topics/${topicId}/space`).then(setSpace).catch(() => {});
  useEffect(() => { loadSpace(); }, [topicId]); // eslint-disable-line
  useEffect(() => { load(); }, [topicId, t?.update_count, t?.baseline_count]); // eslint-disable-line
  const counts = useMemo(() => { const m: Record<string, number> = {}; for (const f of ws?.files || []) m[f.category] = (m[f.category] || 0) + 1; return m; }, [ws]);
  const reveal = (ref: string) => POST('/api/reveal', { path: ref });
  const cols: Col<WsFile>[] = [
    { key: 'name', title: '文件', width: 260, render: (r) => <span className="cell-clip" style={{ display: 'block' }} title={r.rel}>{ICON[r.category] || '📁'} {r.name}</span> },
    { key: 'category', title: '类别', width: 90 },
    { key: 'folder', title: '文件夹', width: 180, render: (r) => <span className="cell-clip small muted" style={{ display: 'block' }}>{r.folder}</span> },
    { key: 'size', title: '大小', width: 90, type: 'number', render: (r) => fmtSize(r.size) },
    { key: 'mtime', title: '修改时间', width: 140, type: 'date', render: (r) => fmtTime(r.mtime) },
    { key: 'itemTitle', title: '关联内容', width: 220, render: (r) => (r.itemId ? <a className="cell-clip" style={{ display: 'block' }} onClick={(e) => { e.stopPropagation(); go({ name: 'item', topicId, params: { id: r.itemId } }, { remember: true }); }}>{r.itemTitle}</a> : null) },
    { key: 'act', title: '操作', width: 120, noSort: true, noFilter: true, render: (r) => <span className="row" style={{ gap: 4 }}>
      <a className="btn xs" href={fileUrl(r.ref)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>打开</a>
      <button className="btn xs" title="在资源管理器中显示" onClick={(e) => { e.stopPropagation(); reveal(r.ref); }}>📂</button>
    </span> },
  ];
  const rows = (ws?.files || []).filter((f) => !cat || f.category === cat);
  return (
    <div className="page fill">
      <div className="page-head"><BackButton /><h1>🗂 任务空间</h1><span className="sub">{t?.name}</span><span className="spacer" />
        <button className="btn" title="重新写出任务清单、数据文件与生成文件" onClick={async () => { await POST(`/api/topics/${topicId}/workspace/refresh`); await load(); loadSpace(); toast('success', '已同步任务空间（任务清单、数据文件与生成文件）', { topicId }); }}>↻ 同步</button>
        <button className="btn" onClick={() => setDlg('check')}>🩺 检查与修复</button>
        <button className="btn" onClick={() => setDlg('snap')}>🕘 历史快照</button>
        <a className="btn" href={`/api/topics/${topicId}/space/pack`} download title="把整个任务空间打包成一个 .nmpack 文件，用于分享或备份">📦 打包导出</a>
        <button className="btn primary" onClick={() => ws && reveal(`ws:${topicId}/topic.json`)}>📂 打开文件夹</button>
      </div>
      {space && (
        <div className="card space-info">
          <div className="si-main">
            <div className="si-file">📘 <b>{space.taskFile ? space.taskFile.split(/[\\/]/).pop() : '（尚未生成任务空间文件）'}</b>
              {space.taskFile && <button className="btn xs" title="在资源管理器中显示" onClick={() => POST('/api/reveal', { path: `ws:${topicId}/${space.taskFile!.split(/[\\/]/).pop()}` })}>📂</button>}
              <span className="muted small">双击可在本应用中打开这个任务</span></div>
            <div className="small muted path-wrap" title="任务空间所在文件夹">{space.dir}</div>
          </div>
          <div className="kv small si-kv">
            <span>位置</span><b>{space.linked ? '🔗 原位置关联（不在数据目录中）' : '数据目录 / 任务'}</b>
            <span>格式</span><b>format {space.format ?? '—'}{space.appVersion ? ` · v${space.appVersion}` : ''}{space.savedAt ? ` · ${fmtTime(space.savedAt)} 同步` : ''}</b>
            <span>任务 ID</span><b title={space.uid}>{space.uid?.slice(0, 8)}…</b>
            <span>大小</span><b>{fmtSize(space.size)} · {space.files} 个文件</b>
            <span>使用状态</span><b>{space.conflict || (space.lock && !space.lock.mine && !space.lock.stale) ? <span className="imp-warn">⚠ 另一个程序正在使用：{(space.conflict || space.lock)!.user}@{(space.conflict || space.lock)!.host}</span> : space.lock?.mine ? '本程序使用中（已加锁）' : '未加锁'}</b>
          </div>
        </div>
      )}
      {dlg === 'check' && <CheckDialog topicId={topicId} onClose={() => { setDlg(''); load(); loadSpace(); }} />}
      {dlg === 'snap' && <SnapshotDialog topicId={topicId} onClose={() => { setDlg(''); load(); loadSpace(); }} />}
      <div className="stats" style={{ marginBottom: 10 }}>
        <Stat k="全部文件" v={ws?.files.length ?? '…'} active={!cat} onClick={() => setCat('')} />
        {['文档', '截图', '生成文件', '报告'].map((c) => <Stat key={c} k={`${ICON[c]} ${c}`} v={counts[c] || 0} active={cat === c} onClick={() => setCat(cat === c ? '' : c)} />)}
      </div>
      <DataTable id={`ws-files`} rows={rows} columns={cols} rowKey={(r) => r.ref} defaultSort={{ key: 'mtime', dir: 'desc' }} presetKey={cat}
        onOpen={(r) => window.open(fileUrl(r.ref), '_blank')}
        empty={<Empty icon="🗂" title="任务文件夹还没有文件">建立基线后，下载的文档、生成的监测范围与小结、截图与新动态报告都会放在这里</Empty>} />
      <PageHelp title="任务空间" guideAnchor="任务空间">
        <ul>
          <li>每个任务一个<b>任务空间</b>（文件夹），位于数据目录的“任务”下（或导入时选择的原位置）。<b>&lt;任务名&gt;.nmtask</b> 是任务空间文件：双击即可在本应用中打开这个任务（需先在“设置 → 数据目录”中关联文件类型）。</li>
          <li>任务空间本身就能完整还原任务：任务清单 topic.json，数据/ 下的全部采集内容（含 AI 识别）、网站结构图、每日要闻和运行记录，以及文档、截图、生成文件、报告；README.md 说明目录结构。</li>
          <li><b>↻ 同步</b>重新写出这些文件；<b>🩺 检查与修复</b>找出丢失的文件和没被引用的文件，可把自己放进“文档/&lt;来源&gt;/”的文件收录为文档；<b>🕘 历史快照</b>恢复以前的跟踪词与监测范围；<b>📦 打包导出</b>生成一个 .nmpack 文件，用于分享或备份（“导入历史任务”可直接导入）。</li>
          <li>应用使用任务空间时会写入 .nmtask.lock；另一台电脑或另一个副本同时打开同一任务空间时会提示。</li>
        </ul>
      </PageHelp>
    </div>
  );
}

/** “导入任务文件夹…”: pick a task folder (desktop: folder dialog; browser: type the path); it is copied into the data directory. */
export async function openWorkspaceFlow(go: (v: any, o?: any) => void, toast: (l: string, m: string, o?: any) => void, ask: (msg: string) => Promise<string | null>, refreshTopics: () => void) {
  let dir: string | null = null;
  if (window.desktop) { const d = await window.desktop.pickDir(); dir = d?.path || null; } else dir = await ask('任务文件夹的完整路径（里面有 topic.json）');
  if (!dir) return;
  try {
    const r = await POST<{ topicId: number; existed: boolean }>('/api/workspaces/import', { dir });
    refreshTopics();
    toast('success', r.existed ? '该任务已在列表中' : '已导入任务（跟踪词、监测范围、采集记录与文件已复制到数据目录）', { category: '任务文件夹', topicId: r.topicId, target: { view: 'topic', topicId: r.topicId } });
    go({ name: 'topic', topicId: r.topicId });
  } catch (e: any) { toast('warn', e.message, { category: '任务文件夹' }); }
}
