import React, { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { fmtTime } from '../lib/format';
import { parseSkillText, skillText } from '../lib/skillMd';
import { useApp } from '../app/ctx';
import DataTable from './DataTable';

/**
 * 技能（SKILL.md）管理窗口：列表 + 表单 / SKILL.md 源码；新建、导入、复制、设为默认、恢复内置、移到回收站，离开前提醒未保存的修改。
 * 工作模式、讲解词、智能生成共用这一个，差别写在 def 里：
 *   id 列表的表名 · title 窗口标题 · cat 通知的分类 · key 技能的唯一标识（默认 'name'）
 *   list() → { skills, bad, categories } · get(标识) · save({ form, text, category, orig }) · copy / remove / restore(标识)
 *   template(类型) → { text, category } · types：新建时先选的类型 [[值, 名称]] · load(cur)：导入 · folder()：打开技能文件夹 · changed()：通知别处重新读取
 *   named = false：没有“标识 / 适用 / SKILL.md 源码”（标识由程序生成）· flags(form)：可勾选的调用方式 ['model', 'user']
 *   columns(st) 名称之后的列 · Head 标题旁 · Fields 名称下方 · More 正文上方的其他项 · isDefault(st, 技能) · setDefault(技能) · defaultLabel
 */
const SOURCE = { key: 'builtin', label: '来源', className: 'nowrap', sort: (x) => (x.builtin ? (x.modified ? 1 : 0) : 2), filterValue: (x) => (x.modified ? '内置（已修改）' : x.builtin ? '内置' : '自定义'), render: (x) => (x.modified ? <span className="tag warn">已修改</span> : x.builtin ? <span className="tag">内置</span> : '自定义') };
const MTIME = { key: 'mtime', label: '修改时间', type: 'date', hidden: true, render: (x) => fmtTime(x.mtime) };
const FLAG = { model: ['modelInvocable', '允许大模型自动选用'], user: ['userInvocable', '可手动指定'] };

const titleOf = (g) => g.title || g.name;
const toForm = (g) => ({ name: g.name || '', description: g.description || '', whenToUse: g.whenToUse || '', body: g.body || '', modelInvocable: g.modelInvocable !== false, userInvocable: g.userInvocable !== false, meta: { ...(g.metadata || {}) }, category: g.category || '' });
const toText = (f) => skillText({ ...f, name: f.name.trim(), metadata: f.meta });

export default function SkillManager({ def, pick = null, first = null, onClose }) {
  const app = useApp();
  const key = def.key || 'name', named = def.named !== false;
  const [st, setSt] = useState(null);
  const [cur, setCur] = useState(null); // 打开的技能；新建时 isNew
  const [form, setForm] = useState(null);
  const [raw, setRaw] = useState(null); // 源码模式：SKILL.md 文本
  const base = useRef(''); // 打开时的内容，用来判断有没有未保存的修改
  const say = (msg, kind = 'info') => app.toast(msg, kind, { cat: def.cat });
  const err = (e) => say(e.message, 'error');

  const snap = (f, r) => `${f ? f.category : ''}\n${r != null ? r : f ? toText(f) : ''}`;
  const dirty = !!form && snap(form, raw) !== base.current;
  const leave = () => !dirty || confirm('有未保存的修改，放弃这些修改？');
  const show = (g, isNew = false) => { const f = toForm(g); setCur({ ...g, isNew }); setForm(f); setRaw(null); base.current = isNew ? '' : snap(f, null); };
  const open = (k) => def.get(k).then((g) => show(g)).catch(err);
  const reload = () => def.list().then((s) => { setSt(s); return s; });
  const openFirst = (s, want) => { const x = s.skills.find((k) => k[key] === want) || (first && s.skills.find(first)) || s.skills[0]; if (x) open(x[key]); };
  useEffect(() => { reload().then((s) => openFirst(s, pick)).catch(err); }, []);

  const changed = () => { if (def.changed) def.changed(); return reload(); };
  const after = (g, msg) => { if (!g) return; say(msg(titleOf(g))); show(g); changed(); };
  const close = () => { if (leave()) onClose(); };
  const create = (type) => { if (leave()) def.template(type, cur).then((t) => show({ ...parseSkillText(t.text), ...(t.name ? { name: t.name } : {}), category: t.category || '', builtin: false }, true)).catch(err); };
  const load = () => { if (leave()) def.load(cur).then((g) => after(g, (n) => `已导入技能：${n}`)).catch(err); };
  const save = () => def.save({ form, text: raw != null ? raw : toText(form), category: form.category, orig: cur.isNew ? null : cur[key] }).then((g) => after(g, (n) => `已保存技能：${n}`)).catch(err);
  const copy = () => { if (leave()) def.copy(cur[key]).then((g) => after(g, (n) => `已复制为：${n}`)).catch(err); };
  const restore = () => { if (confirm(`把「${titleOf(cur)}」恢复为内置的内容？你的修改会移到回收站（可还原）。`)) def.restore(cur[key]).then((g) => after(g, (n) => `已恢复内置技能：${n}`)).catch(err); };
  const remove = () => { if (confirm(`把技能「${titleOf(cur)}」移到回收站（可还原）？`)) def.remove(cur[key]).then(() => { setCur(null); setForm(null); base.current = ''; return changed(); }).then((s) => openFirst(s)).catch(err); };
  const setDefault = () => def.setDefault(cur).then(() => { say(`${def.defaultLabel || '默认技能'}：${titleOf(cur)}`); return changed(); }).catch(err);

  const F = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const M = (k, v) => setForm((f) => ({ ...f, meta: { ...f.meta, [k]: v } }));
  const props = { form, setForm, F, M, cur, st, reload };
  const isDefault = (x) => !!(st && x && def.isDefault && def.isDefault(st, x));
  const columns = [
    { key: 'title', label: '技能', render: (x) => <span title={x[key]}>{def.mark && def.mark(x)}{isDefault(x) ? '⭐ ' : ''}{titleOf(x)}{named && <span className="muted small"> {x.name}</span>}</span> },
    ...(def.columns ? def.columns(st) : []), SOURCE, MTIME,
  ];
  const { Head, Fields, More } = def;
  return (
    <div className="overlay" onClick={close}>
      <div className="modal skill-mgr ws-mgr" onClick={(e) => e.stopPropagation()} data-noopen>
        <div className="detail-head">
          <div className="dh-title">🧩 {def.title}</div><span className="muted small">{st ? `${st.skills.length} 个` : ''}</span>
          {Head && st && <Head {...props} setSt={setSt} err={err} />}
          <div className="spacer" />
          {def.types ? <select className="input small ws-new" value="" onChange={(e) => e.target.value && create(e.target.value)}><option value="">＋ 新建…</option>{def.types.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            : <button className="btn small" onClick={() => create()}>＋ 新建</button>}
          <button className="btn small" onClick={load}>📥 导入…</button>
          {def.folder && <button className="btn small ghost" onClick={() => def.folder()}>📂 技能文件夹</button>}
          <button className="icon-btn" onClick={close}>✕</button>
        </div>
        {st && st.bad && st.bad.length > 0 && <div className="notice warn" style={{ margin: '6px 14px 0' }}>{st.bad.length} 个 SKILL.md 无法使用：{st.bad.map((b) => `${b.category}：${b.error}`).join('；')}</div>}
        <div className="skill-body">
          <div className="skill-list">{st && <DataTable id={def.id} columns={columns} rows={def.sort ? [...st.skills].sort(def.sort) : st.skills} rowKey={(x) => x[key]} onRowClick={(x) => leave() && open(x[key])} rowClass={(x) => (cur && x[key] === cur[key] ? 'row-sel' : '')} />}</div>
          {form && (
            <div className="skill-edit">
              <div className="row">
                {named && <div className="seg small">
                  <button className={raw == null ? 'on' : ''} onClick={() => { if (raw != null) { setForm(toForm({ ...parseSkillText(raw), category: form.category })); setRaw(null); } }}>表单</button>
                  <button className={raw != null ? 'on' : ''} onClick={() => raw == null && setRaw(toText(form))}>SKILL.md</button>
                </div>}
                {cur.isNew ? <span className="tag ok">新建</span> : cur.modified ? <span className="tag warn">内置 · 已修改</span> : cur.builtin ? <span className="tag">内置</span> : <span className="tag">自定义</span>}
                {dirty && <span className="tag warn">未保存</span>}
              </div>
              {raw != null ? <textarea className="input skill-text" value={raw} spellCheck={false} onChange={(e) => setRaw(e.target.value)} /> : (
                <div className="ws-form">
                  <div className="row"><label>名称</label><input className="input grow" value={(named ? form.meta.title : form.name) || ''} onChange={(e) => (named ? M('title', e.target.value) : F('name', e.target.value))} />
                    {named && <><label>标识</label><input className="input mono ws-id" value={form.name} disabled={cur.builtin} onChange={(e) => F('name', e.target.value.toLowerCase())} /></>}</div>
                  {Fields && <Fields {...props} />}
                  <div className="row"><label>说明</label><input className="input grow" value={form.description} onChange={(e) => F('description', e.target.value)} /></div>
                  {named && <div className="row"><label>适用</label><input className="input grow" value={form.whenToUse} onChange={(e) => F('whenToUse', e.target.value)} />
                    {(def.flags ? def.flags(form) : []).map((k) => <label key={k} className="chk wide"><input type="checkbox" checked={form[FLAG[k][0]]} onChange={(e) => F(FLAG[k][0], e.target.checked)} /> {FLAG[k][1]}</label>)}</div>}
                  {More && <More {...props} />}
                  <textarea className="input skill-text" value={form.body} spellCheck={false} onChange={(e) => F('body', e.target.value)} />
                </div>
              )}
              <div className="row">
                <button className="btn primary" disabled={!dirty} onClick={save}>💾 保存</button>
                {!cur.isNew && dirty && <button className="btn ghost" onClick={() => open(cur[key])}>放弃修改</button>}
                {!cur.isNew && def.setDefault && (!def.canDefault || def.canDefault(cur)) && <button className="btn" disabled={isDefault(cur)} onClick={setDefault}>{isDefault(cur) ? `⭐ ${def.defaultLabel || '默认技能'}` : '设为默认'}</button>}
                {!cur.isNew && <button className="btn" onClick={copy}>⧉ 复制</button>}
                {cur.path && <button className="btn ghost" title="在资源管理器中显示" onClick={() => api.showItem(cur.path)}>📂</button>}
                <div className="spacer" />
                {cur.modified && <button className="btn" onClick={restore}>↺ 恢复内置</button>}
                {!cur.builtin && !cur.isNew && <button className="btn ghost" onClick={remove}>🗑 删除</button>}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
