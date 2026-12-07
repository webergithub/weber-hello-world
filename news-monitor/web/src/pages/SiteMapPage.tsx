// 网站结构图: a graphical tree of a monitored website (sources with the “网站结构图” switch on).
// Nodes changed in the selected check carry a red corner badge (新 / 改 / 删 on the page itself, a count on collapsed
// branches); the strip of checks above the tree shows which checks found structure changes at all.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { GET, POST, Source } from '../api';
import { useApp, useEvent } from '../store';
import { BackButton, Empty, PageHelp } from '../components/ui';
import { fmtTime } from '../lib/format';
import { useTopic } from './TopicPages';
import { SITE_MAP_OK } from '../components/Suggest';

type Node = { key: string; parent: string | null; name: string; title: string; url: string; kind: string; status: string; change?: string; detail?: string; firstSeen?: string; lastChanged?: string };
type Scan = { id: number; runId: number | null; kind: string; at: string; pages: number; added: number; changed: number; removed: number };
type MapData = { source: { id: number; name: string; url: string }; scans: Scan[]; scanId: number | 'all' | null; nodes: Node[] };
type TNode = Node & { children: TNode[]; badge: number; total: number };

const BOX_W = 196; const BOX_H = 30; const COL_W = 250; const ROW_H = 40; const MAX_KIDS = 40;
const CH_LABEL: Record<string, string> = { new: '新', changed: '改', removed: '删' };
const CH_TEXT: Record<string, string> = { new: '新增', changed: '更新', removed: '移除' };

export function SiteMapPage({ topicId, params = {} }: { topicId: number; params?: Record<string, any> }) {
  const t = useTopic(topicId); const { go, toast } = useApp();
  const [sources, setSources] = useState<Source[]>([]);
  const [sid, setSid] = useState<number | null>(params.sourceId ?? null);
  const [scan, setScan] = useState<string>('');            // '' = latest, 'all', or a scan id
  const [data, setData] = useState<MapData | null>(null);
  const [busy, setBusy] = useState(false);
  const loadSources = () => GET<Source[]>(`/api/topics/${topicId}/sources`).then((all) => {
    const list = all.filter((s) => s.site_map); setSources(all);
    if (!list.some((s) => s.id === sid)) setSid(list[0]?.id ?? null);
  });
  useEffect(() => { loadSources(); }, [topicId]); // eslint-disable-line
  const load = () => { if (sid) GET<MapData>(`/api/sources/${sid}/sitemap${scan ? `?scan=${scan}` : ''}`).then(setData); else setData(null); };
  useEffect(load, [sid, scan]); // eslint-disable-line
  useEvent('run.progress', (r: any) => { if (r.status === 'done') { loadSources(); load(); } });
  const mapped = sources.filter((s) => s.site_map);
  const others = sources.filter((s) => !s.site_map && SITE_MAP_OK(s.type));

  const scanNow = async () => {
    if (!sid) return; setBusy(true);
    try { const r = await POST<{ total: number; added: number; changed: number; removed: number; pages: number; first: boolean }>(`/api/sources/${sid}/sitemap/scan`, {});
      toast(r.total ? 'success' : 'info', r.first ? `网站结构图已建立：${r.pages} 个页面` : `扫描完成：新增 ${r.added} · 更新 ${r.changed} · 移除 ${r.removed}`, { topicId, category: '网站结构' });
      setScan(''); load(); loadSources();
    } catch (e: any) { toast('warn', e.message, { topicId }); } finally { setBusy(false); }
  };
  const enable = async (s: Source) => { await POST('/api/sources/batch', { ids: [s.id], patch: { site_map: true } }); setSid(s.id); await loadSources(); };

  return (
    <div className="page fill">
      <div className="page-head"><BackButton /><h1>🗺 网站结构</h1><span className="sub">{t?.name}</span><span className="spacer" />
        {sid && <button className="btn" onClick={scanNow} disabled={busy}>{busy ? '扫描中…' : '↻ 立即扫描结构'}</button>}
      </div>
      {!mapped.length ? (
        <Empty icon="🗺" title="还没有开启网站结构图的监测源">
          <div>为官网等网站打开“网站结构图”：建立基线时绘制网站结构，之后每次检查用红色角标标出新增、更新、移除的页面。</div>
          {others.length > 0 && <div className="row" style={{ justifyContent: 'center', marginTop: 10, gap: 6, flexWrap: 'wrap' }}>{others.slice(0, 6).map((s) => <button key={s.id} className="btn sm" onClick={() => enable(s)}>为“{s.name}”开启</button>)}</div>}
          <div style={{ marginTop: 8 }}><a onClick={() => go({ name: 'sources', topicId })}>去监测范围设置 →</a></div>
        </Empty>
      ) : (
        <div className="sitemap-layout">
          <div className="card sitemap-sources">
            {mapped.map((s) => (
              <div key={s.id} className={`src-row ${sid === s.id ? 'on' : ''}`} onClick={() => { setSid(s.id); setScan(''); }}>
                <div className="row" style={{ flexWrap: 'nowrap' }}><b className="grow ellipsis" title={s.name}>{s.name}</b>{s.site_last_changes ? <span className="badge" title="最近一次扫描的结构变化">{s.site_last_changes}</span> : null}</div>
                <div className="muted small ellipsis" title={s.url}>{s.site_pages} 个页面 · {s.url.replace(/^https?:\/\//, '')}</div>
              </div>
            ))}
            {others.length > 0 && <div className="muted small" style={{ padding: '8px 10px' }}>其他 {others.length} 个网站未开启，可在“监测范围”的“网站结构图”列打开</div>}
          </div>
          <div className="sitemap-main">
            {data && <ScanStrip scans={data.scans} value={scan} onChange={setScan} current={data.scanId} />}
            {data && data.nodes.length > 1 ? <Tree key={`${sid}`} data={data} topicId={topicId} />
              : <div className="card" style={{ flex: 1 }}><Empty icon="🗺" title="结构图尚未建立">建立基线或下一次检查时会自动绘制；也可以点右上角“↻ 立即扫描结构”。</Empty></div>}
          </div>
        </div>
      )}
      <PageHelp title="网站结构" guideAnchor="网站结构图">
        <ul>
          <li>在“监测范围”中为官网等网站打开 <b>网站结构图</b>（新建任务时官网默认打开）。建立基线时按网址层级绘制网站结构：页面、栏目、文档和站点地图中的地址。</li>
          <li>每次检查会重新读取首页、主要栏目页和站点地图，把 <b>新增</b>、<b>更新</b>（新增 3 行以上内容，或站点地图更新时间变化）、<b>移除</b>（404 / 410）的页面用 <span className="sm-badge-demo">红色角标</span> 标出。</li>
          <li>上方的检查记录条显示每次检查是否有结构变化；点击某次检查查看那一次的变化，“全部变化”汇总所有检查。</li>
          <li>单击节点展开 / 收起，并在右侧查看详情（网址、首次发现、变化历史、对应的采集内容）；收起的栏目上红色数字是其下的变化数。滚轮滚动，Ctrl+滚轮缩放，“适应”缩放到画布宽度。</li>
        </ul>
      </PageHelp>
    </div>
  );
}

function ScanStrip({ scans, value, onChange, current }: { scans: Scan[]; value: string; onChange: (v: string) => void; current: number | 'all' | null }) {
  if (!scans.length) return null;
  const tot = (s: Scan) => s.added + s.changed + s.removed;
  return (
    <div className="scan-strip">
      <span className="muted small" style={{ flexShrink: 0 }}>检查记录</span>
      <button className={`scan-chip ${current === 'all' ? 'on' : ''}`} onClick={() => onChange('all')} title="自基线以来的全部变化">全部变化</button>
      {scans.slice(0, 40).map((s, i) => (
        <button key={s.id} className={`scan-chip ${current === s.id ? 'on' : ''}`} onClick={() => onChange(i === 0 ? '' : String(s.id))}
          title={`${fmtTime(s.at)} ${s.kind === 'baseline' ? '建立结构图' : '检查'}：${s.pages} 个页面；新增 ${s.added} · 更新 ${s.changed} · 移除 ${s.removed}`}>
          {s.kind === 'baseline' ? '基线 ' : ''}{fmtTime(s.at).slice(5)}
          {tot(s) ? <span className="dot-badge">{tot(s)}</span> : <span className="ok-mark">✓</span>}
        </button>
      ))}
    </div>
  );
}

function Tree({ data, topicId }: { data: MapData; topicId: number }) {
  const { go } = useApp();
  const root = useMemo(() => buildTree(data.nodes), [data]);
  const [open, setOpen] = useState<Set<string>>(() => defaultOpen(root));
  const [more, setMore] = useState<Set<string>>(new Set());
  const [sel, setSel] = useState<TNode | null>(null);
  const [zoom, setZoom] = useState(1);
  const fitted = useRef(false);
  const [q, setQ] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { setOpen(defaultOpen(root)); }, [root]);
  // search: open the ancestors of matching nodes
  const hits = useMemo(() => { if (!q.trim()) return new Set<string>(); const k = q.trim().toLowerCase(); const out = new Set<string>(); walk(root, (n) => { if (`${n.name} ${n.title} ${n.url}`.toLowerCase().includes(k)) out.add(n.key); }); return out; }, [q, root]);
  useEffect(() => { if (!hits.size) return; const o = new Set(open); const byKey = index(root); for (const k of hits) { let p = byKey.get(k)?.parent; while (p) { o.add(p); p = byKey.get(p)?.parent ?? null; } } setOpen(o); }, [hits]); // eslint-disable-line

  const lay = useMemo(() => layout(root, open, more), [root, open, more]);
  const fit = () => { const w = box.current?.clientWidth || 0; setZoom(w ? Math.min(1, Math.max(0.45, +((w - 8) / lay.width).toFixed(2))) : 1); box.current?.scrollTo({ left: 0, top: 0 }); };
  useEffect(() => { if (!fitted.current && box.current) { fitted.current = true; fit(); } }); // fit the first view to the canvas width
  const toggle = (n: TNode) => { if (!n.children.length) return; const o = new Set(open); if (o.has(n.key)) o.delete(n.key); else o.add(n.key); setOpen(o); };
  const onWheel = (e: React.WheelEvent) => { if (!e.ctrlKey) return; e.preventDefault(); setZoom((z: number) => Math.min(2, Math.max(0.4, +(z * (e.deltaY < 0 ? 1.1 : 0.9)).toFixed(2)))); };
  const changedCount = root.badge;

  return (
    <div className="sitemap-tree-wrap">
      <div className="card sitemap-canvas">
        <div className="sitemap-tools">
          <input className="input sm" style={{ width: 150 }} placeholder="查找页面…" value={q} onChange={(e) => setQ(e.target.value)} />
          {q && <span className="muted small">{hits.size} 个匹配</span>}
          <span className="muted small">{root.total} 个节点{changedCount ? <>，<b style={{ color: 'var(--danger)' }}>{changedCount} 处变化</b></> : '，本次无变化'}</span>
          <span className="grow" />
          <span className="legend"><b className="sm-badge-demo">新</b>新增 <b className="sm-badge-demo">改</b>更新 <b className="sm-badge-demo">删</b>移除</span>
          <button className="btn xs" onClick={() => setOpen(allKeys(root))}>展开全部</button>
          <button className="btn xs" onClick={() => setOpen(defaultOpen(root))}>收起</button>
          <button className="btn xs" onClick={() => setZoom((z: number) => Math.max(0.4, +(z - 0.1).toFixed(2)))}>－</button>
          <span className="small muted" style={{ width: 38, textAlign: 'center' }}>{Math.round(zoom * 100)}%</span>
          <button className="btn xs" onClick={() => setZoom((z: number) => Math.min(2, +(z + 0.1).toFixed(2)))}>＋</button>
          <button className="btn xs" onClick={fit} title="缩放到画布宽度">适应</button>
        </div>
        <div className="sitemap-scroll" ref={box} onWheel={onWheel}>
          <svg width={lay.width * zoom} height={lay.height * zoom} className="sitemap-svg">
            <g transform={`scale(${zoom})`}>
              {lay.links.map((l, i) => <path key={i} d={`M${l.x1},${l.y1} C${l.x1 + 30},${l.y1} ${l.x2 - 30},${l.y2} ${l.x2},${l.y2}`} className={`sm-link ${l.hot ? 'hot' : ''}`} />)}
              {lay.items.map((it) => it.more ? (
                <g key={it.key} transform={`translate(${it.x},${it.y})`} className="sm-more" onClick={() => setMore(new Set([...more, it.parentKey!]))}>
                  <rect width={BOX_W} height={BOX_H} rx={8} /><text x={12} y={19}>… 还有 {it.more} 个，点击显示</text>
                </g>
              ) : (
                <g key={it.n!.key} transform={`translate(${it.x},${it.y})`} className={`sm-node k-${it.n!.kind} ${it.n!.status === 'gone' ? 'gone' : ''} ${it.n!.change ? `ch-${it.n!.change}` : ''} ${sel?.key === it.n!.key ? 'sel' : ''} ${hits.has(it.n!.key) ? 'hit' : ''}`}
                  onClick={() => { setSel(it.n!); toggle(it.n!); }}>
                  <title>{`${it.n!.title || it.n!.name}\n${it.n!.url || '（栏目）'}${it.n!.change ? `\n${CH_TEXT[it.n!.change]}：${it.n!.detail}` : ''}`}</title>
                  <rect width={BOX_W} height={BOX_H} rx={8} />
                  <text x={10} y={19} className="sm-label">{icon(it.n!)} {clip(it.n!.key === '/' ? it.n!.name : it.n!.title && it.n!.children.length === 0 ? it.n!.title : it.n!.name, it.n!.children.length ? 21 : 27)}</text>
                  {it.n!.children.length > 0 && <text x={BOX_W - 12} y={19} className="sm-caret" textAnchor="end">{open.has(it.n!.key) ? '‹' : `${it.n!.total - 1} ›`}</text>}
                  {(it.n!.change || (it.n!.badge > 0 && !open.has(it.n!.key))) && (
                    <g transform={`translate(${BOX_W - 4},-4)`} className="sm-badge">
                      <circle r={it.n!.change ? 9 : 10} /><text y={4} textAnchor="middle">{it.n!.change ? CH_LABEL[it.n!.change] : it.n!.badge > 99 ? '99+' : it.n!.badge}</text>
                    </g>
                  )}
                  {!it.n!.change && it.n!.badge > 0 && open.has(it.n!.key) && <circle cx={BOX_W - 4} cy={-2} r={4} className="sm-dot" />}
                </g>
              ))}
            </g>
          </svg>
        </div>
      </div>
      <NodeDetail sourceId={data.source.id} n={sel} topicId={topicId} go={go} />
    </div>
  );
}

function NodeDetail({ sourceId, n, topicId, go }: { sourceId: number; n: TNode | null; topicId: number; go: any }) {
  const [h, setH] = useState<{ page: any; changes: { change: string; detail: string; at: string }[]; item: { id: number; title: string } | null } | null>(null);
  useEffect(() => { setH(null); if (n?.url) GET(`/api/sources/${sourceId}/sitemap/node?url=${encodeURIComponent(n.url)}`).then(setH); }, [n?.url, sourceId]);
  if (!n) return <div className="card sitemap-detail muted small">单击节点查看详情：网址、首次发现时间、变化历史和对应的采集内容。</div>;
  return (
    <div className="card sitemap-detail">
      <div style={{ fontWeight: 600, marginBottom: 6, wordBreak: 'break-all' }}>{icon(n)} {n.title || n.name}</div>
      {n.change && <div className={`sm-chg ch-${n.change}`}>{CH_TEXT[n.change]}：{n.detail}</div>}
      {n.url ? <a className="small" href={n.url} target="_blank" rel="noreferrer" style={{ wordBreak: 'break-all' }}>{n.url}</a> : <div className="muted small">栏目（由下级页面的网址推断）</div>}
      <div className="kv small" style={{ marginTop: 8 }}>
        <span>下级页面</span><b>{n.total - 1}</b>
        {n.badge > 0 && <><span>本次变化</span><b style={{ color: 'var(--danger)' }}>{n.badge}</b></>}
        {h?.page && <><span>首次发现</span><b>{fmtTime(h.page.first_seen)}</b><span>最近变化</span><b>{fmtTime(h.page.last_changed)}</b><span>状态</span><b>{h.page.status === 'gone' ? '已无法访问' : '正常'}</b></>}
      </div>
      {h?.item && <button className="btn xs" style={{ marginTop: 8 }} onClick={() => go({ name: 'item', topicId, params: { id: h.item!.id } }, { remember: true })}>查看采集内容 ›</button>}
      {h && h.changes.length > 0 && (
        <>
          <div className="section-rule" style={{ marginTop: 12 }}>变化历史</div>
          {h.changes.map((c, i) => <div key={i} className="small" style={{ padding: '3px 0' }}><span className={`sm-chg-tag ch-${c.change}`}>{CH_TEXT[c.change]}</span> {fmtTime(c.at)} <span className="muted">{c.detail}</span></div>)}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- tree helpers
function buildTree(nodes: Node[]): TNode {
  const m = new Map<string, TNode>(); for (const n of nodes) m.set(n.key, { ...n, children: [], badge: 0, total: 1 });
  let root: TNode | undefined;
  for (const n of m.values()) { if (n.parent === null) root = n; else m.get(n.parent)?.children.push(n); }
  const fin = (n: TNode): void => {
    for (const c of n.children) fin(c);
    n.badge = (n.change ? 1 : 0) + n.children.reduce((s, c) => s + c.badge, 0);
    n.total = 1 + n.children.reduce((s, c) => s + c.total, 0);
    n.children.sort((a, b) => Number(b.badge > 0) - Number(a.badge > 0) || Number(b.children.length > 0) - Number(a.children.length > 0) || a.name.localeCompare(b.name));
  };
  root = root || { key: '/', parent: null, name: '/', title: '', url: '', kind: 'section', status: 'ok', children: [], badge: 0, total: 1 };
  fin(root);
  return root;
}
function walk(n: TNode, f: (n: TNode) => void) { f(n); for (const c of n.children) walk(c, f); }
function index(root: TNode) { const m = new Map<string, TNode>(); walk(root, (n) => m.set(n.key, n)); return m; }
function allKeys(root: TNode) { const s = new Set<string>(); walk(root, (n) => { if (n.children.length) s.add(n.key); }); return s; }
/** open the first two levels and every branch that holds a change */
function defaultOpen(root: TNode) {
  const s = new Set<string>([root.key]);
  for (const c of root.children) if (c.children.length && root.children.length <= 12) s.add(c.key);
  walk(root, (n) => { if (n.badge > 0 && n.children.length) s.add(n.key); });
  return s;
}
type Item = { key: string; x: number; y: number; n?: TNode; more?: number; parentKey?: string };
function layout(root: TNode, open: Set<string>, more: Set<string>) {
  const items: Item[] = []; const links: { x1: number; y1: number; x2: number; y2: number; hot: boolean }[] = [];
  let row = 0; let maxDepth = 0; const PAD = 14;
  const place = (n: TNode, depth: number): number => {
    maxDepth = Math.max(maxDepth, depth);
    const x = PAD + depth * COL_W;
    if (open.has(n.key) && n.children.length) {
      const kids = more.has(n.key) ? n.children : n.children.slice(0, MAX_KIDS);
      const ys = kids.map((c) => place(c, depth + 1));
      if (kids.length < n.children.length) { const y = PAD + row * ROW_H; row++; items.push({ key: `${n.key}#more`, x: x + COL_W, y, more: n.children.length - kids.length, parentKey: n.key }); ys.push(y); }
      const y = (ys[0] + ys[ys.length - 1]) / 2;
      items.push({ key: n.key, x, y, n });
      kids.forEach((c, i) => links.push({ x1: x + BOX_W, y1: y + BOX_H / 2, x2: x + COL_W, y2: ys[i] + BOX_H / 2, hot: c.badge > 0 }));
      if (kids.length < n.children.length) links.push({ x1: x + BOX_W, y1: y + BOX_H / 2, x2: x + COL_W, y2: ys[ys.length - 1] + BOX_H / 2, hot: false });
      return y;
    }
    const y = PAD + row * ROW_H; row++;
    items.push({ key: n.key, x, y, n });
    return y;
  };
  place(root, 0);
  return { items, links, width: PAD * 2 + maxDepth * COL_W + BOX_W + 16, height: PAD * 2 + row * ROW_H };
}
const icon = (n: TNode) => (n.key === '/' ? '🌐' : n.kind === 'doc' ? '📄' : n.status === 'gone' ? '⛔' : n.children.length ? '📁' : '📃');
/** clip to n “units” (CJK counts 2) so labels fit the box */
const clip = (s: string, n: number) => { let u = 0; let out = ''; for (const ch of String(s || '')) { u += /[\u2e80-\uffff]/.test(ch) ? 2 : 1; if (u > n) return out + '…'; out += ch; } return out; };
