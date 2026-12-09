// Task workspace: every file that belongs to a monitoring task — manifest, generated lists, downloaded documents,
// screenshots, reports — in one folder on disk that survives upgrades / reinstalls ("打开任务工作区" re-imports it).
import React, { useEffect, useMemo, useState } from 'react';
import { GET, POST, fileUrl } from '../api';
import { useApp } from '../store';
import { DataTable, Col } from '../components/DataTable';
import { BackButton, Empty, PageHelp, Stat } from '../components/ui';
import { fmtSize, fmtTime } from '../lib/format';
import { useTopic } from './TopicPages';

type WsFile = { ref: string; rel: string; name: string; folder: string; category: string; size: number; mtime: string; itemId: number | null; itemTitle: string };
const ICON: Record<string, string> = { 文档: '📄', 截图: '🖼', 生成文件: '🧾', 报告: '📰', 数据: '🗃', 任务清单: '📋', 其他: '📁' };

export function WorkspacePage({ topicId }: { topicId: number }) {
  const t = useTopic(topicId); const { go, toast } = useApp();
  const [ws, setWs] = useState<{ path: string; files: WsFile[] } | null>(null);
  const [cat, setCat] = useState('');
  const load = () => GET(`/api/topics/${topicId}/workspace`).then(setWs);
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
      <div className="page-head"><BackButton /><h1>🗂 任务文件夹</h1><span className="sub" title={ws?.path}>{t?.name} · {ws?.path}</span>{!!(t as any)?.ws_linked && <span className="tag t3" title="导入时选择了“在原位置关联”：任务使用原来的文件夹，不在当前数据目录中">🔗 原位置关联</span>}<span className="spacer" />
        <button className="btn" onClick={async () => { await POST(`/api/topics/${topicId}/workspace/refresh`); await load(); toast('success', '已更新任务清单与生成文件', { topicId }); }}>↻ 更新生成文件</button>
        <button className="btn primary" onClick={() => ws && reveal(`ws:${topicId}/topic.json`)}>📂 打开文件夹</button>
      </div>
      <div className="stats" style={{ marginBottom: 10 }}>
        <Stat k="全部文件" v={ws?.files.length ?? '…'} active={!cat} onClick={() => setCat('')} />
        {['文档', '截图', '生成文件', '报告'].map((c) => <Stat key={c} k={`${ICON[c]} ${c}`} v={counts[c] || 0} active={cat === c} onClick={() => setCat(cat === c ? '' : c)} />)}
      </div>
      <DataTable id={`ws-files`} rows={rows} columns={cols} rowKey={(r) => r.ref} defaultSort={{ key: 'mtime', dir: 'desc' }} presetKey={cat}
        onOpen={(r) => window.open(fileUrl(r.ref), '_blank')}
        empty={<Empty icon="🗂" title="任务文件夹还没有文件">建立基线后，下载的文档、生成的监测范围与小结、截图与新动态报告都会放在这里</Empty>} />
      <PageHelp title="任务文件夹" guideAnchor="任务文件夹">
        <ul>
          <li>每个监测任务在数据目录的“任务”文件夹下有一个子文件夹；切换或迁移数据目录（设置 → 数据目录）时随数据一起切换 / 迁移。</li>
          <li><b>topic.json</b> 是任务清单（跟踪词、相关厂商、监测范围）；<b>生成</b> 文件夹里是跟踪词、监测范围与基线小结；<b>文档</b> 里是从网站下载的 PDF / Office 文档（保持原文件名）；<b>截图</b>、<b>报告</b>（每次检查的新动态）也在这里。</li>
          <li>升级或重装后打开原来的数据目录即可看到全部任务；旧版本或别处的任务可在“维护 → 📥 导入历史任务”中导入（复制进当前数据目录，或在原位置关联）。</li>
          <li>单击一行打开文件；📂 在资源管理器中显示；关联内容可跳转到对应的页面 / 文档详情。</li>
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
