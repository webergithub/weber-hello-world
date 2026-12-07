// 导入历史版本: read the settings and tasks of an earlier version (another green-version folder, the installed
// version, an old data directory or task folders), pick what to reuse, and generate the newer features afterwards.
import React, { useEffect, useState } from 'react';
import { GET, POST } from '../api';
import { useApp } from '../store';
import { BackButton, Empty, PageHelp } from '../components/ui';
import { fmtTime } from '../lib/format';

type Cand = { path: string; label: string; settings: number; tasks: number; taskNames: string[]; modified: string | null };
type Group = { key: string; label: string; summary: string; warn?: string };
type Task = { key: string; name: string; created_at?: string; version?: string; exists: boolean; counts: { terms: number; sources: number; items: number } };
type Inspect = { path: string; settingsFile: string | null; dataDir: string | null; settings: Group[]; tasks: Task[]; warnings: string[] };
type Missing = { key: string; label: string; how: 'wizard' | 'sources' };
type Result = { settings: { done: string[]; warnings: string[] }; tasks: { key: string; name?: string; topicId?: number; terms?: number; sources?: number; items?: number; files?: number; sitePages?: number; missingFiles?: number; missing?: Missing[]; skipped?: string; error?: string }[] };

export function ImportPage() {
  const { go, toast, prompt, refreshTopics, refresh } = useApp();
  const [cands, setCands] = useState<Cand[] | null>(null);
  const [ins, setIns] = useState<Inspect | null>(null);
  const [selS, setSelS] = useState<Set<string>>(new Set());
  const [selT, setSelT] = useState<Set<string>>(new Set());
  const [res, setRes] = useState<Result | null>(null);
  const [busy, setBusy] = useState('');
  useEffect(() => { GET<Cand[]>('/api/import/candidates').then(setCands).catch(() => setCands([])); }, []);

  const open = async (p: string | null | undefined) => {
    if (!p) return; setBusy('inspect'); setRes(null);
    try {
      const r = await POST<Inspect>('/api/import/inspect', { path: p });
      setIns(r); setSelS(new Set(r.settings.map((g) => g.key))); setSelT(new Set(r.tasks.filter((t) => !t.exists).map((t) => t.key)));
    } catch (e: any) { toast('warn', e.message, { category: '导入' }); } finally { setBusy(''); }
  };
  const pickFolder = async () => open(window.desktop ? (await window.desktop.pickDir('选择旧版本的文件夹（应用文件夹、数据目录或任务文件夹）'))?.path : await prompt('旧版本文件夹的完整路径（应用文件夹、数据目录、任务文件夹均可）'));
  const pickFile = async () => open(window.desktop ? (await window.desktop.pickFile({ title: '选择旧版本的设置文件或数据库', filters: [{ name: '设置文件 / 数据库', extensions: ['json', 'db'] }] }))?.path : await prompt('设置文件（NewsMonitor.settings.json）或数据库（monitor.db）的完整路径'));
  const doImport = async () => {
    if (!ins) return; setBusy('run');
    try {
      const r = await POST<Result>('/api/import/run', { path: ins.path, settings: [...selS], tasks: [...selT] });
      setRes(r); await refreshTopics(); await refresh();
      const n = r.tasks.filter((t) => t.topicId).length;
      toast('success', `已导入${r.settings.done.length ? `设置（${r.settings.done.join('、')}）` : ''}${n ? `${r.settings.done.length ? '和' : ''} ${n} 个任务` : ''}`, { category: '导入' });
      const again = await POST<Inspect>('/api/import/inspect', { path: ins.path }).catch(() => null); if (again) setIns(again);
      setSelT(new Set());
    } catch (e: any) { toast('error', e.message, { category: '导入' }); } finally { setBusy(''); }
  };
  const tog = (set: Set<string>, k: string, f: (s: Set<string>) => void) => { const n = new Set(set); if (n.has(k)) n.delete(k); else n.add(k); f(n); };
  const nothing = !selS.size && !selT.size;

  return (
    <div className="page">
      <div className="page-head"><BackButton /><h1>📥 导入历史版本</h1><span className="sub">升级或换了文件夹后，读取旧版本的设置与任务，选择要复用的部分</span><span className="spacer" />
        <button className="btn" onClick={pickFile} disabled={!!busy}>📄 选择设置文件…</button>
        <button className="btn primary" onClick={pickFolder} disabled={!!busy}>📁 选择文件夹…</button>
      </div>

      <div className="card">
        <div className="section-rule" style={{ marginTop: 0 }}>在本机找到的旧版本</div>
        {cands === null ? <div className="muted small">正在查找…</div> : !cands.length ? (
          <div className="muted small">没有自动找到旧版本。可用右上角按钮选择：旧版本的应用文件夹（如 NewsMonitor-Portable-0.4.2-x64）、数据目录、任务文件夹或设置文件。</div>
        ) : cands.map((c) => (
          <div key={c.path} className={`imp-cand ${ins?.path === c.path ? 'on' : ''}`} onClick={() => open(c.path)}>
            <div className="grow" style={{ minWidth: 0 }}>
              <div><b>{c.label}</b>{c.modified && <span className="muted small">　最后使用 {fmtTime(c.modified)}</span>}</div>
              <div className="muted small path-wrap">{c.path}</div>
              <div className="small" style={{ marginTop: 2 }}>{c.settings ? `${c.settings} 组设置` : '无设置'} · {c.tasks} 个可导入的任务{c.taskNames.length ? `：${c.taskNames.join('、')}${c.tasks > c.taskNames.length ? '…' : ''}` : ''}</div>
            </div>
            <button className="btn sm" disabled={!!busy}>查看</button>
          </div>
        ))}
      </div>

      {ins && (
        <div className="card" style={{ marginTop: 12 }}>
          <div className="section-rule" style={{ marginTop: 0 }}>可导入的内容<span className="r muted small path-wrap" style={{ maxWidth: '60%' }}>{ins.path}</span></div>
          {ins.warnings.map((w) => <div key={w} className="imp-warn">⚠ {w}</div>)}
          <div className="imp-cols">
            <div>
              <div className="imp-h">设置{ins.settingsFile && <span className="muted small"> · {ins.settingsFile.split(/[\\/]/).pop()}</span>}</div>
              {!ins.settings.length ? <div className="muted small">没有可导入的设置</div> : ins.settings.map((g) => (
                <label key={g.key} className="imp-row">
                  <input type="checkbox" checked={selS.has(g.key)} onChange={() => tog(selS, g.key, setSelS)} />
                  <div className="grow"><b>{g.label}</b><div className="muted small">{g.summary}</div>{g.warn && <div className="imp-warn small">⚠ {g.warn}</div>}</div>
                </label>
              ))}
            </div>
            <div>
              <div className="imp-h">任务{ins.dataDir && <span className="muted small"> · 来自数据目录 {ins.dataDir.split(/[\\/]/).slice(-2).join('\\')}</span>}</div>
              {!ins.tasks.length ? <div className="muted small">没有可导入的任务</div> : ins.tasks.map((t) => (
                <label key={t.key} className={`imp-row ${t.exists ? 'dim' : ''}`}>
                  <input type="checkbox" disabled={t.exists} checked={selT.has(t.key)} onChange={() => tog(selT, t.key, setSelT)} />
                  <div className="grow"><b>{t.name}</b>{t.exists && <span className="tag t2" style={{ marginLeft: 6 }}>已存在</span>}
                    <div className="muted small">{t.counts.terms} 个跟踪词 · {t.counts.sources} 个监测源 · {t.counts.items} 条采集内容{t.created_at ? ` · 创建于 ${fmtTime(t.created_at)}` : ''}{t.version ? ` · v${t.version}` : ''}</div></div>
                </label>
              ))}
              {ins.tasks.length > 0 && <div className="row" style={{ gap: 6, marginTop: 6 }}><button className="btn xs" onClick={() => setSelT(new Set(ins.tasks.filter((t) => !t.exists).map((t) => t.key)))}>全选</button><button className="btn xs" onClick={() => setSelT(new Set())}>全不选</button></div>}
            </div>
          </div>
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
            <span className="muted small">设置只覆盖勾选的分组；任务会复制到当前数据目录（原文件不动），同一任务不会重复导入</span>
            <button className="btn primary" disabled={nothing || !!busy} onClick={doImport}>{busy === 'run' ? '正在导入…' : `导入所选（设置 ${selS.size} 组 · 任务 ${selT.size} 个）`}</button>
          </div>
        </div>
      )}

      {res && (
        <div className="card" style={{ marginTop: 12 }}>
          <div className="section-rule" style={{ marginTop: 0 }}>导入结果</div>
          {res.settings.done.length > 0 && <div>✅ 设置：{res.settings.done.join('、')}</div>}
          {res.settings.warnings.map((w) => <div key={w} className="imp-warn">⚠ {w} <a onClick={() => go({ name: 'model' })}>去“模型连接” ›</a></div>)}
          {res.tasks.map((t) => (
            <div key={t.key} className="imp-res">
              {t.error ? <div className="imp-warn">✗ {t.name || t.key}：{t.error}</div> : t.skipped ? <div className="muted">— {t.name}：{t.skipped}，未重复导入</div> : (
                <>
                  <div className="row" style={{ gap: 8 }}><b>✅ {t.name}</b>
                    <span className="muted small">{t.terms != null ? `${t.terms} 个跟踪词 · ${t.sources} 个监测源 · ${t.items} 条内容 · ${t.files || 0} 个文件${t.sitePages ? ` · 结构图 ${t.sitePages} 页` : ''}${t.missingFiles ? ` · ${t.missingFiles} 个文件已不在原位置` : ''}` : '已从任务文件夹导入'}</span>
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
        </div>
      )}

      {!ins && cands !== null && !cands.length && <div style={{ marginTop: 12 }}><Empty icon="📥" title="选择要导入的旧版本">应用文件夹、数据目录（含 monitor.db）、任务文件夹（含 topic.json）或设置文件（NewsMonitor.settings.json）都可以</Empty></div>}

      <PageHelp title="导入历史版本" guideAnchor="升级与导入历史版本">
        <ul>
          <li><b>升级</b>：把新版本解压到原来的位置覆盖，数据和设置会直接沿用，不需要导入。</li>
          <li>新版本解压到了别的文件夹、从安装版换成绿色版、或要合并另一台电脑的数据时，在这里导入。</li>
          <li>“在本机找到的旧版本”会列出同一目录下的其他 NewsMonitor 文件夹、安装版的数据和 v0.4.0 的任务工作区；也可以手动选择文件夹或设置文件。</li>
          <li><b>设置</b>按分组导入（定时任务、采集参数、外观、大模型连接、桌面偏好）；大模型 API Key 在其他电脑或其他版本中加密时无法解密，需要重新填写一次。</li>
          <li><b>任务</b>连同跟踪词、监测范围、采集内容、下载的文档、截图和网站结构图一起复制到当前数据目录；原文件不变。</li>
          <li>旧版本没有的新功能（监测语言、相关厂商、网站结构图）会在结果中列出，点按钮用 AI 补充或手工开启；“↻ 刷新生成文件”重新生成任务清单与生成文件。</li>
        </ul>
      </PageHelp>
    </div>
  );
}
