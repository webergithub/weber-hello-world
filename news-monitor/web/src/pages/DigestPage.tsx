// 每日要闻: one card per day — headline, summary (≤ N characters), top items (≤ M) with a one-line point.
// Title → the item's detail page (whose “打开原文” opens the original); imported items not in the database open a
// small detail view with the original link. Export / import: HTML, Word, PowerPoint, Markdown, Excel.
import React, { useEffect, useRef, useState } from 'react';
import { api, GET, POST } from '../api';
import { useApp, useEvent } from '../store';
import { BackButton, Empty, Modal, PageHelp, Popover, Switch, usePopover } from '../components/ui';
import { fmtTime } from '../lib/format';
import { useTopic } from './TopicPages';

type Day = { day: string; updates: number; relevant: number; unread: number; digest?: { items: number; engine: string; imported: boolean; updated_at: string } };
type DItem = { itemId: number | null; topicId: number | null; title: string; url: string; source: string; brief: string; category: string; score: number | null; published: string; read: number };
type Digest = { id: number; topic_id: number; day: string; headline: string; summary: string; items: DItem[]; total: number; engine: string; imported: number; source_file: string; updated_at: string; scope: string };
const FORMATS: [string, string, string][] = [['html', '🌐', 'HTML 网页'], ['docx', '📝', 'Word'], ['pptx', '📊', 'PowerPoint'], ['md', '📄', 'Markdown'], ['xlsx', '📗', 'Excel']];
const WEEK = '日一二三四五六';
const wk = (day: string) => `周${WEEK[new Date(`${day}T00:00:00`).getDay()]}`;
const pad = (n: number) => String(n).padStart(2, '0');
const todayKey = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

export function DigestPage({ topicId, params = {} }: { topicId?: number; params?: Record<string, any> }) {
  const t = useTopic(topicId); const { go, toast, state, refresh } = useApp();
  const q = `topicId=${topicId || 0}`;
  const [days, setDays] = useState<Day[] | null>(null);
  const [day, setDay] = useState<string>(params.day || '');
  const [d, setD] = useState<Digest | null | undefined>(undefined);
  const [busy, setBusy] = useState('');
  const [ext, setExt] = useState<DItem | null>(null);
  const exp = usePopover(); const set = usePopover();
  const file = useRef<HTMLInputElement>(null);
  const cfg = { maxItems: 20, maxChars: 300, onlyRelevant: true, auto: true, ...((state?.settings as any)?.digest || {}) };

  const loadDays = () => GET<Day[]>(`/api/digests/days?${q}`).then((r) => { setDays(r); if (!day || !r.some((x) => x.day === day)) setDay(r.find((x) => x.digest)?.day || r[0]?.day || ''); });
  const loadDigest = () => { if (!day) { setD(null); return; } setD(undefined); GET<Digest | null>(`/api/digests/day/${day}?${q}`).then(setD); };
  useEffect(() => { loadDays(); }, [topicId]); // eslint-disable-line
  useEffect(loadDigest, [day, topicId]); // eslint-disable-line
  useEvent('digest.changed', () => { loadDays(); loadDigest(); });

  const generate = async (body: Record<string, any>, label: string) => {
    setBusy(label);
    try { const r = await POST<{ generated: { day: string; items: number; engine: string }[] }>('/api/digests/generate', { topicId: topicId || 0, ...body });
      const n = r.generated.filter((x) => x.items).length;
      toast(n ? 'success' : 'info', n ? `已生成 ${n} 天的每日要闻${r.generated.some((x) => x.engine === 'extract') ? '（大模型未就绪，使用离线摘录）' : ''}` : '没有可生成的日期（当天没有新动态）', { topicId, category: '每日要闻' });
      await loadDays(); loadDigest();
    } catch (e: any) { toast('warn', e.message, { topicId }); } finally { setBusy(''); }
  };
  const saveCfg = async (patch: Record<string, any>) => { await api('PUT', '/api/settings', { digest: { ...cfg, ...patch } }); refresh(); };
  const doExport = (fmt: string, all: boolean) => {
    exp.close();
    const href = `/api/digests/export?${q}&format=${fmt}${all ? '' : `&days=${day}`}`;
    const a = document.createElement('a'); a.href = href; a.download = ''; document.body.appendChild(a); a.click(); a.remove();
    toast('info', `正在导出${all ? `全部 ${(days || []).filter((x) => x.digest).length} 天` : ` ${day}`}的每日要闻（${FORMATS.find((f) => f[0] === fmt)?.[2]}）`, { category: '每日要闻' });
  };
  const doImport = async (f: File) => {
    setBusy('import');
    try {
      const r = await fetch(`/api/digests/import?${q}&name=${encodeURIComponent(f.name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f }).then(async (x) => { const j = await x.json(); if (!x.ok) throw new Error(j.error); return j; });
      const mine = r.imported.filter((x: any) => (x.topicId || 0) === (topicId || 0));
      toast('success', `已导入 ${r.imported.length} 天的每日要闻${mine.length < r.imported.length ? `（其中 ${r.imported.length - mine.length} 天属于文件中写明的其他主题）` : ''}`, { topicId, category: '每日要闻' });
      await loadDays(); if (mine[0]) setDay(mine[0].day); else loadDigest();
    } catch (e: any) { toast('warn', `导入失败：${e.message}`, { category: '每日要闻' }); } finally { setBusy(''); if (file.current) file.current.value = ''; }
  };
  const openItem = (x: DItem) => {
    if (x.itemId) go({ name: 'item', topicId: x.topicId ?? topicId, params: { id: x.itemId, list: (d?.items || []).filter((i) => i.itemId).map((i) => i.itemId) } }, { remember: true });
    else setExt(x);
  };
  const missing = (days || []).filter((x) => x.updates && !x.digest).length;
  const info = days?.find((x) => x.day === day);

  return (
    <div className="page fill">
      <div className="page-head"><BackButton /><h1>🗞 每日要闻</h1><span className="sub">{t?.name || '全部主题'}</span><span className="spacer" />
        <button className="btn sm" disabled={!!busy || !day || !info?.updates} onClick={() => generate({ day }, 'one')}>{busy === 'one' ? '生成中…' : d ? '↻ 重新生成' : '✨ 生成当日要闻'}</button>
        {missing > 0 && <button className="btn sm" disabled={!!busy} onClick={() => generate({ missing: true, limit: 7 }, 'missing')}>{busy === 'missing' ? '生成中…' : `补全最近 ${Math.min(7, missing)} 天`}</button>}
        <button className="btn sm" onClick={set.open} title="每日要闻的条数、字数与生成方式">⚙ {cfg.maxItems} 条 · {cfg.maxChars} 字</button>
        <button className="btn sm" disabled={!!busy} onClick={() => file.current?.click()}>📥 导入…</button>
        <button className="btn sm primary" disabled={!(days || []).some((x) => x.digest)} onClick={exp.open}>📤 导出 ▾</button>
        <input ref={file} type="file" hidden accept=".html,.htm,.docx,.pptx,.md,.markdown,.xlsx" onChange={(e) => { const f = e.target.files?.[0]; if (f) doImport(f); }} />
      </div>
      <Popover anchor={set.anchor} onClose={set.close} width={300}>
        <div className="digest-set">
          <label>要闻条数（上限）<select className="input sm" value={cfg.maxItems} onChange={(e) => saveCfg({ maxItems: Number(e.target.value) })}>{[5, 10, 15, 20, 30, 50].map((n) => <option key={n} value={n}>{n} 条</option>)}</select></label>
          <label>总结字数（上限）<select className="input sm" value={cfg.maxChars} onChange={(e) => saveCfg({ maxChars: Number(e.target.value) })}>{[100, 200, 300, 500, 800].map((n) => <option key={n} value={n}>{n} 字</option>)}</select></label>
          <label>只选强相关动态 <Switch on={cfg.onlyRelevant} onChange={(v) => saveCfg({ onlyRelevant: v })} /></label>
          <label>检查后自动生成当日要闻 <Switch on={cfg.auto} onChange={(v) => saveCfg({ auto: v })} /></label>
          <div className="muted small">修改后点“↻ 重新生成”应用到已生成的日期。</div>
        </div>
      </Popover>
      <Popover anchor={exp.anchor} onClose={exp.close} width={280}>
        <div className="muted small" style={{ padding: '4px 10px' }}>导出当日（{day}）</div>
        <div className="fmt-grid">{FORMATS.map(([k, i, l]) => <button key={k} className="btn xs" disabled={!d} onClick={() => doExport(k, false)}>{i} {l}</button>)}</div>
        <div className="muted small" style={{ padding: '8px 10px 4px' }}>导出全部已生成的 {(days || []).filter((x) => x.digest).length} 天</div>
        <div className="fmt-grid">{FORMATS.map(([k, i, l]) => <button key={k} className="btn xs" onClick={() => doExport(k, true)}>{i} {l}</button>)}</div>
      </Popover>

      {days && !days.length ? <Empty icon="🗞" title="还没有新动态">每日检查发现新动态后，会按天生成每日要闻。</Empty> : (
        <div className="updates-layout">
          <div className="card day-list">
            {(days || []).map((x) => (
              <div key={x.day} className={`day-row ${day === x.day ? 'on' : ''}`} onClick={() => setDay(x.day)} title={`${x.day}：新动态 ${x.updates} 条${x.digest ? `，要闻 ${x.digest.items} 条` : '，未生成要闻'}`}>
                <span className="grow"><b>{x.day === todayKey() ? '今天 ' : ''}{x.day.slice(5)}</b> <span className="muted small">{wk(x.day)}</span></span>
                {x.digest ? <span className="dg-mark" title={x.digest.imported ? '导入的要闻' : `要闻 ${x.digest.items} 条`}>{x.digest.imported ? '📥' : '🗞'}</span> : <span className="muted small" title="未生成">·</span>}
                <span className="cnt">{x.updates}</span>
              </div>
            ))}
          </div>
          <div className="updates-main" style={{ overflow: 'auto' }}>
            {d === undefined ? <div className="muted">正在加载…</div> : !d ? (
              <div className="card"><Empty icon="🗞" title={`${day} 还没有每日要闻`}>{info?.updates ? <>当天有 {info.updates} 条新动态。<button className="btn sm primary" style={{ marginLeft: 8 }} disabled={!!busy} onClick={() => generate({ day }, 'one')}>✨ 生成</button></> : '当天没有新动态。'}</Empty></div>
            ) : <DigestCard d={d} onOpen={openItem} />}
          </div>
        </div>
      )}

      {ext && (
        <Modal title="要闻详情" onClose={() => setExt(null)} foot={<><button className="btn" onClick={() => setExt(null)}>关闭</button>{ext.url && <a className="btn primary" href={ext.url} target="_blank" rel="noreferrer">↗ 查看原文</a>}</>}>
          <h3 style={{ marginTop: 0 }}>{ext.title}</h3>
          <div className="muted small">{[ext.source, ext.category, ext.score != null ? `评分 ${ext.score}` : '', ext.published ? fmtTime(ext.published) : ''].filter(Boolean).join(' · ')}</div>
          {ext.brief && <p>{ext.brief}</p>}
          {ext.url && <div className="small path-wrap">原文链接：<a href={ext.url} target="_blank" rel="noreferrer">{ext.url}</a></div>}
          <div className="muted small" style={{ marginTop: 8 }}>这条要闻来自导入的文件，本应用中没有对应的采集内容。</div>
        </Modal>
      )}

      <PageHelp title="每日要闻" guideAnchor="每日要闻">
        <ul>
          <li>按天把当天发现的新动态总结成一张要闻卡片：一句话标题、要闻精髓（默认 300 字以内）和精选要闻（默认 20 条以内），条数与字数在“⚙”中设置。</li>
          <li>每次检查后自动更新当天的要闻；也可点“✨ 生成 / ↻ 重新生成”，或“补全最近 7 天”。大模型未就绪时使用离线摘录（卡片底部会注明）。</li>
          <li>点要闻标题进入详细描述，详情页“↗ 打开原文”查看原文；导入文件中本应用没有的要闻会弹出详情，可点“查看原文”。</li>
          <li>“📤 导出”可导出当日或全部日期为 HTML、Word、PowerPoint、Markdown、Excel；“📥 导入”读取这些文件（本应用导出的文件可完整还原）。</li>
        </ul>
      </PageHelp>
    </div>
  );
}

function DigestCard({ d, onOpen }: { d: Digest; onOpen: (x: DItem) => void }) {
  return (
    <div className="digest-card">
      <div className="dg-band"><span className="dg-tag">每日要闻</span><span className="dg-date">{d.day} {wk(d.day)}</span><span className="dg-scope">{d.scope}</span></div>
      {d.headline && <h2 className="dg-headline">{d.headline}</h2>}
      <p className="dg-summary">{d.summary}</p>
      <ol className="dg-list">
        {d.items.map((x, n) => (
          <li key={n} className={x.itemId && !x.read ? 'unread' : ''}>
            <span className="dg-n">{n + 1}</span>
            <div className="grow" style={{ minWidth: 0 }}>
              <a className="dg-title" onClick={() => onOpen(x)} title={x.itemId ? '查看详细描述' : '查看要闻详情'}>{x.title}</a>
              <div className="dg-meta">{[x.source, x.category, x.published ? fmtTime(x.published) : ''].filter(Boolean).join(' · ')}{x.score != null && <span className="dg-score">评分 {x.score}</span>}</div>
              {x.brief && <div className="dg-brief">{x.brief}</div>}
            </div>
          </li>
        ))}
      </ol>
      <div className="dg-foot">当日新动态 {d.total} 条 · 精选 {d.items.length} 条 · {d.imported ? `导入自 ${d.source_file}` : d.engine === 'extract' ? '离线摘录（大模型未就绪）' : `AI · ${d.engine}`} · {fmtTime(d.updated_at)}</div>
    </div>
  );
}
