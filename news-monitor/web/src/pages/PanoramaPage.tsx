// 业务与技术全景图 of a topic, read like a slide viewer: architecture (business modules over ICT layers) and layered
// comments on the left; the selected module's details and its data sources on the right. Unknown modules stay blank.
import React, { useEffect, useMemo, useState } from 'react';
import { GET } from '../api';
import { useApp } from '../store';
import { BackButton, Empty, PageHelp, Popover, usePopover } from '../components/ui';
import { PanelGrid } from '../components/PanelGrid';
import { useAiCall } from '../components/Suggest';
import { fmtTime, KIND_LABEL } from '../lib/format';
import { useTopic } from './TopicPages';

type Fact = { text: string; refs: number[] };
type Mod = { id: string; name: string; parent: string | null; layer?: string; desc: string; status: 'known' | 'partial' | 'unknown'; facts: Fact[]; vendors: string[] };
type Comment = { level: number; scope: string; text: string; refs: number[] };
type Data = { overview: string; business: Mod[]; ict: Mod[]; comments: Comment[]; gaps: string[] };
type Src = { id: number; title: string; url: string; kind: string; date: string; source: string; file_path: string };
type Pano = { data: Data | null; items?: Record<number, Src>; lang?: string; engine?: string; item_count?: number; updated_at?: string; pending: number };
const STATUS: Record<string, string> = { known: '已确认', partial: '部分确认', unknown: '待补充' };
const LEVEL = ['', '整体', '领域', '模块'];

export function PanoramaPage({ topicId }: { topicId: number }) {
  const t = useTopic(topicId); const { go, toast } = useApp();
  const [p, setP] = useState<Pano | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [hl, setHl] = useState<number | null>(null);
  const ai = useAiCall(); const exp = usePopover();
  const load = () => GET<Pano>(`/api/topics/${topicId}/panorama`).then(setP);
  useEffect(() => { load(); setSel(null); }, [topicId]); // eslint-disable-line
  const build = async (mode: 'update' | 'rebuild') => {
    const r = await ai.call<Pano & { unchanged?: boolean }>(`/api/topics/${topicId}/panorama/build`, { mode });
    if (r) { setP(r); toast(r.unchanged ? 'info' : 'success', r.unchanged ? '没有新资料，全景图保持不变' : `全景图已${mode === 'rebuild' ? '重建' : p?.data ? '更新' : '建立'}`, { topicId, category: '全景图' }); }
  };
  const d = p?.data;
  const all = useMemo(() => (d ? [...d.business, ...d.ict] : []), [d]);
  const mod = all.find((m) => m.id === sel) || null;
  const refs = useMemo(() => {
    if (!d || !p?.items) return [] as Src[];
    const ids = mod ? mod.facts.flatMap((f) => f.refs) : d.comments.flatMap((c) => c.refs);
    return [...new Set(ids)].map((x) => p.items![x]).filter(Boolean);
  }, [d, p, mod]);

  const arch = d && (
    <div className="pano-arch">
      <div className="pa-band">
        <div className="pa-label biz">业务领域</div>
        <div className="pa-mods">{d.business.filter((m) => !m.parent).map((m) => (
          <div key={m.id} className="pa-group">
            <ModBox m={m} sel={sel} onSel={setSel} />
            {d.business.filter((c) => c.parent === m.id).map((c) => <ModBox key={c.id} m={c} sel={sel} onSel={setSel} sub />)}
          </div>
        ))}</div>
      </div>
      <div className="pa-arrow">▲ 技术支撑</div>
      {Object.entries(d.ict.reduce((g, m) => { (g[m.layer || '其他'] ||= []).push(m); return g; }, {} as Record<string, Mod[]>)).map(([layer, ms]) => (
        <div key={layer} className="pa-band">
          <div className="pa-label ict">{layer}</div>
          <div className="pa-mods">{ms.map((m) => <ModBox key={m.id} m={m} sel={sel} onSel={setSel} />)}</div>
        </div>
      ))}
      <div className="pa-legend"><span className="pl known">已确认</span><span className="pl partial">部分确认</span><span className="pl unknown">待补充（留白）</span></div>
    </div>
  );
  const comments = d && (
    <div className="pano-comments">
      {[1, 2, 3].map((lv) => { const cs = d.comments.filter((c) => c.level === lv); return cs.length ? (
        <details key={lv} open={lv < 3}>
          <summary className={`pc-level l${lv}`}>{LEVEL[lv]}（{cs.length}）</summary>
          {cs.map((c, i) => { const target = all.find((m) => m.id === c.scope || m.name === c.scope); return (
            <div key={i} className={`pc-item l${lv} ${target && target.id === sel ? 'on' : ''}`} onClick={() => target && setSel(target.id)}>
              <span className="pc-scope">{target ? target.name : c.scope}</span>{c.text}{c.refs.length > 0 && <span className="pc-refs">📎{c.refs.length}</span>}
            </div>
          ); })}
        </details>
      ) : null; })}
      {d.gaps.length > 0 && <div className="pc-gaps"><b>待确认：</b>{d.gaps.join('、')}</div>}
    </div>
  );
  const detail = d && (mod ? (
    <div className="pano-detail">
      <div className="row" style={{ gap: 8 }}><h3 style={{ margin: 0 }}>{mod.name}</h3><span className={`ps ps-${mod.status}`}>{STATUS[mod.status]}</span>{mod.layer && <span className="tag">{mod.layer}</span>}<span className="grow" /><button className="btn xs ghost" onClick={() => setSel(null)}>返回概述</button></div>
      {mod.desc ? <p>{mod.desc}</p> : <p className="pano-blank">暂无已确认的信息（留白）。新资料出现后点“↻ 更新”补充。</p>}
      {mod.facts.length > 0 && <ol className="pano-facts">{mod.facts.map((f, i) => (
        <li key={i}>{f.text}{f.refs.map((x) => p!.items?.[x] && <a key={x} className="pf-ref" onMouseEnter={() => setHl(x)} onMouseLeave={() => setHl(null)} onClick={() => go({ name: 'item', topicId, params: { id: x } }, { remember: true })} title={p!.items![x].title}>[{p!.items![x].source}]</a>)}</li>
      ))}</ol>}
      {mod.vendors.length > 0 && <div className="small">相关厂商：{mod.vendors.map((v) => <span key={v} className="tag t2">{v}</span>)}</div>}
      {d.comments.filter((c) => c.scope === mod.id || c.scope === mod.name).map((c, i) => <div key={i} className="pano-note">💬 {c.text}</div>)}
    </div>
  ) : (
    <div className="pano-detail">
      <h3 style={{ margin: '0 0 6px' }}>概述</h3>
      <p>{d.overview || <span className="pano-blank">暂无</span>}</p>
      <div className="kv small">
        <span>业务模块</span><b>{d.business.length}（已确认 {d.business.filter((m) => m.status !== 'unknown').length}）</b>
        <span>技术模块</span><b>{d.ict.length}（已确认 {d.ict.filter((m) => m.status !== 'unknown').length}）</b>
        <span>依据资料</span><b>{p?.item_count} 条{p?.pending ? `（另有 ${p.pending} 条新资料未纳入）` : ''}</b>
        <span>更新时间</span><b>{fmtTime(p?.updated_at)} · {p?.engine}</b>
      </div>
      <div className="muted small" style={{ marginTop: 8 }}>点左侧架构图中的模块查看详情；虚线框为暂无确认信息的模块（留白）。</div>
    </div>
  ));
  const sources = d && (
    <div className="pano-sources">
      {!refs.length ? <div className="muted small" style={{ padding: 8 }}>{mod ? '这个模块还没有数据源。' : '评论引用的数据源会列在这里。'}</div> : refs.map((s) => (
        <div key={s.id} className={`ps-row ${hl === s.id ? 'hl' : ''}`}>
          <span className="tag">{KIND_LABEL[s.kind] || s.kind}</span>
          <a className="grow ps-title" onClick={() => go({ name: 'item', topicId, params: { id: s.id, list: refs.map((r) => r.id) } }, { remember: true })} title="查看详细描述">{s.title}</a>
          <span className="muted small nowrap">{s.source} · {fmtTime(s.date).slice(0, 10)}</span>
          <a className="btn xs" href={s.url} target="_blank" rel="noreferrer" title="原文">↗</a>
        </div>
      ))}
    </div>
  );

  return (
    <div className="page fill">
      <div className="page-head"><BackButton /><h1>🏛 业务与技术全景图</h1><span className="sub">{t?.name}</span><span className="spacer" />
        {d && p?.pending ? <span className="tag t3" title="上次生成后新采集的资料">{p.pending} 条新资料</span> : null}
        {d && <button className="btn sm" disabled={ai.busy} onClick={() => build('update')} title="把上次之后新采集的资料补充进全景图">↻ 更新</button>}
        {d && <button className="btn sm ghost" disabled={ai.busy} onClick={() => build('rebuild')} title="根据全部资料重新生成">重建</button>}
        {d && <button className="btn sm primary" onClick={exp.open}>📤 导出 ▾</button>}
      </div>
      <Popover anchor={exp.anchor} onClose={exp.close} width={200}>
        {([['pptx', '📊 PowerPoint'], ['docx', '📝 Word'], ['md', '📄 Markdown'], ['html', '🌐 HTML']] as const).map(([f, l]) => <a key={f} className="menu-item" href={`/api/topics/${topicId}/panorama/export?format=${f}`} download onClick={() => exp.close()}>{l}</a>)}
      </Popover>
      {ai.status}
      {!p ? <div className="muted">正在加载…</div> : !d ? (
        <Empty icon="🏛" title="还没有全景图">
          <div>根据这个主题的基线资料与历次新动态（{p.pending} 条），勾勒它的业务领域与 ICT 技术领域全景：只填写资料能证实的信息，不知道的先留白。</div>
          <button className="btn primary" style={{ marginTop: 10 }} disabled={ai.busy || !p.pending} onClick={() => build('rebuild')}>🏛 建立全景图</button>
        </Empty>
      ) : (
        <PanelGrid id="panorama" panels={[
          { key: 'arch', icon: '🧩', title: '架构图（业务模块 / 技术支撑）', body: arch },
          { key: 'comments', icon: '💬', title: '评论（分层分级）', body: comments },
          { key: 'detail', icon: '📋', title: mod ? `详细信息 · ${mod.name}` : '详细信息', body: detail },
          { key: 'sources', icon: '🔗', title: `数据源（${refs.length}）`, body: sources },
        ]} />
      )}
      <PageHelp title="业务与技术全景图" guideAnchor="业务与技术全景图">
        <ul>
          <li>根据基线资料与历次新动态，为主题建档：上方是业务领域模块，下方按技术层列出 ICT 支撑模块。实线框为已确认（蓝）/ 部分确认（黄），虚线框为暂无确认信息（留白）。</li>
          <li>点模块：右上显示详细信息（已确认的描述、事实及其来源、相关厂商），右下列出数据源，可进入详细描述或打开原文。左下是分层分级的评论（整体 / 领域 / 模块），点评论跳到对应模块。</li>
          <li>四个面板都可以拖动分隔线调整大小、拖动标题交换位置、⤢ 或双击标题最大化（Esc 还原）、— 最小化到下方停靠栏；布局会被记住。</li>
          <li>“↻ 更新”把上次之后新采集的资料补充进来，“重建”根据全部资料重新生成；内容语言跟随“设置 → 外观 → 界面语言”。可导出为 PowerPoint、Word、Markdown、HTML。</li>
        </ul>
      </PageHelp>
    </div>
  );
}

function ModBox({ m, sel, onSel, sub }: { m: Mod; sel: string | null; onSel: (id: string) => void; sub?: boolean }) {
  return (
    <div className={`pa-mod st-${m.status} ${sel === m.id ? 'on' : ''} ${sub ? 'sub' : ''}`} onClick={() => onSel(m.id)} title={`${m.name} · ${STATUS[m.status]}${m.facts.length ? ` · ${m.facts.length} 条事实` : ''}`}>
      <span className="pm-name">{m.name}</span>{m.facts.length > 0 && <span className="pm-n">{m.facts.length}</span>}
    </div>
  );
}
