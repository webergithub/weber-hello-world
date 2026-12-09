// Two import pages for earlier versions:
//   导入历史设置 — the settings file of an older version (or an old database's settings), by group
//   导入历史任务 — a task's folder (topic.json) together with the records its old data directory holds about it
//                  (all collected items, structure map, AI judgements, folders); copied in, or linked in place
import React, { useEffect, useRef, useState } from 'react';
import { GET, POST } from '../api';
import { useApp } from '../store';
import { BackButton, Empty, PageHelp } from '../components/ui';
import { fmtTime } from '../lib/format';

type Kind = 'settings' | 'tasks';
type Cand = { path: string; label: string; settings: number; tasks: number; taskNames: string[]; modified: string | null };
type Group = { key: string; label: string; summary: string; warn?: string };
type Assoc = { folder: string | null; files: number; dataDir: string | null; updates?: number; judged?: number; sitePages?: number; folderItems?: number; legacyFiles?: number };
type Task = { key: string; name: string; created_at?: string; version?: string; exists: boolean; counts: { terms: number; sources: number; items: number }; assoc?: Assoc; linkable?: boolean };
type Inspect = { path: string; settingsFile: string | null; dataDir: string | null; focusFolder: string | null; settings: Group[]; tasks: Task[]; warnings: string[] };
type Missing = { key: string; label: string; how: 'wizard' | 'sources' };
type Result = { settings: { done: string[]; warnings: string[] }; warnings: string[]; tasks: { key: string; name?: string; topicId?: number; terms?: number; sources?: number; items?: number; files?: number; sitePages?: number; folderItems?: number; missingFiles?: number; linked?: string; missing?: Missing[]; skipped?: string; error?: string }[] };
const last = (p: string, n = 2) => p.split(/[\\/]/).slice(-n).join('\\');

export function ImportPage({ kind }: { kind: Kind }) {
  const { go, toast, prompt, refreshTopics, refresh, refreshFolders } = useApp();
  const [cands, setCands] = useState<Cand[] | null>(null);
  const [ins, setIns] = useState<Inspect | null>(null);
  const [selS, setSelS] = useState<Set<string>>(new Set());
  const [selT, setSelT] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<'copy' | 'link'>('copy');
  const [res, setRes] = useState<Result | null>(null);
  const [busy, setBusy] = useState('');
  useEffect(() => { setIns(null); setRes(null); setCands(null); GET<Cand[]>(`/api/import/candidates?kind=${kind}`).then(setCands).catch(() => setCands([])); }, [kind]);

  const open = async (p: string | null | undefined) => {
    if (!p) return; setBusy('inspect'); setRes(null);
    try {
      const r = await POST<Inspect>('/api/import/inspect', { path: p, kind });
      setIns(r); setSelS(new Set(r.settings.map((g) => g.key))); setSelT(new Set(r.tasks.filter((t) => !t.exists).map((t) => t.key)));
    } catch (e: any) { toast('warn', e.message, { category: '导入' }); } finally { setBusy(''); }
  };
  const ask = (title: string, msg: string) => (window.desktop ? window.desktop.pickDir(title).then((d) => d?.path) : prompt(msg));
  const pickFile = async (title: string, filters: { name: string; extensions: string[] }[], msg: string) => open(window.desktop ? (await window.desktop.pickFile({ title, filters }))?.path : await prompt(msg));
  const doImport = async () => {
    if (!ins) return; setBusy('run');
    try {
      const r = await POST<Result>('/api/import/run', { path: ins.path, settings: kind === 'settings' ? [...selS] : [], tasks: kind === 'tasks' ? [...selT] : [], mode });
      setRes(r); await refreshTopics(); await refresh(); await refreshFolders();
      const n = r.tasks.filter((t) => t.topicId).length;
      toast('success', kind === 'settings' ? `已导入设置：${r.settings.done.join('、') || '无'}` : `已导入 ${n} 个任务${mode === 'link' ? '（原位置关联）' : ''}`, { category: '导入' });
      const again = await POST<Inspect>('/api/import/inspect', { path: ins.path, kind }).catch(() => null); if (again) setIns(again);
      setSelT(new Set());
    } catch (e: any) { toast('error', e.message, { category: '导入' }); } finally { setBusy(''); }
  };
  const packInput = useRef<HTMLInputElement>(null);
  /** .nmtask → preview like a folder; .nmpack → import the packed task (a copy) */
  const openSpaceFile = async () => {
    if (!window.desktop) { packInput.current?.click(); return; }
    const f = (await window.desktop.pickFile({ title: '选择任务空间文件（.nmtask）或任务包（.nmpack）', filters: [{ name: '任务空间 / 任务包', extensions: ['nmtask', 'nmpack'] }] }))?.path;
    if (!f) return;
    if (/\.nmpack$/i.test(f)) { setBusy('run'); try { const r = await POST<{ topicId: number; how: string }>('/api/workspaces/open', { path: f }); await refreshTopics(); toast('success', r.how === 'existed' || r.how === 'same' ? '这个任务已在列表中' : '已从任务包导入任务', { category: '导入', target: { view: 'topic', topicId: r.topicId } }); go({ name: 'topic', topicId: r.topicId }); } catch (e: any) { toast('warn', e.message); } finally { setBusy(''); } }
    else open(f);
  };
  const uploadPack = async (file: File) => {
    setBusy('run');
    try { const r = await fetch('/api/workspaces/unpack', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file }).then(async (x) => { const j = await x.json(); if (!x.ok) throw new Error(j.error); return j; });
      await refreshTopics(); toast('success', r.existed ? '这个任务已在列表中' : '已从任务包导入任务', { category: '导入' }); go({ name: 'topic', topicId: r.topicId });
    } catch (e: any) { toast('warn', e.message); } finally { setBusy(''); if (packInput.current) packInput.current.value = ''; }
  };
  const tog = (set: Set<string>, k: string, f: (s: Set<string>) => void) => { const n = new Set(set); if (n.has(k)) n.delete(k); else n.add(k); f(n); };
  const chosen = ins ? ins.tasks.filter((t) => selT.has(t.key)) : [];
  const linkOk = chosen.length > 0 && chosen.every((t) => t.linkable);
  const nothing = kind === 'settings' ? !selS.size : !selT.size;
  const isS = kind === 'settings';

  return (
    <div className="page">
      <div className="page-head"><BackButton /><h1>{isS ? '⚙ 导入历史设置' : '📥 导入历史任务'}</h1>
        <span className="sub">{isS ? '读取旧版本的设置文件，按分组选择要沿用的设置' : '导入一个历史任务的任务文件夹，并关联它在旧数据目录中的数据'}</span><span className="spacer" />
        {isS ? <>
          <button className="btn" disabled={!!busy} onClick={async () => open(await ask('选择旧版本的应用文件夹或数据目录', '旧版本应用文件夹或数据目录的完整路径'))}>📁 选择文件夹…</button>
          <button className="btn primary" disabled={!!busy} onClick={() => pickFile('选择旧版本的设置文件', [{ name: '设置文件 / 数据库', extensions: ['json', 'db'] }], '设置文件（NewsMonitor.settings.json）或旧数据库（monitor.db）的完整路径')}>📄 选择设置文件…</button>
        </> : <>
          <button className="btn" disabled={!!busy} onClick={async () => open(await ask('选择旧版本的数据目录（导入其中的全部任务）', '旧数据目录（含 monitor.db）的完整路径'))}>🗄 选择旧数据目录…</button>
          <button className="btn" disabled={!!busy} onClick={() => openSpaceFile()}>📘 选择任务空间文件 / 任务包…</button>
          <button className="btn primary" disabled={!!busy} onClick={async () => open(await ask('选择历史任务的任务文件夹（含 topic.json）', '任务文件夹（含 topic.json）的完整路径'))}>📂 选择任务文件夹…</button>
          <input ref={packInput} type="file" hidden accept=".nmpack" onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadPack(f); }} />
        </>}
      </div>

      <div className="card">
        <div className="section-rule" style={{ marginTop: 0 }}>在本机找到的旧版本{isS ? '设置' : '任务'}</div>
        {cands === null ? <div className="muted small">正在查找…</div> : !cands.length ? (
          <div className="muted small">{isS ? '没有自动找到旧版本的设置。可选择旧版本的设置文件（NewsMonitor.settings.json），或旧版本的应用文件夹 / 数据目录。' : '没有自动找到旧版本的任务。可选择任务文件夹（含 topic.json），或旧版本的数据目录（含 monitor.db）。'}</div>
        ) : cands.map((c) => (
          <div key={c.path} className={`imp-cand ${ins?.path === c.path ? 'on' : ''}`} onClick={() => open(c.path)}>
            <div className="grow" style={{ minWidth: 0 }}>
              <div><b>{c.label}</b>{c.modified && <span className="muted small">　最后使用 {fmtTime(c.modified)}</span>}</div>
              <div className="muted small path-wrap">{c.path}</div>
              <div className="small" style={{ marginTop: 2 }}>{isS ? `${c.settings} 组设置` : `${c.tasks} 个可导入的任务${c.taskNames.length ? `：${c.taskNames.join('、')}${c.tasks > c.taskNames.length ? '…' : ''}` : ''}`}</div>
            </div>
            <button className="btn sm" disabled={!!busy}>查看</button>
          </div>
        ))}
      </div>

      {ins && (
        <div className="card" style={{ marginTop: 12 }}>
          <div className="section-rule" style={{ marginTop: 0 }}>{isS ? '可导入的设置' : '可导入的任务'}<span className="r muted small path-wrap" style={{ maxWidth: '60%' }}>{ins.path}</span></div>
          {ins.warnings.map((w) => <div key={w} className="imp-warn">⚠ {w}</div>)}
          {isS ? (<>
            {ins.settingsFile && <div className="muted small" style={{ marginBottom: 4 }}>来自 {ins.settingsFile}</div>}
            {ins.settings.map((g) => (
              <label key={g.key} className="imp-row">
                <input type="checkbox" checked={selS.has(g.key)} onChange={() => tog(selS, g.key, setSelS)} />
                <div className="grow"><b>{g.label}</b><div className="muted small">{g.summary}</div>{g.warn && <div className="imp-warn small">⚠ {g.warn}</div>}</div>
              </label>
            ))}
          </>) : (<>
            {ins.focusFolder && ins.dataDir && <div className="imp-assoc">🔗 已关联到任务文件夹原来所属的数据目录 <b className="path-wrap">{ins.dataDir}</b>：采集记录、网站结构图、AI 识别结果和收藏会一起导入</div>}
            {ins.tasks.map((t) => (
              <label key={t.key} className={`imp-row ${t.exists ? 'dim' : ''}`}>
                <input type="checkbox" disabled={t.exists} checked={selT.has(t.key)} onChange={() => tog(selT, t.key, setSelT)} />
                <div className="grow" style={{ minWidth: 0 }}><b>{t.name}</b>{t.exists && <span className="tag t2" style={{ marginLeft: 6 }}>已存在</span>}
                  <div className="muted small">{t.counts.terms} 个跟踪词 · {t.counts.sources} 个监测源 · {t.counts.items} 条采集内容{t.created_at ? ` · 创建于 ${fmtTime(t.created_at)}` : ''}{t.version ? ` · v${t.version}` : ''}</div>
                  {t.assoc && <div className="small imp-assoc-line">
                    {t.assoc.folder ? <span title={t.assoc.folder}>📂 任务文件夹 {last(t.assoc.folder)}（{t.assoc.files} 个文件）</span> : <span className="muted">无任务文件夹（旧版本），文件从数据目录复制</span>}
                    {t.assoc.dataDir && <span title={t.assoc.dataDir}>🗄 数据目录 {last(t.assoc.dataDir)}</span>}
                    {!!t.assoc.updates && <span>新动态 {t.assoc.updates}</span>}{!!t.assoc.judged && <span>AI 识别 {t.assoc.judged}</span>}
                    {!!t.assoc.sitePages && <span>结构图 {t.assoc.sitePages} 页</span>}{!!t.assoc.folderItems && <span>收藏 {t.assoc.folderItems}</span>}
                  </div>}
                </div>
              </label>
            ))}
            {ins.tasks.length > 1 && <div className="row" style={{ gap: 6, marginTop: 6 }}><button className="btn xs" onClick={() => setSelT(new Set(ins.tasks.filter((t) => !t.exists).map((t) => t.key)))}>全选</button><button className="btn xs" onClick={() => setSelT(new Set())}>全不选</button></div>}
            <div className="imp-mode">
              <span className="muted small">任务文件夹</span>
              <label className="check small"><input type="radio" checked={mode === 'copy'} onChange={() => setMode('copy')} />复制到当前数据目录（推荐；原文件不动）</label>
              <label className="check small" title={linkOk ? '' : '所选任务没有任务文件夹，或含旧版本放在数据目录中的文件，只能复制'}><input type="radio" disabled={!linkOk} checked={mode === 'link'} onChange={() => setMode('link')} />在原位置关联（不复制；继续使用原来的文件夹，之后的新文件也写在那里）</label>
            </div>
          </>)}
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
            <span className="muted small">{isS ? '只覆盖勾选的分组，其余设置保持不变' : '同一任务不会重复导入'}</span>
            <button className="btn primary" disabled={nothing || !!busy} onClick={doImport}>{busy === 'run' ? '正在导入…' : isS ? `导入所选设置（${selS.size} 组）` : `导入所选任务（${selT.size} 个）`}</button>
          </div>
        </div>
      )}

      {res && (
        <div className="card" style={{ marginTop: 12 }}>
          <div className="section-rule" style={{ marginTop: 0 }}>导入结果</div>
          {res.settings.done.length > 0 && <div>✅ 设置：{res.settings.done.join('、')}</div>}
          {res.settings.warnings.map((w) => <div key={w} className="imp-warn">⚠ {w} <a onClick={() => go({ name: 'model' })}>去“模型连接” ›</a></div>)}
          {res.warnings.map((w) => <div key={w} className="imp-warn">⚠ {w}</div>)}
          {res.tasks.map((t) => (
            <div key={t.key} className="imp-res">
              {t.error ? <div className="imp-warn">✗ {t.name || t.key}：{t.error}</div> : t.skipped ? <div className="muted">— {t.name}：{t.skipped}，未重复导入</div> : (
                <>
                  <div className="row" style={{ gap: 8 }}><b>✅ {t.name}</b>
                    <span className="muted small">{t.terms != null ? `${t.terms} 个跟踪词 · ${t.sources} 个监测源 · ${t.items} 条内容 · ${t.files || 0} 个文件${t.sitePages ? ` · 结构图 ${t.sitePages} 页` : ''}${t.folderItems ? ` · 收藏 ${t.folderItems} 条` : ''}${t.missingFiles ? ` · ${t.missingFiles} 个文件已不在原位置` : ''}` : '已从任务文件夹导入'}</span>
                    {t.linked && <span className="tag t3" title={t.linked}>🔗 原位置关联</span>}
                    <span className="grow" /><button className="btn xs" onClick={() => go({ name: 'topic', topicId: t.topicId })}>打开任务 ›</button>
                  </div>
                  {!!t.missing?.length && (
                    <div className="imp-missing">
                      <span className="muted small">旧版本没有的新功能，可补充：</span>
                      {t.missing.some((m) => m.how === 'wizard') && <button className="btn xs" onClick={() => go({ name: 'wizard', topicId: t.topicId, params: { step: 1 } })}>🧭 补充{t.missing.filter((m) => m.how === 'wizard').map((m) => m.label).join('、')}（AI）</button>}
                      {t.missing.some((m) => m.key === 'sitemap') && <button className="btn xs" onClick={() => go({ name: 'sources', topicId: t.topicId })}>🗺 开启网站结构图</button>}
                      <button className="btn xs" onClick={async () => { await POST(`/api/topics/${t.topicId}/workspace/refresh`); toast('success', '已重新生成任务清单与生成文件', { topicId: t.topicId }); }}>↻ 刷新生成文件</button>
                    </div>
                  )}
                </>
              )}
            </div>
          ))}
          {isS && res.settings.done.length > 0 && <div className="small" style={{ marginTop: 8 }}>任务请在 <a onClick={() => go({ name: 'import-tasks' })}>📥 导入历史任务</a> 中导入。</div>}
        </div>
      )}

      {!ins && cands !== null && !cands.length && <div style={{ marginTop: 12 }}><Empty icon={isS ? '⚙' : '📥'} title={isS ? '选择旧版本的设置文件' : '选择历史任务的任务文件夹'}>{isS ? '右上角“选择设置文件…”选择 NewsMonitor.settings.json；也可以选旧版本的应用文件夹或数据目录' : '右上角“选择任务文件夹…”选择含 topic.json 的文件夹（会自动关联它原来所属的数据目录）；或“选择旧数据目录…”导入其中的全部任务'}</Empty></div>}

      <PageHelp title={isS ? '导入历史设置' : '导入历史任务'} guideAnchor="升级与导入历史版本">
        {isS ? <ul>
          <li>新版本会自动沿用系统用户文件夹中的设置；只有设置在别处（另一台电脑、备份、旧版本放在 exe 旁边的文件）时才需要在这里导入。</li>
          <li>按分组导入：定时任务、采集参数、外观与快捷键、大模型连接、桌面偏好；只覆盖勾选的分组。</li>
          <li>大模型 API Key 在其他电脑或其他版本中加密时无法解密，需要在“模型连接”中重新填写一次。</li>
        </ul> : <ul>
          <li>选择一个历史任务的<b>任务文件夹</b>（含 topic.json）：会自动找到它原来所属的<b>数据目录</b>，把数据库里的采集记录、网站结构图、AI 识别结果和收藏一起关联导入；找不到时只导入文件夹里保存的内容。</li>
          <li>也可以选择旧版本的数据目录，一次导入其中的多个任务；“在本机找到的旧版本任务”列出同一目录下的旧绿色版、安装版和 v0.4.0 的任务工作区。</li>
          <li><b>复制</b>（推荐）：任务文件夹复制到当前数据目录，原文件不动。<b>在原位置关联</b>：不复制，任务继续使用原来的文件夹（之后的新文件也写在那里），适合文件很大或放在共享盘上的任务。</li>
          <li>旧版本没有的新功能（监测语言、相关厂商、网站结构图）会在结果中列出，可一键 AI 补充、开启或“↻ 刷新生成文件”。</li>
        </ul>}
      </PageHelp>
    </div>
  );
}
