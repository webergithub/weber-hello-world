import React, { useEffect, useState } from 'react';
import { api, on } from '../../lib/api';
import { fmtTime } from '../../lib/format';
import { useApp } from '../../app/ctx';
import DataTable from '../../ui/DataTable';
import { usePageData } from '../../lib/usePageData';
import { WaitBtn, jobWait, useJobs } from '../../ui/waits';

// LLMWiki 炼丹 → ✍ 写作经验（v3.40）：炼丹时从每份 PPT 提炼的写法；写 PPT 时按主题与页型借鉴
const MEMO = { view: 'sum', topic: '', probe: null, role: '' };
const RESULT = { kept: '已采用', redo: '被重写', '': '写作中' };

export default function CraftPanel({ wait, onIngest }) {
  const app = useApp();
  const [view, setViewS] = useState(MEMO.view);
  const setView = (v) => { MEMO.view = v; setViewS(v); };
  const [role, setRoleS] = useState(MEMO.role);
  const setRole = (r) => { MEMO.role = r; setRoleS(r); };
  const [detail, setDetail] = useState(null);
  const od = usePageData('wiki.craft', () => api.craftOverview(), { ver: 'wiki', light: true });
  const o = od.data;
  const job = useJobs().find((x) => x.kind === 'craft');
  const run = !!job; // 提炼结束后更新
  useEffect(() => { if (!run) od.reload(); }, [run]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => on('wiki', (s) => { if (s && !s.job) od.reload(); }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const show = (id) => api.craftDetail(id).then((d) => (d ? setDetail(d) : app.toast('这条写法已不存在', 'warn'))).catch((e) => app.toast(e.message, 'error'));
  // 全局搜索定位：view.craftId
  const sent = app.view && app.view.type === 'llmwiki' ? app.view.craftId : null;
  useEffect(() => { if (sent) show(sent); }, [sent, app.view && app.view.at]); // eslint-disable-line react-hooks/exhaustive-deps
  const build = () => api.craftBuild().then((r) => app.toast(`已重新提炼 ${r.done} 份 PPT 的写法`, 'info', { cat: 'LLMWiki' })).catch((e) => app.toast(e.message, 'error'));
  const n = (v) => (o ? v : '…');
  const lack = o ? o.roles.filter((r) => r.lack) : [];
  return (
    <div className="wiki-records craft">
      <div className="wiki-lint-bar">
        <div className="seg">{[['sum', '📊 概况'], ['list', `📋 写法清单${o ? `（${o.pages + o.off}）` : ''}`], ['probe', '🔍 试一个主题']].map(([k, l]) => <button key={k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>{l}</button>)}</div>
        <div className="spacer" />
        {o && o.pending > 0 && <span className="muted small">{o.pending} 份待提炼</span>}
        <WaitBtn className="btn small" waits={[job && jobWait(job, '正在提炼写作经验'), wait]} onClick={build}>↻ 重新提炼</WaitBtn>
      </div>
      {view === 'sum' && <div className="craft-sum">
        <div className="cards">{[['炼化的 PPT', n(o && o.docs)], ['可借鉴的页', n(o && o.pages)], ['被借鉴次数', n(o && o.uses)], ['借鉴后采用', n(o && o.kept)], ['借鉴后重写', n(o && o.redo)], ['你改过的页', n(o && o.own)]].map(([k, v]) => <div key={k} className="card"><div className="card-v">{v}</div><div className="card-k">{k}</div></div>)}</div>
        {o && !o.docs && <div className="empty-tip">还没有写作经验 <button className="btn small primary" onClick={onIngest}>⚗ 去炼丹</button></div>}
        {lack.length > 0 && <div className="craft-lack"><b>最值得补充</b>{lack.map((r) => <span key={r.role} className="tag warn">{r.label} {r.docs} 份</span>)}</div>}
        <DataTable id="craftRoles" columns={[
          { key: 'label', label: '页型', className: 'nowrap', render: (r) => <span className="link" onClick={() => { setRole(r.label); setView('list'); }}>{r.label}</span> },
          { key: 'docs', label: '来自 PPT', type: 'number' }, { key: 'n', label: '页数', type: 'number' }, { key: 'quality', label: '平均质量', type: 'number' },
          { key: 'claim', label: '结论式标题 %', type: 'number' }, { key: 'visuals', label: '常用版面' },
        ]} rows={o ? o.roles : []} rowKey={(r) => r.role} empty="加载中…" />
      </div>}
      {view === 'list' && <CraftList onShow={show} role={role} setRole={setRole} onChange={() => od.reload()} />}
      {view === 'probe' && <Probe onShow={show} />}
      {detail && <CraftDetail d={detail} onClose={() => setDetail(null)} onChange={(d) => { setDetail(d); od.reload(); }} />}
    </div>
  );
}

function CraftList({ onShow, role, setRole, onChange }) {
  const app = useApp();
  const ld = usePageData('wiki.craftList', ({ part }) => api.craftPages(undefined, { onPage: (r, i) => { if (!i.done) part(r); } }), { ver: 'wiki', light: true });
  const [sel, setSel] = useState(new Set());
  const all = ld.data || [];
  const rows = role ? all.filter((r) => r.roleLabel === role) : all;
  const set = (ids, v) => api.craftToggle({ ids, on: v }).then(() => { ld.setData((l) => (l || []).map((r) => (ids.includes(r.id) ? { ...r, on: v, off: v ? 0 : 1 } : r))); onChange(); }).catch((e) => app.toast(e.message, 'error'));
  const cols = [
    { key: 'roleLabel', label: '页型', className: 'nowrap', filterValue: (r) => r.roleLabel },
    { key: 'title', label: '标题', render: (r) => <span className="link" onClick={(e) => { e.stopPropagation(); onShow(r.id); }}>{r.title || '（无标题）'}</span> },
    { key: 'visualLabel', label: '版面', className: 'nowrap', filterValue: (r) => r.visualLabel },
    { key: 'formLabel', label: '标题句式', className: 'nowrap', filterValue: (r) => r.formLabel, hidden: true },
    { key: 'doc', label: '来源', className: 'small', render: (r) => (r.run_id ? `✍ 你改过的：${r.doc}` : r.doc) },
    { key: 'idx', label: '页码', type: 'number' },
    { key: 'quality', label: '质量', type: 'number' },
    { key: 'uses', label: '借鉴', type: 'number' }, { key: 'kept', label: '采用', type: 'number' }, { key: 'redo', label: '重写', type: 'number', hidden: true },
    { key: 'learn', label: '值得学', className: 'small', hidden: true },
    { key: 'on', label: '启用', className: 'nowrap', sort: (r) => (r.on ? 1 : 0), filterValue: (r) => (r.on ? '开' : '关'), render: (r) => <input type="checkbox" checked={!!r.on} aria-label="启用" onClick={(e) => e.stopPropagation()} onChange={(e) => set([r.id], e.target.checked)} /> },
  ];
  const ids = [...sel];
  return <DataTable id="craftPages" columns={cols} rows={rows} rowKey={(r) => r.id} selectable selected={sel} onSelect={setSel} onRowClick={(r) => onShow(r.id)} rowClass={(r) => `row-click ${r.on ? '' : 'row-off'}`} empty={ld.data ? '还没有写作经验' : '加载中…'}
    toolbar={<>{role && <button className="btn tiny" onClick={() => setRole('')}>{role} ✕</button>}{ids.length > 0 && <><button className="btn tiny" onClick={() => set(ids, true)}>启用 开</button><button className="btn tiny" onClick={() => set(ids, false)}>启用 关</button></>}</>} />;
}

/** 资料量 → 匹配度：单一颜色的细柱，数值直接标在柱上 */
function Curve({ data }) {
  return (
    <figure className="craft-curve" aria-label="资料量与匹配度">
      <figcaption>炼化份数与匹配度（%）</figcaption>
      <div className="cc-plot">{data.map((x) => <div key={x.docs} className="cc-col" title={`${x.docs} 份：匹配度 ${x.fit}%，${x.have} 种页型有范例`}><span className="cc-v">{x.fit}</span><span className="cc-bar" style={{ height: `${Math.max(1, x.fit)}%` }} /></div>)}</div>
      <div className="cc-x">{data.map((x) => <span key={x.docs}>{x.docs} 份</span>)}</div>
    </figure>
  );
}

function Probe({ onShow }) {
  const app = useApp();
  const [topic, setTopicS] = useState(MEMO.topic);
  const setTopic = (v) => { MEMO.topic = v; setTopicS(v); };
  const [r, setRS] = useState(MEMO.probe);
  const [busy, setBusy] = useState(false);
  const go = () => { if (busy || !topic.trim()) return; setBusy(true); api.craftProbe(topic).then((x) => { MEMO.probe = x; setRS(x); }).catch((e) => app.toast(e.message, 'error')).finally(() => setBusy(false)); };
  return (
    <div className="craft-probe">
      <div className="wiki-ask-bar"><input className="input grow" value={topic} placeholder="PPT 主题，如：机场运行协同汇报" onChange={(e) => setTopic(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) go(); }} /><WaitBtn className="btn primary" waits={busy && { text: '正在匹配' }} disabled={!topic.trim()} onClick={go}>🔍 看能借鉴什么</WaitBtn></div>
      {r && <div className="cp-body">
        <div className="cp-top">
          <Curve data={r.curve} />
          <div className="cp-story"><div className="td-label">常见故事线{r.story ? `（${r.story.n} 份同类 PPT）` : ''}</div>
            {r.story ? <><div className="cp-flow">{r.story.roles.map((x, i) => <React.Fragment key={x.role}>{i > 0 && <span className="muted">→</span>}<span className="tag" title={x.titles[0] || ''}>{x.label} {Math.round(x.freq * 100)}%</span></React.Fragment>)}</div>
              <div className="cp-docs small">{r.story.docs.map((d) => <span key={d.file_id} className="link" onClick={() => app.openFile(d.file_id)}>{d.doc}</span>)}</div></> : <div className="muted">没有同类 PPT，会用通用框架</div>}
          </div>
        </div>
        <DataTable id="craftProbe" columns={[
          { key: 'label', label: '页型', className: 'nowrap' },
          { key: 'title', label: '最像的范例', render: (x) => (x.best ? <span className="link" onClick={() => onShow(x.best.id)}>{x.best.title}</span> : <span className="tag warn">缺少</span>), sort: (x) => (x.best ? x.best.title : ''), filterValue: (x) => (x.best ? x.best.title : '缺少') },
          { key: 'doc', label: '来源', className: 'small', sort: (x) => (x.best ? x.best.doc : ''), render: (x) => (x.best ? `${x.best.doc} · 第 ${x.best.idx} 页` : '') },
          { key: 'near', label: '同主题份数', type: 'number' }, { key: 'fit', label: '匹配度 %', type: 'number' },
        ]} rows={r.items} rowKey={(x) => x.role} />
      </div>}
    </div>
  );
}

function CraftDetail({ d, onClose, onChange }) {
  const app = useApp();
  const u = d.outline || {};
  const toggle = () => api.craftToggle({ ids: [d.id], on: !!d.off }).then(() => onChange({ ...d, off: d.off ? 0 : 1 })).catch((e) => app.toast(e.message, 'error'));
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal tag-dialog log-detail src-detail" onClick={(e) => e.stopPropagation()}>
        <div className="detail-head"><div className="dh-title">✍ {d.roleLabel}的写法</div><span className="muted small">质量 {d.quality} · 借鉴 {d.uses} 次</span><div className="spacer" /><button className="icon-btn" onClick={onClose}>✕</button></div>
        <div className="tag-dialog-body">
          <div className="ld-text"><b>{d.title || '（无标题）'}</b></div>
          <div className="muted small">{d.run_id ? '✍ 你改过的页：' : ''}{d.doc} · 第 {d.idx} 页</div>
          <div className="td-current">{[d.visualLabel && `版面：${d.visualLabel}`, d.formLabel && `标题：${d.formLabel}`, `${d.lines} 行 · ${d.chars} 字`].filter(Boolean).map((x) => <span key={x} className="tag">{x}</span>)}</div>
          {d.learn && <><div className="td-label">值得学</div><blockquote className="sd-sum">{d.learn}</blockquote></>}
          <div className="td-label">交给大模型的骨架</div>
          <ul className="sd-list"><li>标题：{u.mtitle}</li>{u.header && <li>表头：{u.header.join(' | ')}</li>}{u.chart && <li>图表：{u.chart}</li>}{(u.lines || []).map((x, k) => <li key={k}>{x}</li>)}</ul>
          {d.runs.length > 0 && <><div className="td-label">用在哪些工作</div><ul className="sd-list">{d.runs.map((x) => <li key={`${x.run_id}-${x.no}`}><span className="link" onClick={() => { onClose(); app.go({ type: 'wikichat', mode: 'work', runId: x.run_id, at: Date.now() }); }}>{x.title}</span> 第 {x.no} 页 · {RESULT[x.result] || x.result} · {fmtTime(x.at)}</li>)}</ul></>}
        </div>
        <div className="tag-dialog-foot">
          {d.file_id && <button className="btn primary" onClick={() => { onClose(); app.go({ type: 'file', id: d.file_id, slideId: d.slide_id, back: { type: 'llmwiki', tab: 'craft' } }); }}>查看原页</button>}
          <button className="btn" onClick={toggle}>{d.off ? '启用' : '停用'}</button>
          <div className="spacer" /><button className="btn" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}
