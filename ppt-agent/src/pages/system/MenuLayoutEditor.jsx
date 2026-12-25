import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useApp } from '../../app/ctx';
import { MENU_ITEMS, MENU_COLORS, DEFAULT_MENU, MENU_REV, normalizeMenu, compactMenu, moveItem, moveGroup, sameMenu } from '../../app/menuLayout';

// 设置 → 菜单布局（v3.24）：拖动 ⋮⋮ 调整分组顺序、菜单项顺序与所属分组；勾选框控制显示 / 隐藏；修改立即生效
export default function MenuLayoutEditor() {
  const app = useApp();
  const saved = useMemo(() => normalizeMenu(app.config && app.config.menu), [app.config && app.config.menu]);
  const [local, setLocal] = useState(null); // 未保存完的修改（输入分组名时先在界面上生效，停顿后再保存）
  const menu = local || saved;
  const timer = useRef(null);
  const [drag, setDrag] = useState(null); // { type: 'group' | 'item', key }
  const [over, setOver] = useState(null); // 放置位置提示 { g, i }（i 为空 = 分组末尾；type group 时 g 为分组下标）
  const seq = useRef(0);

  const cfg = app.config || {};
  const old = cfg.menuOld || (cfg.menu && !cfg.menu.rev && cfg.menu.groups ? cfg.menu : null); // v261223 及以前保存的布局
  const save = (m, msg, delay = 0) => {
    if (sameMenu(m, menu)) return;
    setLocal(m);
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      const my = ++seq.current;
      try {
        const c = await api.setConfig({ menu: { ...m, rev: MENU_REV }, ...(old && !cfg.menuOld ? { menuOld: old } : {}) }); // 旧版布局留一份，可随时恢复
        if (my === seq.current) { app.setConfig(c); setLocal(null); }
        if (msg) app.toast(msg, 'ok', { cat: '设置' });
      } catch (e) { app.toast(`保存菜单布局失败：${e.message}`, 'error', { cat: '设置' }); }
    }, delay);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const hidden = new Set(menu.hidden);
  const toggleItem = (k) => save({ ...menu, hidden: hidden.has(k) ? menu.hidden.filter((x) => x !== k) : [...menu.hidden, k] });
  const patchGroup = (key, p, delay) => save({ ...menu, groups: menu.groups.map((g) => (g.key === key ? { ...g, ...p } : g)) }, null, delay);
  const dropGroup = (key) => save(compactMenu({ ...menu, groups: menu.groups.filter((g) => g.key !== key || g.items.length) }));
  const addGroup = () => {
    let n = 1; while (menu.groups.some((g) => g.key === `custom${n}`)) n += 1;
    save({ ...menu, groups: [...menu.groups, { key: `custom${n}`, title: `新分组 ${n}`, icon: '📁', color: 'over', hidden: false, items: [] }] });
  };
  const reset = () => { if (window.confirm('恢复默认的菜单布局（顺序、分组、显示）？')) save(JSON.parse(JSON.stringify(DEFAULT_MENU)), '已恢复默认菜单布局'); };

  const start = (e, d) => { setDrag(d); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', d.key); } catch { /* ignore */ } };
  const end = () => { setDrag(null); setOver(null); };
  // 菜单项拖到某一行（放在它前面）或分组标题 / 分组空白处（放到末尾）
  const overItem = (e, gKey, i) => { if (!drag) return; e.preventDefault(); e.stopPropagation(); if (drag.type === 'item') setOver({ g: gKey, i }); else setOver({ g: menu.groups.findIndex((x) => x.key === gKey) + (i === null ? 1 : 0), group: true }); };
  const dropItem = (e, gKey, i) => {
    e.preventDefault(); e.stopPropagation();
    if (drag && drag.type === 'item') save(moveItem(menu, drag.key, gKey, i));
    else if (drag && drag.type === 'group') save(moveGroup(menu, drag.key, menu.groups.findIndex((x) => x.key === gKey) + (i === null ? 1 : 0)));
    end();
  };
  const overGroupHead = (e, gi) => { if (!drag) return; e.preventDefault(); e.stopPropagation(); setOver(drag.type === 'group' ? { g: gi, group: true } : { g: menu.groups[gi].key, i: null }); };
  const dropGroupHead = (e, gi) => {
    e.preventDefault(); e.stopPropagation();
    if (drag && drag.type === 'group') save(moveGroup(menu, drag.key, gi));
    else if (drag && drag.type === 'item') save(moveItem(menu, drag.key, menu.groups[gi].key, 0));
    end();
  };

  return (
    <div className="menu-edit" onDragEnd={end}>
      <div className="row">
        <button className="btn small" onClick={addGroup}>＋ 新建分组</button>
        <button className="btn small ghost" onClick={reset}>恢复默认</button>
        {old && <button className="btn small ghost" onClick={() => { if (window.confirm('恢复 v261223 的菜单布局（分组与顺序）？')) save(normalizeMenu(old, true), '已恢复旧版菜单布局'); }}>恢复旧版布局</button>}
      </div>
      <div className="me-fixed"><span className="me-grip off">⋮⋮</span>① 解析任务<span className="muted small">（固定在顶部）</span></div>
      {menu.groups.map((g, gi) => {
        const shown = g.items.filter((k) => !hidden.has(k)).length;
        return (
          <div key={g.key} className={`me-group m-${g.color} ${g.hidden ? 'off' : ''} ${over && over.group && over.g === gi ? 'drop-before' : ''} ${over && over.group && over.g === gi + 1 && gi === menu.groups.length - 1 ? 'drop-after' : ''}`} data-me-group={g.key}
            onDragOver={(e) => overItem(e, g.key, null)} onDrop={(e) => dropItem(e, g.key, null)}>
            <div className="me-ghead" draggable onDragStart={(e) => start(e, { type: 'group', key: g.key })} onDragOver={(e) => overGroupHead(e, gi)} onDrop={(e) => dropGroupHead(e, gi)}>
              <span className="me-grip" title="拖动调整分组顺序">⋮⋮</span>
              <input type="checkbox" checked={!g.hidden} title={g.hidden ? '显示此分组' : '隐藏此分组'} onChange={() => patchGroup(g.key, { hidden: !g.hidden })} />
              <input className="input me-icon" value={g.icon} maxLength={4} onChange={(e) => patchGroup(g.key, { icon: e.target.value }, 500)} onBlur={() => { if (!g.icon.trim()) patchGroup(g.key, { icon: '📁' }); }} />
              <input className="input me-title" value={g.title} maxLength={20} onChange={(e) => patchGroup(g.key, { title: e.target.value }, 500)} onBlur={() => { if (!g.title.trim()) patchGroup(g.key, { title: '分组' }); }} />
              <select className="input me-color" value={g.color} onChange={(e) => patchGroup(g.key, { color: e.target.value })}>
                {MENU_COLORS.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
              </select>
              <span className="muted small">{shown} / {g.items.length}</span>
              {!g.items.length && !DEFAULT_MENU.groups.some((d) => d.key === g.key) && <button className="icon-btn tiny" title="移除空分组" onClick={() => dropGroup(g.key)}>✕</button>}
            </div>
            <div className="me-items">
              {g.items.map((k, i) => {
                const it = MENU_ITEMS[k];
                return (
                  <div key={k} className={`me-item ${hidden.has(k) ? 'off' : ''} ${over && !over.group && over.g === g.key && over.i === i ? 'drop-before' : ''} ${drag && drag.key === k ? 'dragging' : ''}`} data-me-item={k}
                    draggable onDragStart={(e) => { e.stopPropagation(); start(e, { type: 'item', key: k }); }} onDragOver={(e) => overItem(e, g.key, i)} onDrop={(e) => dropItem(e, g.key, i)}>
                    <span className="me-grip" title="拖动调整顺序，或拖到其他分组">⋮⋮</span>
                    <input type="checkbox" checked={!hidden.has(k)} title={hidden.has(k) ? '显示此菜单' : '隐藏此菜单'} onChange={() => toggleItem(k)} />
                    <span className="me-ic">{it.icon}</span><span className="me-lbl">{it.label}</span>
                    <select className="input me-move" value={g.key} title="移到分组" onChange={(e) => save(moveItem(menu, k, e.target.value))}>
                      {menu.groups.map((x) => <option key={x.key} value={x.key}>{x.icon} {x.title}</option>)}
                    </select>
                  </div>
                );
              })}
              {!g.items.length && <div className={`me-empty ${over && !over.group && over.g === g.key ? 'drop-before' : ''}`}>拖动菜单到这里</div>}
              {over && !over.group && over.g === g.key && over.i === null && g.items.length > 0 && <div className="me-drop-end" />}
            </div>
          </div>
        );
      })}
    </div>
  );
}
