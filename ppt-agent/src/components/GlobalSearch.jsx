import React, { useEffect, useRef, useState } from 'react';
import { api, on } from '../api';
import { locate } from '../locate';

// 全局搜索（v3.39）：帮助按钮下方的搜索框（Ctrl+K），在菜单 / 设置、列表清单、生成内容三部分中查找，点击结果直接定位。
// 索引在主进程（electron/core/appindex.js）；打开时增量更新，更新期间先用已有索引给出结果。
const PARTS = [['ui', '⚙️', '菜单与设置'], ['list', '📋', '列表数据'], ['gen', '✨', '生成内容']];
const RECENT = 'ppta.gs.recent';
const recent = () => { try { return JSON.parse(localStorage.getItem(RECENT) || '[]'); } catch { return []; } };
const MEMO = { q: '', part: '', kind: '', cur: 0 };

/** 命中的关键词高亮 */
function Mark({ text, q }) {
  const ts = q.trim().split(/\s+/).filter(Boolean).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!ts.length || !text) return text || null;
  return String(text).split(new RegExp(`(${ts.join('|')})`, 'ig')).map((x, i) => (i % 2 ? <mark key={i}>{x}</mark> : x));
}

export default function GlobalSearch({ app, push, onClose }) {
  const [q, setQS] = useState(MEMO.q);
  const [part, setPartS] = useState(MEMO.part);
  const [kind, setKindS] = useState(MEMO.kind);
  const [cur, setCurS] = useState(MEMO.cur);
  const [limit, setLimit] = useState(60);
  const [res, setRes] = useState(null);
  const [sync, setSync] = useState(null);
  const seq = useRef(0);
  const box = useRef(null);
  const input = useRef(null);
  const setCur = (n) => { MEMO.cur = n; setCurS(n); };
  const setQ = (v) => { MEMO.q = v; setQS(v); setCur(0); setLimit(60); if (part) setPart(''); };
  const setPart = (p) => { MEMO.part = p; MEMO.kind = ''; setPartS(p); setKindS(''); setCur(0); setLimit(60); };
  const setKind = (k) => { MEMO.kind = k; setKindS(k); setCur(0); setLimit(60); };
  const load = async () => {
    const no = ++seq.current;
    if (!q.trim()) { setRes(null); return; }
    try {
      if (part && !(res && res.q === q)) { const all = await api.gsSearch(q, { limit: 6 }); if (no !== seq.current) return; setRes(all); } // 重新打开时保留了分类：其他分类的数量也要有
      const r = await api.gsSearch(q, part ? { part, kind: kind || null, limit } : { limit: 6 }); if (no === seq.current) setRes((o) => (part && o ? { ...r, parts: { ...o.parts, ...r.parts } } : r)); } catch (e) { if (no === seq.current) app.toast(e.message, 'error', { cat: '全局搜索' }); }
  };
  const loadRef = useRef(load); loadRef.current = load;
  useEffect(() => { const t = setTimeout(load, 120); return () => clearTimeout(t); }, [q, part, kind, limit]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    api.gsSync(push).catch(() => {});
    if (input.current) input.current.select();
    return on('appIndex', (e) => { setSync(e.busy ? e : null); if (!e.busy && e.changed) loadRef.current(); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = PARTS.filter(([p]) => !part || p === part).map(([p, icon, label]) => ({ p, icon, label, ...((res && res.parts[p]) || { total: 0, rows: [], kinds: [] }) }));
  const rows = shown.flatMap((x) => x.rows);
  const at = Math.min(cur, Math.max(0, rows.length - 1));
  const open = async (r) => {
    const word = q.trim();
    try { localStorage.setItem(RECENT, JSON.stringify([word, ...recent().filter((x) => x !== word)].slice(0, 8))); } catch { /* ignore */ }
    onClose(); // 先关闭：等主进程返回再关，会把期间重新打开的面板关掉
    let to;
    try { to = await api.gsOpen({ part: r.part, kind: r.kind, ref: r.ref }); } catch (e) { app.toast(e.message, 'error', { cat: '全局搜索' }); return; }
    if (!to) { app.toast(`「${r.title}」已不存在`, 'warn', { cat: '全局搜索' }); return; }
    if (to.act === 'feedback') { app.openFeedback(); return; }
    const ok = await locate(to, app, word);
    if (ok === false) app.toast(`已打开所在页面，当前没有显示「${r.title}」`, 'info', { cat: '全局搜索' });
  };
  const key = (e) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (part) setPart(''); else onClose(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (rows.length) setCur((at + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length); return; }
    if (e.key === 'Enter' && rows[at]) { e.preventDefault(); open(rows[at]); }
  };
  useEffect(() => { const el = box.current && box.current.querySelector('.gq-row.on'); if (el) el.scrollIntoView({ block: 'nearest' }); }, [at, res]);
  let i = -1;
  const total = res ? PARTS.reduce((n, [p]) => n + ((res.parts[p] || {}).total || 0), 0) : 0;
  const one = part ? shown[0] : null;
  return (
    <div className="gq-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="gq" role="dialog" aria-label="全局搜索" onKeyDown={key}>
        <div className="gq-in"><span className="gq-ic">🔎</span><input ref={input} autoFocus value={q} placeholder="搜索菜单、设置、列表、生成内容" onChange={(e) => setQ(e.target.value)} />
          {sync && <span className="wait-tip"><span className="spin" /><span className="wait-tip-t">正在更新索引：{sync.label}{sync.n ? ` ${sync.n}` : ''}</span></span>}
          {q && <button className="icon-btn" title="清空" onClick={() => { setQ(''); input.current.focus(); }}>✕</button>}</div>
        {res && q.trim() && <div className="gq-parts">
          <button className={!part ? 'on' : ''} onClick={() => setPart('')}>全部 {total}</button>
          {PARTS.map(([p, icon, label]) => <button key={p} className={part === p ? 'on' : ''} disabled={!((res.parts[p] || {}).total)} onClick={() => setPart(p)}>{icon} {label} {(res.parts[p] || {}).total || 0}</button>)}
        </div>}
        {one && one.kinds.length > 1 && <div className="gq-kinds">
          <button className={!kind ? 'on' : ''} onClick={() => setKind('')}>全部</button>
          {one.kinds.map((k) => <button key={k.kind} className={kind === k.kind ? 'on' : ''} onClick={() => setKind(k.kind)}>{k.icon} {k.label} {k.n}{k.more ? '+' : ''}</button>)}
        </div>}
        <div className="gq-list" ref={box}>
          {!q.trim() && (recent().length ? <><div className="gq-sec">最近搜索</div><div className="gq-recent">{recent().map((x) => <button key={x} className="btn small" onClick={() => { setQ(x); input.current.focus(); }}>{x}</button>)}</div></> : null)}
          {q.trim() && res && !rows.length && <div className="empty-tip">没有找到“{q.trim()}”</div>}
          {q.trim() && shown.filter((x) => x.rows.length).map((x) => (
            <React.Fragment key={x.p}>
              {!part && <div className="gq-sec">{x.icon} {x.label}{x.total > x.rows.length && <span className="link" onClick={() => setPart(x.p)}>全部 {x.total} 条 ›</span>}</div>}
              {x.rows.map((r) => {
                i += 1; const n = i;
                const label = r.kind === 'ui' ? '' : (x.kinds.find((k) => k.kind === r.kind) || {}).label;
                return (
                  <div key={`${r.kind}:${r.ref}`} className={`gq-row ${n === at ? 'on' : ''}`} data-ref={r.ref} onMouseMove={() => { if (n !== at) setCur(n); }} onClick={() => open(r)}>
                    <span className="gq-ic">{r.icon}</span>
                    <div className="gq-main">
                      <div className="gq-t"><Mark text={r.title} q={q} />{r.kind === 'ui' && r.note && <span className="muted small"> <Mark text={r.note} q={q} /></span>}</div>
                      <div className="gq-s" title={r.sub}><Mark text={r.sub} q={q} />{r.kind !== 'ui' && r.note && <span> · <Mark text={r.note} q={q} /></span>}</div>
                    </div>
                    {label && <span className="tag tiny">{label}</span>}
                  </div>
                );
              })}
            </React.Fragment>
          ))}
          {one && !kind && one.total > one.rows.length && one.rows.length >= limit && <div className="gq-more"><button className="btn small" onClick={() => setLimit(limit + 100)}>继续显示（{one.rows.length} / {one.total}）</button></div>}
          {one && kind && ((one.kinds.find((k) => k.kind === kind) || {}).n || 0) > one.rows.length && <div className="gq-more"><button className="btn small" onClick={() => setLimit(limit + 100)}>继续显示（{one.rows.length} / {one.kinds.find((k) => k.kind === kind).n}）</button></div>}
        </div>
      </div>
    </div>
  );
}
