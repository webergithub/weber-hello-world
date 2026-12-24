import React, { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import SkillManager from '../../ui/SkillManager';

/**
 * 工作模式的技能（v3.33）：整体方法 / 页面写作 / 视觉风格 / 问答。内置的也可以修改（存为数据目录中的同名文件，可“恢复内置”）。
 * WorkSkillManager：管理窗口（公共部分在 ui/SkillManager.jsx）；视觉风格有颜色 / 字体 / 字号参数与实时示意；StylePicker / StyleSelect：选用视觉风格。
 */
export const KINDS = [['style', '🎨 视觉风格'], ['method', '🧭 整体方法'], ['page', '✍ 页面写作'], ['ask', '💬 问答']];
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
export const invalidateSkills = () => { CACHE = null; for (const f of SUBS) f(); };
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

const kindOf = (f) => (['method', 'style', 'ask'].includes(f.meta.kind) ? f.meta.kind : 'page');
const order = (x) => KINDS.findIndex((k) => k[0] === x.kind);

function KindRow({ form, setForm, F, cur, st }) {
  const setKind = (k) => setForm({ ...form, meta: { ...form.meta, kind: k === 'page' ? '' : k }, modelInvocable: k === 'page' || k === 'ask', category: Object.values(KIND_CAT).includes(form.category) || !form.category ? KIND_CAT[k] : form.category });
  return (
    <div className="row"><label>类型</label><select className="input" value={kindOf(form)} disabled={cur.builtin} onChange={(e) => setKind(e.target.value)}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      <label>分类</label><input className="input grow" list="ws-cats" value={form.category} onChange={(e) => F('category', e.target.value)} /><datalist id="ws-cats">{(st ? st.categories : []).map((c) => <option key={c} value={c} />)}</datalist></div>
  );
}

/** 视觉风格：颜色、字体、字号参数 + 实时示意 */
function StyleFields({ form, M }) {
  if (kindOf(form) !== 'style') return null;
  return (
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
  );
}

const WORK_SKILLS = {
  id: 'workSkills', title: '写作技能与视觉风格', cat: 'LLMWiki 工作', types: KINDS,
  list: loadSkills, changed: invalidateSkills, get: api.workSkillGet, save: ({ text, category, orig }) => api.workSkillSave({ text, category, orig }),
  template: (k) => api.workSkillTemplate(k), load: () => api.workSkillImport(), folder: () => api.workSkillsDir(),
  copy: api.workSkillCopy, remove: api.workSkillDelete, restore: api.workSkillRestore,
  sort: (a, b) => order(a) - order(b), mark: (x) => (x.kind === 'style' ? <Dots s={x.style} /> : null),
  columns: () => [
    { key: 'kind', label: '类型', className: 'nowrap', sort: order, filterValue: (x) => KIND_CAT[x.kind], render: (x) => KIND_CAT[x.kind] },
    { key: 'category', label: '分类', className: 'nowrap', hidden: true },
  ],
  flags: (f) => (['page', 'ask'].includes(kindOf(f)) ? ['model'] : []),
  Fields: KindRow, More: StyleFields,
  defaultLabel: '默认视觉风格', canDefault: (x) => x.kind === 'style', isDefault: (st, x) => st.defaultStyle === x.name, setDefault: (x) => api.workSetConfig({ style: x.name }),
};

/** 技能管理窗口：pick = 打开时选中的技能，kind = 没有指定时先看哪一类 */
export const WorkSkillManager = ({ onClose, pick = null, kind = 'style' }) => <SkillManager def={WORK_SKILLS} pick={pick} first={(x) => x.kind === (kind || 'style')} onClose={onClose} />;
