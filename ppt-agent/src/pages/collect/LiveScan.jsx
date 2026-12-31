import React, { useEffect, useRef, useState } from 'react';
import EtaLine from '../../ui/Eta';
import { api, assetUrl } from '../../lib/api';
import { STATUS_LABEL, THEME_LABEL, isActive, fileName } from '../../lib/format';
import { useApp } from '../../app/ctx';
import { useLive } from '../../lib/liveStore';
import { renderMarkdown } from '../../lib/md';
import { HtmlSlide } from '../viewer/SlidePreview';
import { drillTask } from '../../ui/DrillDialog';

const MIN_SHOW_MS = 650; // 每页至少展示的时长（只影响动画节奏，不拖慢解析）
const MAX_WAIT_MS = 2500; // 等待页面图片加载的最长时间

// 一页用到的图片：真实截图，或内置版式中的背景与图片
function imagesOf(scan) {
  const d = scan && scan.detail;
  if (!d) return [];
  if (d.thumb) return [assetUrl('thumb', d.thumb)];
  const l = d.layout;
  if (!l) return [];
  const out = [];
  if (l.bg && l.bg.image) out.push(assetUrl('media', l.bg.image));
  for (const it of l.items || []) { if (it.src) out.push(assetUrl('media', it.src)); if (it.poster) out.push(assetUrl('media', it.poster)); }
  return out;
}
const loaded = new Set();
function preload(urls) {
  return Promise.all(urls.map((u) => (loaded.has(u) ? null : new Promise((res) => { const im = new Image(); im.onload = im.onerror = () => { loaded.add(u); res(); }; im.src = u; }))));
}

// 解析动态：用扫描线动画逐页展示正在解析的页面、提取的文字、生成的 Markdown 与标签标注
export default function LiveScan({ taskId, onPick, lock = false }) {
  const app = { ...useApp(), ...useLive() }; // v3.23：实时任务 / 进度来自 liveStore
  const running = app.tasks.find((t) => isActive(t));
  const id = taskId || (running && running.id) || (app.tasks[0] && app.tasks[0].id);
  const t = app.tasks.find((x) => x.id === id);
  const p = (id && app.progress[id]) || {};
  const scans = p.scans || [];
  // 按事件序号（seq）记录正在展示的页面：scans 只保留最近若干条，按下标记录会在数组滚动时错位（反复刷新 / 跳页）
  const [showSeq, setShowSeq] = useState(null);
  const shownAt = useRef(0);
  const lastSeq = useRef(0);
  useEffect(() => { setShowSeq(scans.length ? scans[scans.length - 1].seq : null); shownAt.current = Date.now(); }, [id]);
  let cursor = scans.findIndex((x) => x.seq === showSeq);
  if (cursor < 0) { cursor = scans.findIndex((x) => x.seq > (showSeq || 0)); if (cursor < 0) cursor = scans.length - 1; }
  cursor = Math.max(0, cursor);
  const cur = scans[cursor];
  const newest = scans.length ? scans[scans.length - 1].seq : 0;
  // 当前页的图片全部加载完成（或超时）后才算“就绪”，避免页面显示不完整就切到下一页
  const [ready, setReady] = useState(true);
  useEffect(() => {
    let off = false;
    const urls = imagesOf(cur);
    if (!urls.length || urls.every((u) => loaded.has(u))) { setReady(true); return undefined; }
    setReady(false);
    const t0 = setTimeout(() => { if (!off) setReady(true); }, MAX_WAIT_MS);
    preload(urls).then(() => { if (!off) setReady(true); });
    // 预取下一页的图片
    const next = scans[cursor + 1];
    if (next) preload(imagesOf(next));
    return () => { off = true; clearTimeout(t0); };
  }, [cur && cur.seq]);
  // 展示队列：每页至少停留一段时间（从该页显示时起算，新事件到来不会重置计时）；积压多时逐步缩短停留时间平滑追赶，不整段跳过
  useEffect(() => {
    if (!ready || !cur) return undefined;
    const next = scans[cursor + 1];
    if (!next) return undefined;
    const backlog = scans.length - 1 - cursor;
    const minShow = backlog > 40 ? 180 : backlog > 20 ? 260 : backlog > 8 ? 400 : MIN_SHOW_MS;
    const wait = Math.max(0, minShow - (Date.now() - shownAt.current));
    const timer = setTimeout(() => { shownAt.current = Date.now(); setShowSeq(next.seq); }, wait);
    return () => clearTimeout(timer);
  }, [cur && cur.seq, newest, ready]);
  useEffect(() => { if (cur) lastSeq.current = cur.seq; }, [cur]);
  const tags = (p.tagFeed || []).slice(-12).reverse();
  const recent = scans.slice(Math.max(0, cursor - 9), cursor + 1).reverse();
  const filePct = t && t.total ? Math.round(((p.index ? p.index - 1 : 0) + (cur && cur.slideTotal ? cur.slide / cur.slideTotal : 0)) / t.total * 100) : 0;

  if (!t) return <div className="empty-tip">还没有任务</div>;
  return (
    <div className="livescan">
      <div className="ls-top">
        {lock ? <b>#{t.id} {t.name}</b> : <select className="input" value={id} onChange={(e) => onPick(Number(e.target.value))}>
          {app.tasks.map((x) => <option key={x.id} value={x.id}>#{x.id} {x.name}（{STATUS_LABEL[x.status] || x.status}）</option>)}
        </select>}
        <span className={`status s-${t.status}`}>{STATUS_LABEL[t.status]}</span>
        <div className="ls-prog"><div className="progress big"><div style={{ width: `${t.status === 'done' ? 100 : filePct}%` }} /></div></div>
        <span className="small num-link" onClick={() => drillTask(app, t, '已处理文档')}>文件 {p.index || (t.status === 'done' ? t.total : 0)}/{t.total || p.total || '?'}</span>
        {t.eta && <EtaLine eta={t.eta} />}
        {t.status === 'running' && <button className="btn small" onClick={() => api.pauseTask(t.id)}>⏸ 暂停</button>}
        {t.status === 'pausing' && <button className="btn small" disabled>⏸ 暂停中…</button>}
        {['paused', 'interrupted'].includes(t.status) && <button className="btn small primary" onClick={() => app.startParse(t.id, 'resume')}>▶ 继续</button>}
        {t.status === 'draft' && <button className="btn small primary" onClick={() => app.startParse(t.id)}>▶ 开始解析</button>}
      </div>
      {!cur ? (
        isActive(t) || t.status === 'pending' || t.status === 'draft' ? (
          <div className="empty-tip">{isActive(t) ? (p.stage === 'scanning' && p.scan ? `正在扫描目录：已检查 ${p.scan.dirs} 个目录，发现 ${p.scan.found} 个文档…` : '等待解析开始…') : t.status === 'pending' ? `排队中：第 ${t.queuePos || '?'} 位，前面的任务完成后自动开始。` : '开始解析后，这里会以动画实时展示每一页的扫描读取过程、生成的 Markdown 与标签标注结果。'}</div>
        ) : (
          <div className="ls-summary">
            <div className="lss-title"><span className={`status s-${t.status}`}>{STATUS_LABEL[t.status]}</span> <b>#{t.id} {t.name}</b></div>
            <div className="lss-cards">
              {[['文档总数', t.total, null], ['已解析', t.parsed, ['parsed']], ['已解析过', t.skipped, ['skipped']], ['重复', t.duplicate, ['duplicate']], ['失败', t.failed, ['failed']]].map(([k, v, acts]) => (
                <div key={k} className="card drill" onClick={() => drillTask(app, t, k, acts)}><div className="card-v">{v || 0}</div><div className="card-k">{k}</div></div>
              ))}
            </div>
            {t.message && <div className="muted small">{t.message}</div>}
            <div className="row center">
              <button className="btn" onClick={() => app.go({ type: 'monitor', tab: 'history', taskId: t.id })}>查看解析历史</button>
              <button className="btn" onClick={() => app.go({ type: 'task', id: t.id, back: lock ? undefined : true })}>任务概览</button>
              <button className="btn primary" onClick={() => app.startParse(t.id, ['paused', 'interrupted'].includes(t.status) ? 'resume' : 'start')}>{['paused', 'interrupted'].includes(t.status) ? '▶ 从断点继续' : '↻ 重新扫描'}</button>
            </div>
          </div>
        )
      ) : (
        <div className="ls-body">
          <div className="ls-left">
            <div className="ls-file">📄 <b>{fileName(cur.file)}</b> <span className="muted small">第 {cur.slide}/{cur.slideTotal} {cur.unit || '页'}</span>
              {cur.detail && cur.kind !== 'word' && <span className={`tag theme-${cur.detail.theme}`}>{THEME_LABEL[cur.detail.theme]}</span>}
              <span className="spacer" /><button className="btn tiny" title={cur.file} onClick={() => api.showItem(cur.file)}>📂 在资源管理器中显示</button></div>
            <div className="ls-stage" style={{ '--ratio': cur.detail && cur.detail.layout ? cur.detail.layout.w / cur.detail.layout.h : 16 / 9 }}>
              <div key={cur.seq} data-seq={cur.seq} className={`ls-slide ${cur.kind === 'word' || cur.kind === 'pdf' ? 'doc' : ''}`}>
                {cur.detail && cur.detail.thumb ? <img className="ls-shot" src={assetUrl('thumb', cur.detail.thumb)} alt={cur.title} draggable={false} />
                  : cur.detail && cur.detail.layout ? <HtmlSlide layout={cur.detail.layout} />
                  : <div className="ls-doc"><div className="ls-doc-title">{cur.title}</div>{String((cur.detail && cur.detail.text) || '').split('\n').slice(0, 14).map((l, i) => <div key={i}>{l}</div>)}</div>}
                <div className={`scanline ${isActive(t) || cursor < scans.length - 1 ? 'on' : ''}`} />
                <div className="ls-badge">扫描第 {cur.slide} {cur.unit || '页'}{cur.detail && cur.detail.thumb ? ' · 真实页面' : cur.kind === 'pdf' ? ' · PDF 文字' : cur.kind !== 'word' ? ' · 版式预览' : ''}</div>
                {!ready && <div className="ls-loading">页面加载中…</div>}
              </div>
            </div>
            <div className="ls-mini">
              <div className="lp-row"><span>本文件</span><div className="progress"><div style={{ width: `${(cur.slide / cur.slideTotal) * 100}%` }} /></div><span>{cur.slide}/{cur.slideTotal}</span></div>
            </div>
            <div className="ls-strip">
              {recent.map((x, i) => (
                <div key={x.seq} className={`ls-chip ${i === 0 ? 'now' : ''}`} title={x.title}>
                  <span className="n">{x.slide}</span><span className="t">{x.title || '（无标题）'}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="ls-right">
            <div className="pane">
              <div className="pane-head">🔍 提取的文字{cur.detail && cur.detail.media && cur.detail.media.length ? ` · 🎬 ${cur.detail.media.map((m) => `${m.name}（字幕 ${m.subtitles} 段）`).join('，')}` : ''}</div>
              <div key={cur.seq} className="pane-body ls-text">
                <div className="ls-line title">{cur.title || '（无标题）'}</div>
                {String((cur.detail && cur.detail.text) || '').split('\n').filter(Boolean).slice(0, 60).map((l, i) => <div key={i} className="ls-line" style={{ animationDelay: `${Math.min(i, 16) * 40}ms` }}>{l}</div>)}
                {cur.detail && cur.detail.notes && <div className="ls-line notes" style={{ animationDelay: '300ms' }}>🗣 {cur.detail.notes}</div>}
              </div>
            </div>
            <div className="pane">
              <div className="pane-head">📝 生成的 Markdown</div>
              <div key={cur.seq} className="pane-body md ls-md" dangerouslySetInnerHTML={{ __html: renderMarkdown((cur.detail && cur.detail.md) || '') }} />
            </div>
            <div className="pane">
              <div className="pane-head">🏷 标签标注 <span className="muted small">（文件解析完成后统一计算）</span></div>
              <div className="pane-body">
                {!tags.length && <div className="muted small">等待本任务的文件完成后进行标签标注…</div>}
                {tags.map((g) => (
                  <div key={g.seq} className="ls-tagrow">
                    <div className="small"><b>{fileName(g.file)}</b> <span className="tag accent">{g.category}</span></div>
                    <div>{g.tags.map((x, i) => <span key={x} className="tag pop" style={{ animationDelay: `${i * 35}ms` }}>{x}</span>)}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
