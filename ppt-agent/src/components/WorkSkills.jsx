import React, { useEffect, useRef, useState } from 'react';
import { api, fmtTime } from '../api';
import { useApp } from '../ctx';
import DataTable from './DataTable';
import { parseSkillText, skillText } from '../skillMd';

/**
 * 工作模式的技能（v3.33）：整体方法 / 页面写作 / 视觉风格。内置的也可以修改（存为数据目录中的同名文件，可“恢复内置”）。
 * WorkSkillManager：列表 + 表单 / SKILL.md 源码；视觉风格有颜色 / 字体 / 字号参数与实时示意；StylePicker / StyleSelect：选用视觉风格。
 */
export const KINDS = [['style', '🎨 视觉风格'], ['method', '🧭 整体方法'], ['page', '✍ 页面写作'], ['ask', '💬 问答']];
const KIND_NAME = Object.fromEntries(KINDS);
export const KIND_CAT = { style: '视觉风格', method: '整体方法', page: '页面写作', ask: '问答' };
const COLORS = [['primary', '主色'], ['text', '文字'], ['fill', '浅底'], ['line', '边框'], ['dash', '虚线'], ['background', '页面底'], ['onPrimary', '主色上的字']];
const DEF = { primary: '9B1C1C', text: '111111', fill: 'EBEBEB', line: 'BBBBBB', dash: '888888', background: 'FFFFFF', onPrimary: 'FFFFFF', fontZh: '微软雅黑', fontEn: 'Arial', titleSize: '24', bodySize: '14', smallSize: '12' };
const isHex = (v) => /^#?[0-9a-f]{6}$/i.test(String(v || '').trim());
const hex = (m, k) => (isHex(m[k]) ? String(m[k]).trim().replace(/^#/, '') : DEF[k]);
const off = (v) => /^(off|false|no|0|否)$/i.test(String(v || '').trim());

// 技能列表缓存：修改后通知所有使用处重新读取
let CACHE = null;
const SUBS = new Set();
export const loadSkills = () => (CACHE = CACHE || api.workSkills().catch(() => { CACHE = null; return { skills: [], bad: [], categories: [] }; }));
const invalidate = () => { CACHE = null; for (const f of SUBS) f(); };
export const invalidateSkills = invalidate;
export function useWorkSkills(active = true) {
  const [st, setSt] = useState(null);
  useEffect(() => {
    if (!active) return undefined;
    let on = true;
    const load = () => loadSkills().then((x) => { if (on) setSt(x); });
    load(); SUBS.add(load);
    return () => { on = false; SUBS.delete(load); };
  }, [active]);
  return st;
}

const Dots = ({ s }) => <span className="ws-dots">{['primary', 'text', 'fill'].map((k) => <i key={k} style={{ background: `#${s[k]}` }} />)}</span>;

/** 新的工作：选择视觉风格 */
export function StylePicker({ value, onChange, onManage, noFile = false }) {
  const st = useWorkSkills();
  const list = st ? st.skills.filter((s) => s.kind === 'style' && s.used) : [];
  const cur = value || (st && st.defaultStyle);
  const sel = list.find((s) => s.name === cur);
  return (
    <div className="wp-methods ws-styles">
      <div className="wp-method-grid">
        {list.map((s) => <button key={s.name} className={`wp-method${cur === s.name ? ' on' : ''}`} onClick={() => onChange(s.name)} title={s.description}><Dots s={s.style} />{s.title}{!s.builtin && <span className="tag tiny ok">自定义</span>}{s.modified && <span className="tag tiny warn">已修改</span>}</button>)}
        <button className={`wp-method${cur === 'template' ? ' on' : ''}`} onClick={() => onChange('template')}>{noFile ? '📄 简洁白底' : '📄 跟随模板'}</button>
        <button className="btn small ghost" onClick={() => onManage(sel ? sel.name : null)}>🧩 编辑技能…</button>
      </div>
      <div className="muted small wp-method-desc">{sel ? sel.description : cur === 'template' ? (noFile ? '白底黑字，蓝色作强调，标准版式' : '使用上传模板自己的颜色、字体与版式') : ''}</div>
    </div>
  );
}

/** 已有工作：切换视觉风格（下一次生成 / 撰写时使用） */
export function StyleSelect({ value, disabled, onChange, noFile = false }) {
  const st = useWorkSkills();
  const list = st ? st.skills.filter((s) => s.kind === 'style' && s.used) : [];
  return (
    <select className="input small ws-style-sel" value={value || 'template'} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      {list.map((s) => <option key={s.name} value={s.name}>{s.title}</option>)}
      <option value="template">{noFile ? '简洁白底' : '跟随模板'}</option>
      {st && value && value !== 'template' && !list.some((s) => s.name === value) && <option value={value}>{(st.skills.find((s) => s.name === value) || {}).title || value}（{st.skills.some((s) => s.name === value) ? '未选用' : '已删除'}）</option>}
    </select>
  );
}

/** 风格示意：封面 + 正文页，随参数实时变化（不是最终版面） */
function StyleMock({ m }) {
  const c = (k) => `#${hex(m, k)}`;
  const font = `"${m.fontZh || DEF.fontZh}", "Microsoft YaHei", sans-serif`;
  const pt = (k) => `${((parseFloat(m[k]) || parseFloat(DEF[k])) / 720) * 100}cqw`;
  const box = { border: `1px solid ${c('line')}`, background: c('background') };
  return (
    <div className="ws-mock" style={{ fontFamily: font }}>
      <div className="ws-mk" style={{ background: c('background'), color: c('text'), fontSize: pt('bodySize') }}>
        <div className="ws-mk-panel" style={{ background: c('primary'), color: c('onPrimary') }}><b style={{ fontSize: pt('titleSize') }}>演示标题</b><i style={{ background: c('onPrimary') }} /><span>副标题</span></div>
        <div className="ws-mk-list"><b style={{ color: c('primary') }}>主要内容</b><hr style={{ borderColor: c('line') }} />{['现状与问题', '总体方案', '实施路线'].map((t, i) => <span key={t}><b style={{ color: c('primary') }}>0{i + 1}</b>　{t}</span>)}</div>
      </div>
      <div className="ws-mk" style={{ background: c('background'), color: c('text'), fontSize: pt('bodySize') }}>
        <div className="ws-mk-page">
          <b style={{ fontSize: pt('titleSize'), color: c('primary') }}>放行正常率提升 9 个百分点</b>
          <i style={{ background: c('primary') }} />
          {!off(m.summary) && <div className="ws-mk-sum" style={{ background: c('fill'), border: `1px dashed ${c('dash')}` }}>一句话摘要：统一平台上线后五个月持续改善</div>}
          <div className="ws-mk-kpi">{[['91%', '放行正常率'], ['15 分钟', '提前预警']].map(([v, l]) => <div key={l} style={{ background: c('fill'), border: `1px solid ${c('line')}` }}><b style={{ fontSize: pt('titleSize'), color: c('primary') }}>{v}</b><span>{l}</span></div>)}</div>
          <div className="ws-mk-tb"><div style={{ background: c('primary'), color: c('onPrimary') }}>指标</div><div style={{ background: c('primary'), color: c('onPrimary') }}>结果</div><div style={box}>里程碑采集</div><div style={box}>自动，覆盖 16 个节点</div></div>
          {!off(m.pageNo) && <span className="ws-mk-no" style={{ fontSize: pt('smallSize') }}>2</span>}
        </div>
      </div>
    </div>
  );
}

const toForm = (g) => ({ name: g.name, description: g.description || '', whenToUse: g.whenToUse || '', body: g.body || '', modelInvocable: g.modelInvocable !== false, userInvocable: g.userInvocable !== false, meta: { ...(g.metadata || {}) }, category: g.category || '' });
const toText = (f) => skillText({ ...f, name: f.name.trim(), metadata: f.meta });

export function WorkSkillManager({ onClose, pick = null, kind = null }) {
  const app = useApp();
  const st = useWorkSkills();
  const [cur, setCur] = useState(null); // skillGet 的结果，或 { isNew }
  const [form, setForm] = useState(null);
  const [raw, setRaw] = useState(null); // 源码模式：SKILL.md 文本
  const base = useRef(''); // 打开时的内容，用来判断有没有未保存的修改
  const cat = { cat: 'LLMWiki 工作' };
  const err = (e) => app.toast(e.message, 'error', cat);
  const snap = (f, r) => `${f ? f.category : ''}\n${r != null ? r : f ? toText(f) : ''}`;
  const dirty = !!form && snap(form, raw) !== base.current;
  const leave = () => !dirty || confirm('有未保存的修改，放弃这些修改？');
  const show = (g, isNew = false) => { const f = toForm(g); setCur({ ...g, isNew }); setForm(f); setRaw(null); base.current = isNew ? '' : snap(f, null); };
  const open = (name) => api.workSkillGet(name).then((g) => show(g)).catch(err);
  useEffect(() => {
    if (!st || cur) return;
    const first = st.skills.find((x) => x.name === pick) || st.skills.find((x) => x.kind === (kind || 'style')) || st.skills[0];
    if (first) open(first.name);
  }, [st]);
  const close = () => { if (leave()) onClose(); };
  const newSkill = (k) => { if (k && leave()) api.workSkillTemplate(k).then((t) => show({ ...parseSkillText(t.text), category: t.category, builtin: false }, true)).catch(err); };
  const after = (g, msg) => { app.toast(msg, 'info', cat); invalidate(); show(g); };
  const save = () => api.workSkillSave({ text: raw != null ? raw : toText(form), category: form.category, orig: cur.isNew ? null : cur.name }).then((g) => after(g, `已保存技能：${g.title}`)).catch(err);
  const backToForm = () => { const p = parseSkillText(raw); setForm({ ...toForm({ ...p, category: form.category }) }); setRaw(null); };
  const F = (k, v) => setForm({ ...form, [k]: v });
  const M = (k, v) => setForm({ ...form, meta: { ...form.meta, [k]: v } });
  const kindOf = form ? (['method', 'style', 'ask'].includes(form.meta.kind) ? form.meta.kind : 'page') : 'page';
  const setKind = (k) => setForm({ ...form, meta: { ...form.meta, kind: k === 'page' ? '' : k }, modelInvocable: k === 'page' || k === 'ask', category: Object.values(KIND_CAT).includes(form.category) || !form.category ? KIND_CAT[k] : form.category });
  const isDef = st && cur && st.defaultStyle === cur.name;
  const cols = [
    { key: 'title', label: '技能', render: (x) => <span title={x.name}>{x.kind === 'style' && <Dots s={x.style} />}{st.defaultStyle === x.name ? '⭐ ' : ''}{x.title}<span className="muted small"> {x.name}</span></span> },
    { key: 'kind', label: '类型', className: 'nowrap', sort: (x) => KINDS.findIndex((k) => k[0] === x.kind), filterValue: (x) => KIND_CAT[x.kind], render: (x) => KIND_CAT[x.kind] },
    { key: 'builtin', label: '来源', className: 'nowrap', sort: (x) => (x.builtin ? (x.modified ? 1 : 0) : 2), filterValue: (x) => (x.modified ? '内置（已修改）' : x.builtin ? '内置' : '自定义'), render: (x) => (x.modified ? <span className="tag warn">已修改</span> : x.builtin ? <span className="tag">内置</span> : '自定义') },
    { key: 'category', label: '分类', className: 'nowrap', hidden: true },
    { key: 'mtime', label: '修改时间', type: 'date', hidden: true, render: (x) => (x.mtime ? fmtTime(x.mtime) : '') },
  ];
  const rows = st ? [...st.skills].sort((a, b) => KINDS.findIndex((k) => k[0] === a.kind) - KINDS.findIndex((k) => k[0] === b.kind)) : [];
  return (
    <div className="overlay" onClick={close}>
      <div className="modal skill-mgr ws-mgr" onClick={(e) => e.stopPropagation()} data-noopen>
        <div className="detail-head"><div className="dh-title">🧩 写作技能与视觉风格</div><span className="muted small">{st ? `${st.skills.length} 个` : ''}</span>
          <div className="spacer" />
          <select className="input small ws-new" value="" onChange={(e) => newSkill(e.target.value)}><option value="">＋ 新建…</option>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          <button className="btn small" onClick={() => leave() && api.workSkillImport().then((g) => g && after(g, `已导入技能：${g.title}`)).catch(err)}>📥 导入…</button>
          <button className="btn small ghost" onClick={() => api.workSkillsDir()}>📂 技能文件夹</button>
          <button className="icon-btn" onClick={close}>✕</button></div>
        {st && st.bad.length > 0 && <div className="notice warn" style={{ margin: '6px 14px 0' }}>{st.bad.length} 个 SKILL.md 无法使用：{st.bad.map((b) => `${b.category}：${b.error}`).join('；')}</div>}
        <div className="skill-body">
          <div className="skill-list">{st && <DataTable id="workSkills" columns={cols} rows={rows} rowKey={(x) => x.name} onRowClick={(x) => leave() && open(x.name)} rowClass={(x) => (cur && x.name === cur.name ? 'row-sel' : '')} />}</div>
          {form && (
            <div className="skill-edit">
              <div className="row">
                <div className="seg small">
                  <button className={raw == null ? 'on' : ''} onClick={() => raw != null && backToForm()}>表单</button>
                  <button className={raw != null ? 'on' : ''} onClick={() => raw == null && setRaw(toText(form))}>SKILL.md</button>
                </div>
                {cur.isNew ? <span className="tag ok">新建</span> : cur.modified ? <span className="tag warn">内置 · 已修改</span> : cur.builtin ? <span className="tag">内置</span> : <span className="tag">自定义</span>}
                {dirty && <span className="tag warn">未保存</span>}
              </div>
              {raw != null ? <textarea className="input skill-text" value={raw} spellCheck={false} onChange={(e) => setRaw(e.target.value)} /> : (
                <div className="ws-form">
                  <div className="row"><label>名称</label><input className="input grow" value={form.meta.title || ''} onChange={(e) => M('title', e.target.value)} /><label>标识</label><input className="input mono ws-id" value={form.name} disabled={cur.builtin} onChange={(e) => F('name', e.target.value.toLowerCase())} /></div>
                  <div className="row"><label>类型</label><select className="input" value={kindOf} disabled={cur.builtin} onChange={(e) => setKind(e.target.value)}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                    <label>分类</label><input className="input grow" list="ws-cats" value={form.category} onChange={(e) => F('category', e.target.value)} /><datalist id="ws-cats">{(st ? st.categories : []).map((c) => <option key={c} value={c} />)}</datalist></div>
                  <div className="row"><label>说明</label><input className="input grow" value={form.description} onChange={(e) => F('description', e.target.value)} /></div>
                  <div className="row"><label>适用</label><input className="input grow" value={form.whenToUse} onChange={(e) => F('whenToUse', e.target.value)} />
                    {(kindOf === 'page' || kindOf === 'ask') && <label className="chk wide"><input type="checkbox" checked={form.modelInvocable} onChange={(e) => F('modelInvocable', e.target.checked)} /> 允许大模型自动选用</label>}</div>
                  {kindOf === 'style' && (
                    <div className="ws-look">
                      <div className="ws-tokens">
                        <div className="ws-colors">{COLORS.map(([k, l]) => (
                          <label key={k} className="ws-color"><input type="color" value={`#${hex(form.meta, k)}`} onChange={(e) => M(k, e.target.value.slice(1).toUpperCase())} /><span>{l}</span>
                            <input className={`input mono${form.meta[k] && !isHex(form.meta[k]) ? ' bad' : ''}`} value={form.meta[k] || ''} placeholder={DEF[k]} maxLength={7} onChange={(e) => M(k, e.target.value.replace(/^#/, '').toUpperCase())} /></label>
                        ))}</div>
                        <div className="row"><label>中文字体</label><input className="input" value={form.meta.fontZh || ''} placeholder={DEF.fontZh} onChange={(e) => M('fontZh', e.target.value)} /><label>英文字体</label><input className="input" value={form.meta.fontEn || ''} placeholder={DEF.fontEn} onChange={(e) => M('fontEn', e.target.value)} /></div>
                        <div className="row">{[['titleSize', '标题'], ['bodySize', '正文'], ['smallSize', '小字']].map(([k, l]) => <React.Fragment key={k}><label>{l}</label><input className="input ws-num" type="number" min={8} max={36} value={form.meta[k] || ''} placeholder={DEF[k]} onChange={(e) => M(k, e.target.value)} /></React.Fragment>)}<span className="muted small">磅</span>
                          <label className="chk wide"><input type="checkbox" checked={!off(form.meta.summary)} onChange={(e) => M('summary', e.target.checked ? 'on' : 'off')} /> 摘要框</label>
                          <label className="chk wide"><input type="checkbox" checked={!off(form.meta.pageNo)} onChange={(e) => M('pageNo', e.target.checked ? 'on' : 'off')} /> 页码</label></div>
                      </div>
                      <StyleMock m={form.meta} />
                    </div>
                  )}
                  <textarea className="input skill-text" value={form.body} spellCheck={false} onChange={(e) => F('body', e.target.value)} />
                </div>
              )}
              <div className="row">
                <button className="btn primary" disabled={!dirty} onClick={save}>💾 保存</button>
                {!cur.isNew && dirty && <button className="btn ghost" onClick={() => open(cur.name)}>放弃修改</button>}
                {!cur.isNew && cur.kind === 'style' && <button className="btn" disabled={isDef} onClick={() => api.workSetConfig({ style: cur.name }).then(() => { app.toast(`默认视觉风格：${cur.title}`, 'info', cat); invalidate(); }).catch(err)}>{isDef ? '⭐ 默认风格' : '设为默认'}</button>}
                {!cur.isNew && <button className="btn" onClick={() => leave() && api.workSkillCopy(cur.name).then((g) => after(g, `已复制为：${g.title}`)).catch(err)}>⧉ 复制</button>}
                {cur.path && <button className="btn ghost" title="在资源管理器中显示" onClick={() => api.showItem(cur.path)}>📂</button>}
                <div className="spacer" />
                {cur.modified && <button className="btn" onClick={() => confirm(`把「${cur.title}」恢复为内置的内容？你的修改会移到回收站（可还原）。`) && api.workSkillRestore(cur.name).then((g) => after(g, `已恢复内置技能：${g.title}`)).catch(err)}>↺ 恢复内置</button>}
                {!cur.builtin && !cur.isNew && <button className="btn ghost" onClick={() => confirm(`把技能「${cur.title}」移到回收站（可还原）？`) && api.workSkillDelete(cur.name).then(() => { setCur(null); setForm(null); base.current = ''; invalidate(); }).catch(err)}>🗑 删除</button>}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
