import React, { useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { useApp } from '../../app/ctx';
import DataTable from '../../ui/DataTable';
import { TagInput } from '../../ui/TagEditor';
import { StatCards } from '../../ui/DrillDialog';
import { usePageData } from '../../lib/usePageData';

/** 词条编辑：分类 + 中文同义词 + 英文同义词（小块输入，回车 / 逗号添加） */
function GlossaryForm({ init, categories, onSubmit, onClose }) {
  const [cat, setCat] = useState(init.cat || '');
  const [zh, setZh] = useState(init.zh || []);
  const [en, setEn] = useState(init.en || []);
  const ok = zh.length || en.length;
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal tag-dialog gl-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="detail-head"><div className="dh-title">{init.id !== undefined ? '✏ 编辑词条' : '＋ 新建词条'}</div>{init.builtin && <span className="tag">内置</span>}<div className="spacer" /><button className="icon-btn" onClick={onClose}>✕</button></div>
        <div className="tag-dialog-body">
          <div className="td-label">分类</div>
          <input className="input" list="gl-cats" value={cat} placeholder="自定义" onChange={(e) => setCat(e.target.value)} />
          <datalist id="gl-cats">{categories.map((c) => <option key={c} value={c} />)}</datalist>
          <div className="td-label">中文同义词</div>
          <TagInput value={zh} onChange={setZh} placeholder="输入后回车" autoFocus />
          <div className="td-label">English synonyms</div>
          <TagInput value={en} onChange={(v) => setEn(v.map((x) => x.toLowerCase()))} placeholder="type and press Enter" />
        </div>
        <div className="tag-dialog-foot"><div className="spacer" /><button className="btn" onClick={onClose}>取消</button><button className="btn primary" disabled={!ok} onClick={() => onSubmit({ id: init.id, cat, zh, en })}>保存</button></div>
      </div>
    </div>
  );
}

const MEMO = { filter: 'all' };

/**
 * 设置 → 词条（v3.21）：中英双语领域词表（检索中英互译、跨语言匹配、自动标签与分类、LLMWiki 概念）。
 * 内置词条可修改 / 停用 / 恢复；自定义词条可新建 / 编辑 / 删除；导入导出“分类|中文,...|English,...”文本。
 */
export default function GlossarySettings() {
  const app = useApp();
  const pd = usePageData('set.glossary', () => api.glossaryList(), { light: true, onError: (e) => app.toast(e.message, 'error', { cat: '词条' }) });
  const data = pd.data, setData = pd.setData;
  const [sel, setSel] = useState(() => new Set());
  const [form, setForm] = useState(null);
  const [filter, setFilterState] = useState(MEMO.filter);
  const setFilter = (f) => { MEMO.filter = f; setFilterState(f); setSel(new Set()); };
  const rows = useMemo(() => (data ? data.rows : []), [data]);
  const counts = useMemo(() => ({
    all: rows.length, builtin: rows.filter((r) => r.builtin).length, custom: rows.filter((r) => !r.builtin).length,
    edited: rows.filter((r) => r.edited).length, off: rows.filter((r) => !r.enabled).length,
  }), [rows]);
  const shown = useMemo(() => rows.filter((r) => filter === 'all' || (filter === 'builtin' ? r.builtin : filter === 'custom' ? !r.builtin : filter === 'edited' ? r.edited : !r.enabled)), [rows, filter]);
  const picked = rows.filter((r) => sel.has(r.id));
  const done = (r, msg) => { setData(r); setSel(new Set()); app.toast(msg, 'info', { cat: '词条' }); };
  const run = async (fn, msg) => { try { done(await fn(), msg); } catch (e) { app.toast(e.message, 'error', { cat: '词条' }); } };
  const save = async (row) => { try { const r = await api.glossarySave(row); setForm(null); done(r, row.id !== undefined ? '词条已修改' : '已新建词条'); } catch (e) { app.toast(e.message, 'error', { cat: '词条' }); } };
  const apply = async () => {
    const r = await api.glossaryApply();
    setData((d) => d && { ...d, dirty: false });
    app.toast(r.waiting ? '解析任务结束后将重新计算标签、分类与页面关联' : '正在后台重新计算标签、分类与页面关联', 'info', { cat: '词条', label: '查看运行日志', link: { type: 'view', view: { type: 'logs' } } });
  };
  const exportSel = async () => { const out = await api.glossaryExportFile(picked.length ? picked.map((r) => r.id) : null); if (out) app.toast(`已导出 ${picked.length || rows.length} 个词条`, 'info', { cat: '词条', label: '在资源管理器中显示', link: { type: 'reveal', path: out } }); };
  const importFile = async () => { try { const r = await api.glossaryImportFile(); if (r) done(r, `导入词条：新增 ${r.added}，更新 ${r.updated}${r.bad ? `，无法识别 ${r.bad} 行` : ''}`); } catch (e) { app.toast(e.message, 'error', { cat: '词条' }); } };
  const words = (a) => <span className="gl-words">{a.map((w) => <span key={w} className="tag">{w}</span>)}</span>;
  const cols = [
    { key: 'id', label: '编号', type: 'number', hidden: true },
    { key: 'cat', label: '分类', className: 'nowrap', filterValue: (r) => r.cat },
    { key: 'zh', label: '中文同义词', sort: (r) => r.zh[0] || '', filterList: (r) => r.zh, render: (r) => words(r.zh) },
    { key: 'en', label: 'English', sort: (r) => r.en[0] || '', filterList: (r) => r.en, render: (r) => words(r.en) },
    { key: 'src', label: '来源', sort: (r) => (r.builtin ? (r.edited ? 1 : 0) : 2), filterValue: (r) => (r.builtin ? (r.edited ? '内置（已修改）' : '内置') : '自定义'), render: (r) => (r.builtin ? (r.edited ? <span className="tag warn">内置 · 已修改</span> : <span className="tag">内置</span>) : <span className="tag ok">自定义</span>) },
    { key: 'enabled', label: '启用', sort: (r) => (r.enabled ? 1 : 0), filterValue: (r) => (r.enabled ? '启用' : '停用'), render: (r) => <label className="switch-cell" onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={r.enabled} onChange={(e) => run(() => api.glossaryEnable([r.id], e.target.checked), e.target.checked ? '已启用' : '已停用')} /></label> },
    { key: 'ops', label: '操作', nosort: true, nofilter: true, className: 'nowrap', render: (r) => <><button className="btn tiny" onClick={(e) => { e.stopPropagation(); setForm(r); }}>编辑</button>{r.builtin && r.edited && <button className="btn tiny ghost" onClick={(e) => { e.stopPropagation(); run(() => api.glossaryRestore([r.id]), '已恢复为内置词条'); }}>恢复</button>}</> },
  ];
  if (!data) return <div className="muted">加载中…</div>;
  const custom = picked.filter((r) => !r.builtin);
  return (
    <div className="glossary-set">
      <div className="gl-cards"><StatCards cards={[['全部词条', counts.all, () => setFilter('all')], ['内置', counts.builtin, () => setFilter('builtin')], ['自定义', counts.custom, () => setFilter('custom')], ['已修改', counts.edited, () => setFilter('edited')], ['已停用', counts.off, () => setFilter('off')]]} onDrill={(k, f) => f()} /></div>
      {filter !== 'all' && <div className="row"><span className="tag">{{ builtin: '内置', custom: '自定义', edited: '已修改', off: '已停用' }[filter]}</span><button className="btn tiny ghost" onClick={() => setFilter('all')}>✕ 显示全部</button></div>}
      {data.dirty && <div className="notice warn">词条已修改 <button className="btn small primary" onClick={apply}>↻ 应用到资料库</button></div>}
      <DataTable id="glossary" columns={cols} rows={shown} rowKey={(r) => r.id} maxHeight={520} empty="没有词条"
        selectable selected={sel} onSelect={setSel}
        toolbar={<>
          <button className="btn small primary" onClick={() => setForm({ cat: '', zh: [], en: [] })}>＋ 新建词条</button>
          <button className="btn small" onClick={importFile}>📥 导入…</button>
          <button className="btn small" onClick={exportSel}>📤 导出{picked.length ? '所选' : ''}</button>
          <button className="btn small ghost" onClick={apply}>↻ 应用到资料库</button>
        </>}
        actions={<>
          <button className="btn small" disabled={!picked.length} onClick={() => run(() => api.glossaryEnable(picked.map((r) => r.id), true), `已启用 ${picked.length} 个词条`)}>启用 开</button>
          <button className="btn small" disabled={!picked.length} onClick={() => run(() => api.glossaryEnable(picked.map((r) => r.id), false), `已停用 ${picked.length} 个词条`)}>启用 关</button>
          <button className="btn small" disabled={!picked.some((r) => r.builtin && (r.edited || !r.enabled))} onClick={() => run(() => api.glossaryRestore(picked.filter((r) => r.builtin).map((r) => r.id)), '已恢复所选内置词条')}>↺ 恢复内置</button>
          <button className="btn small danger" disabled={!custom.length} onClick={() => { if (confirm(`删除 ${custom.length} 个自定义词条？（移到回收站，可还原；内置词条只能停用）`)) run(() => api.glossaryDelete(custom.map((r) => r.id)), `已删除 ${custom.length} 个自定义词条`); }}>🗑 删除</button>
        </>} />
      {form && <GlossaryForm init={form} categories={data.categories} onSubmit={save} onClose={() => setForm(null)} />}
    </div>
  );
}
