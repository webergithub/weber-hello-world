// 要闻汇编 (总览): tick topics and daily digests (or take the last 7 days / last week) and compile them into one card,
// e.g. the weekly news; compilations are kept and can be exported like the daily digests.
import React, { useEffect, useMemo, useState } from 'react';
import { api, GET, POST } from '../api';
import { useApp, useEvent } from '../store';
import { BackButton, Empty, PageHelp, Popover, Switch, usePopover } from '../components/ui';
import { fmtTime } from '../lib/format';

type Opt = { topicId: number; name: string; days: { day: string; digest: { items: number; headline: string } | null; updates: number }[] };
type CItem = { itemId: number | null; topicId: number | null; title: string; url: string; source: string; brief: string; category?: string; score?: number | null; day?: string; scope?: string; read: number };
type Comp = { id: number; title: string; kind: string; range_from: string; range_to: string; topics: string[]; headline: string; summary: string; items: CItem[]; engine: string; created_at: string };
type CompRow = Omit<Comp, 'items' | 'summary'> & { items: number };
const pad = (n: number) => String(n).padStart(2, '0');
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const FORMATS: [string, string][] = [['html', '🌐 HTML 网页'], ['docx', '📝 Word'], ['pptx', '📊 PowerPoint'], ['md', '📄 Markdown'], ['xlsx', '📗 Excel']];

export function CompilePage() {
  const { topics, toast, go, state, refresh } = useApp();
  const today = new Date(); const weekAgo = new Date(); weekAgo.setDate(today.getDate() - 6);
  const [from, setFrom] = useState(dayKey(weekAgo)); const [to, setTo] = useState(dayKey(today));
  const [tsel, setTsel] = useState<Set<number>>(new Set());
  const [opts, setOpts] = useState<Opt[] | null>(null);
  const [picks, setPicks] = useState<Set<string>>(new Set());
  const [list, setList] = useState<CompRow[]>([]); const [cur, setCur] = useState<Comp | null>(null);
  const [busy, setBusy] = useState(''); const exp = usePopover();
  const cfg = { weeklyAuto: false, weeklyMaxItems: 20, weeklyMaxChars: 500, ...((state?.settings as any)?.digest || {}) };
  useEffect(() => { setTsel(new Set(topics.map((t) => t.id))); }, [topics.length]); // eslint-disable-line
  const loadList = () => GET<CompRow[]>('/api/compilations').then((r) => { setList(r); if (!cur && r[0]) open(r[0].id); });
  useEffect(() => { loadList(); }, []); // eslint-disable-line
  useEvent('digest.changed', () => { GET<CompRow[]>('/api/compilations').then(setList); });
  useEffect(() => {
    if (!tsel.size) { setOpts([]); return; }
    GET<Opt[]>(`/api/compile/options?topicIds=${[...tsel].join(',')}&from=${from}&to=${to}`).then((o) => { setOpts(o); setPicks(new Set(o.flatMap((t) => t.days.map((d) => `${t.topicId}|${d.day}`)))); });
  }, [from, to, [...tsel].join(',')]); // eslint-disable-line
  const open = (id: number) => GET<Comp>(`/api/compilations/${id}`).then(setCur);
  const run = async (body: Record<string, any>, label: string) => {
    setBusy(label);
    try { const c = await POST<Comp>('/api/compilations', body); setCur(c); loadList(); toast('success', `已生成：${c.title}（${c.items.length} 条要闻）`, { category: '要闻汇编' }); }
    catch (e: any) { toast('warn', e.message, { category: '要闻汇编' }); } finally { setBusy(''); }
  };
  const pickList = useMemo(() => [...picks].map((k) => { const [t, d] = k.split('|'); return { topicId: Number(t), day: d }; }), [picks]);
  const tog = (k: string) => { const n = new Set(picks); if (n.has(k)) n.delete(k); else n.add(k); setPicks(n); };
  const topicsArg = tsel.size === topics.length ? [] : [...tsel];

  return (
    <div className="page fill">
      <div className="page-head"><BackButton /><h1>📚 要闻汇编</h1><span className="sub">把多个主题、多天的每日要闻汇编成每周要闻等</span><span className="spacer" />
        <button className="btn sm" disabled={!!busy} onClick={() => run({ lastWeek: true, topicIds: topicsArg }, 'week')}>{busy === 'week' ? '生成中…' : '📅 生成上周要闻'}</button>
        <button className="btn sm primary" disabled={!!busy} onClick={() => run({ lastDays: 7, topicIds: topicsArg }, 'recent')}>{busy === 'recent' ? '生成中…' : '⚡ 立即生成近一周要闻'}</button>
      </div>
      <div className="compile-layout">
        <div className="card compile-pick">
          <div className="section-rule" style={{ marginTop: 0 }}>1. 选择主题</div>
          <label className="check small"><input type="checkbox" checked={tsel.size === topics.length && topics.length > 0} onChange={(e) => setTsel(new Set(e.target.checked ? topics.map((t) => t.id) : []))} />全部主题</label>
          {topics.map((t) => <label key={t.id} className="check small" style={{ display: 'flex' }}><input type="checkbox" checked={tsel.has(t.id)} onChange={() => { const n = new Set(tsel); if (n.has(t.id)) n.delete(t.id); else n.add(t.id); setTsel(n); }} />{t.name}</label>)}
          <div className="section-rule">2. 时间范围</div>
          <div className="row" style={{ gap: 4 }}><input className="input sm" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />～<input className="input sm" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
          <div className="row" style={{ gap: 4, marginTop: 4 }}>{[[7, '近 7 天'], [14, '近 14 天'], [30, '近 30 天']].map(([n, l]) => <button key={n} className="btn xs" onClick={() => { const a = new Date(); a.setDate(a.getDate() - Number(n) + 1); setFrom(dayKey(a)); setTo(dayKey(new Date())); }}>{l}</button>)}</div>
          <div className="section-rule">3. 勾选每日要闻（{picks.size}）</div>
          <div className="compile-days">
            {opts === null ? <div className="muted small">正在读取…</div> : !opts.some((o) => o.days.length) ? <div className="muted small">所选范围内没有每日要闻或新动态</div> : opts.filter((o) => o.days.length).map((o) => (
              <div key={o.topicId}>
                <div className="small" style={{ fontWeight: 600, margin: '6px 0 2px' }}>{o.name}</div>
                {o.days.map((d) => { const k = `${o.topicId}|${d.day}`; return (
                  <label key={k} className="check small cd-row" title={d.digest ? d.digest.headline : `当天 ${d.updates} 条新动态，还没有每日要闻，会先生成`}>
                    <input type="checkbox" checked={picks.has(k)} onChange={() => tog(k)} />{d.day.slice(5)}
                    <span className="muted">{d.digest ? `🗞 ${d.digest.items} 条` : `· ${d.updates} 条新动态（将先生成要闻）`}</span>
                  </label>
                ); })}
              </div>
            ))}
          </div>
          <button className="btn primary" style={{ width: '100%', marginTop: 8 }} disabled={!picks.size || !!busy} onClick={() => run({ picks: pickList, kind: 'custom' }, 'pick')}>{busy === 'pick' ? '生成中…' : `生成汇编（${picks.size} 份每日要闻）`}</button>
          <div className="section-rule">设置</div>
          <label className="check small" style={{ display: 'flex', justifyContent: 'space-between' }}>每周一自动生成上周要闻 <Switch on={cfg.weeklyAuto} onChange={async (v) => { await api('PUT', '/api/settings', { digest: { ...(state?.settings as any)?.digest, weeklyAuto: v } }); refresh(); }} /></label>
          <div className="muted small">汇编最多 {cfg.weeklyMaxItems} 条要闻、总结 {cfg.weeklyMaxChars} 字以内（设置 → 每日要闻）。</div>
        </div>
        <div className="compile-main">
          <div className="card compile-list">
            {!list.length ? <div className="muted small">还没有汇编。勾选左侧的每日要闻后生成，或点右上角“立即生成近一周要闻”。</div> : list.map((c) => (
              <div key={c.id} className={`day-row ${cur?.id === c.id ? 'on' : ''}`} onClick={() => open(c.id)}>
                <span className="grow"><b>{c.title}</b> <span className="muted small">{c.topics.join('、')}</span></span>
                <span className="muted small">{c.items} 条 · {fmtTime(c.created_at)}</span>
              </div>
            ))}
          </div>
          {cur ? (
            <div className="digest-card">
              <div className="dg-band"><span className="dg-tag">{cur.kind === 'week' ? '每周要闻' : '要闻汇编'}</span><span className="dg-date">{cur.range_from === cur.range_to ? cur.range_from : `${cur.range_from} ～ ${cur.range_to}`}</span><span className="dg-scope">{cur.topics.join('、')}</span></div>
              <div className="row" style={{ padding: '10px 20px 0', gap: 6 }}><h2 className="dg-headline" style={{ margin: 0 }}>{cur.headline || cur.title}</h2><span className="grow" />
                <button className="btn xs" onClick={exp.open}>📤 导出 ▾</button>
                <button className="btn xs ghost" onClick={async () => { await api('DELETE', `/api/compilations/${cur.id}`); setCur(null); loadList(); }}>删除</button></div>
              <Popover anchor={exp.anchor} onClose={exp.close} width={190}>{FORMATS.map(([f, l]) => <a key={f} className="menu-item" href={`/api/compilations/${cur.id}/export?format=${f}`} download onClick={() => exp.close()}>{l}</a>)}</Popover>
              <p className="dg-summary">{cur.summary}</p>
              <ol className="dg-list">{cur.items.map((x, n) => (
                <li key={n} className={x.itemId && !x.read ? 'unread' : ''}><span className="dg-n">{n + 1}</span>
                  <div className="grow" style={{ minWidth: 0 }}>
                    <a className="dg-title" onClick={() => (x.itemId ? go({ name: 'item', topicId: x.topicId ?? undefined, params: { id: x.itemId, list: cur.items.filter((i) => i.itemId).map((i) => i.itemId) } }, { remember: true }) : window.open(x.url, '_blank'))}>{x.title}</a>
                    <div className="dg-meta">{[x.scope, x.source, x.day].filter(Boolean).join(' · ')}</div>
                    {x.brief && <div className="dg-brief">{x.brief}</div>}
                  </div></li>
              ))}</ol>
              <div className="dg-foot">{cur.items.length} 条要闻 · {cur.engine === 'extract' ? '离线摘录（大模型未就绪）' : `AI · ${cur.engine}`} · {fmtTime(cur.created_at)}</div>
            </div>
          ) : list.length ? null : <Empty icon="📚" title="还没有要闻汇编" />}
        </div>
      </div>
      <PageHelp title="要闻汇编" guideAnchor="要闻汇编">
        <ul>
          <li>左侧勾选主题、时间范围和要汇编的每日要闻（没有生成过要闻的日子会先生成），点“生成汇编”。</li>
          <li>“⚡ 立即生成近一周要闻”“📅 生成上周要闻”按所选主题一键生成；也可以打开“每周一自动生成上周要闻”。</li>
          <li>汇编结果保存在右侧列表中；点要闻标题进入详细描述，详情页再打开原文；可导出为 HTML、Word、PowerPoint、Markdown、Excel。</li>
        </ul>
      </PageHelp>
    </div>
  );
}
