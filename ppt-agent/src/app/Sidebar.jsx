import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { STATUS_LABEL, isActive } from '../lib/format';
import { keysLabel, resolveKeymap } from '../lib/keymap';
import { recall, remember } from '../lib/lastNums';
import { useJson } from '../lib/store';
import EtaLine from '../ui/Eta';
import { MENU_ITEMS, menuOf, normalizeMenu } from './menuLayout';

const TASK_NAV = [
  { key: 'task', icon: '📁', label: '任务概览' },
  { key: 'tmonitor', icon: '⚙️', label: '解析过程', sub: [['live', '解析动态'], ['history', '解析历史']] },
];
const SCOPED = TASK_NAV.map((n) => n.key);

/**
 * 侧栏：顶部固定（logo、帮助、全局搜索、添加目录、解析任务列表），中间是菜单分组（内容与顺序见 menuLayout.js，用户可在“设置 → 菜单布局”中改），底部用户、反馈、设置。
 * open(视图) 打开页面；toggle(类型) 打开 / 收起并回到原来的界面；T = useTasks()；badges = { 菜单项: 数字 }。
 */
export default function Sidebar({ collapsed, setCollapsed, view, open, toggle, T, config, version, badges, taskMenu, setTaskMenu, onFind, onFeedback, onAddAll, onAddDir, startParse }) {
  const [folded, setFolded] = useJson('ppta.sbFolded', {}); // 折叠的分区
  const [subOpen, setSubOpen] = useState({});
  const [lastTab, setLastTab] = useJson('ppta.menuTab', {}); // 有页签的菜单上次用的页面
  useEffect(() => { const k = menuOf(view.type); if (MENU_ITEMS[k] && MENU_ITEMS[k].keepTab && lastTab[k] !== view.type) setLastTab({ ...lastTab, [k]: view.type }); }, [view.type]); // eslint-disable-line react-hooks/exhaustive-deps
  const [addMenu, setAddMenu] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const findKey = useMemo(() => keysLabel(resolveKeymap(config && config.keymap), 'find', 1), [config && config.keymap]);
  const menu = useMemo(() => normalizeMenu(config ? config.menu : recall('config.menu')), [config && config.menu]);
  useEffect(() => { if (config) remember('config.menu', config.menu || null); }, [config && config.menu]);

  const head = (k, short, label, extra = null) => (
    <div className={`sb-section fold ${folded[k] ? 'folded' : ''}`} onClick={() => setFolded((f) => ({ ...f, [k]: !f[k] }))} title={folded[k] ? '展开' : '折叠'}>
      {collapsed ? (folded[k] ? '▸' : short) : <><span className="caret">{folded[k] ? '▸' : '▾'}</span>{label}{extra && <><span className="spacer" /><span onClick={(e) => e.stopPropagation()}>{extra}</span></>}</>}
    </div>
  );
  // 有子菜单的菜单项：第一次点打开并展开，再点折叠 / 展开
  const clickNav = (n) => {
    if (n.sub && view.type === n.key) { setSubOpen((m) => ({ ...m, [n.key]: m[n.key] === false })); return; }
    if (n.sub) setSubOpen((m) => ({ ...m, [n.key]: true }));
    open({ type: (n.keepTab && lastTab[n.key]) || n.key, tab: n.sub ? n.sub[0][0] : undefined });
  };
  const item = (n) => {
    const on = menuOf(view.type) === n.key, sub = n.sub && on && subOpen[n.key] !== false, badge = badges[n.key];
    return (
      <React.Fragment key={n.key}>
        <div className={`sb-item ${on ? 'active' : ''}`} data-tour={`nav-${n.key}`} title={n.label} onClick={() => clickNav(n)}>
          <span className="ic">{n.icon}</span>{!collapsed && <span className="lbl">{n.label}{n.wip && <span className="wip">建设中</span>}{n.plugin && <span className="wip plugin">插件</span>}</span>}
          {badge ? <span className={`sb-badge${n.unread ? ' unread' : ''}`} title={n.badgeTitle}>{badge}</span> : null}
          {n.sub && !collapsed && <span className="sb-caret">{sub ? '▾' : '▸'}</span>}
        </div>
        {sub && !collapsed && <div className="sb-sub">{n.sub.map(([k, v]) => <div key={k} className={`sb-subitem ${(view.tab || n.sub[0][0]) === k ? 'active' : ''}`} onClick={() => open({ type: n.key, tab: k })}>{v}</div>)}</div>}
      </React.Fragment>
    );
  };
  const gear = (type, icon, name, tour) => <button className={`sb-gear ${view.type === type ? 'active' : ''}`} title={view.type === type ? `收起${name}，回到原来的界面` : name} data-tour={tour} onClick={() => toggle(type)}>{icon}</button>;

  return (
    <aside className={`sidebar ${scrolled ? 'scrolled' : ''}`} onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 2)}>
      <div className="sb-top">
        <div className="sb-head">
          {!collapsed && <div className="logo" title={version ? `PPT智能体 ${version}` : ''}>PPT<span>智能体</span>{version && <sup className="sb-ver">{version.split(' ')[0]}</sup>}</div>}
          {!collapsed && <button className={`sb-helpbtn ${view.type === 'help' ? 'active' : ''}`} data-tour="help" title={view.type === 'help' ? '收起帮助指南，回到原来的界面' : '帮助指南：功能详解、快捷键、新手指引'} onClick={() => toggle('help')}>{view.type === 'help' ? '收起' : '❓ 帮助'}</button>}
          <div className="spacer" />
          <button className="icon-btn" title={collapsed ? '展开菜单' : '折叠菜单'} onClick={() => setCollapsed(!collapsed)}>{collapsed ? '»' : '«'}</button>
        </div>
        <button className="sb-find" data-tour="find" title={`全局搜索：菜单、设置、列表与生成内容（${findKey}）`} onClick={onFind}><span>🔎</span>{!collapsed && <><span className="sb-find-t">搜索</span><kbd>{findKey}</kbd></>}</button>
        <div className="add-wrap" data-tour="add">
          <button className="btn primary add-btn" onClick={() => { setAddMenu(false); onAddAll(); }} title="添加整机目录：扫描本机全部磁盘的目录结构，在右侧“📂 目录”中选择文件夹开始解析">＋{collapsed ? '' : ' 添加整机目录'}</button>
          {!collapsed && <button className="btn primary add-more" onClick={() => setAddMenu(!addMenu)} title="更多添加方式">▾</button>}
          {addMenu && (
            <div className="add-menu" onMouseLeave={() => setAddMenu(false)} onClick={() => setAddMenu(false)}>
              <div onClick={onAddAll}>🖥 添加整机目录（本机全部磁盘）</div>
              <div onClick={onAddDir}>📁 添加目录…</div>
            </div>
          )}
        </div>
        <div className={`sb-mod m-detail ${folded.tasks ? 'is-folded' : ''}`}>
          {head('tasks', '①', <>① 解析任务{T.tasks.length ? <span className="sb-count">{T.tasks.length}</span> : null}</>,
            <button className={`sb-head-btn ${view.type === 'monitor' ? 'on' : ''}`} data-tour="all-tasks" title={view.type === 'monitor' ? '收起全部任务与历史，回到原来的界面' : '在右侧查看全部任务与历史'} onClick={() => toggle('monitor')}>🗂 全部</button>)}
          {!folded.tasks && <TaskList {...{ T, view, open, item, config, collapsed, startParse }} menuOpen={taskMenu} setMenuOpen={setTaskMenu} />}
        </div>
      </div>
      {menu.groups.filter((g) => !g.hidden).map((g) => {
        const items = g.items.filter((k) => !menu.hidden.includes(k));
        return items.length > 0 && (
          <div key={g.key} className={`sb-mod m-${g.color} ${folded[g.key] ? 'is-folded' : ''}`} data-menu-group={g.key}>
            {head(g.key, g.icon, `${g.icon} ${g.title}`)}
            {!folded[g.key] && <div className="sb-group">{items.map((k) => item({ key: k, ...MENU_ITEMS[k] }))}</div>}
          </div>
        );
      })}
      <div className="spacer" />
      <div className="sb-foot">
        {collapsed && gear('help', '❓', '帮助指南', 'help')}
        <div className="sb-user" title="用户信息（预留）">
          <span className="sb-avatar">👤</span>
          {!collapsed && <div className="sb-user-main"><div className="sb-user-name">本地用户</div><div className="sb-user-sub">用户信息（预留）</div></div>}
        </div>
        <button className="sb-gear" title="意见反馈" onClick={onFeedback}>💬</button>
        {gear('settings', '⚙', '设置', 'nav-settings')}
      </div>
    </aside>
  );
}

/** 解析任务列表：点击任务选中并在它下方展开任务菜单，再点收起。超过 3 个时只显示 3 个的高度，可滚动、可拖动调整（双击恢复） */
function TaskList({ T, view, open, item, config, collapsed, startParse, menuOpen, setMenuOpen }) {
  const { tasks, live, cur } = T;
  const box = useRef(null);
  const [userH, setUserH] = useJson('ppta.sbTasksH', null);
  const [autoH, setAutoH] = useState(null);
  const h = tasks.length > 3 && !collapsed ? userH || autoH || undefined : undefined;
  useLayoutEffect(() => { // 默认高度 = 前 3 个任务（含展开的任务菜单）
    const rows = tasks.length > 3 ? box.current.querySelectorAll(':scope > .sb-task') : [];
    if (rows.length > 3) setAutoH(Math.round(rows[3].offsetTop - box.current.offsetTop + 2)); else if (tasks.length <= 3) setAutoH(null);
  }, [tasks.length, cur, menuOpen, collapsed]);
  useEffect(() => { const el = box.current.querySelector('.sb-task.active'); if (el) el.scrollIntoView({ block: 'nearest' }); }, [cur]);
  const drag = (e) => {
    e.preventDefault();
    const y0 = e.clientY, h0 = box.current.getBoundingClientRect().height;
    const move = (ev) => setUserH(Math.round(Math.max(90, Math.min(window.innerHeight * 0.5, h0 + ev.clientY - y0))));
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); document.body.classList.remove('resizing-v'); };
    document.body.classList.add('resizing-v');
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  };
  const select = (t) => {
    if (t.id === cur && SCOPED.includes(view.type)) { setMenuOpen((v) => !v); return; }
    T.setCur(t.id); setMenuOpen(true);
    if (['running', 'pending', 'pausing'].includes(t.status)) open({ type: 'tmonitor', tab: 'live' });
    else if (!SCOPED.includes(view.type)) open({ type: 'task' });
  };
  const act = (f) => (e) => { e.stopPropagation(); f(); };
  return (
    <>
      <div className={`sb-tasks ${tasks.length > 3 ? 'many' : ''}`} data-tour="tasks" ref={box} style={h ? { maxHeight: h, height: h } : undefined}>
        {!tasks.length && !collapsed && <div className="sb-empty">还没有任务，点击上方“添加目录”</div>}
        {tasks.map((t) => {
          const done = (live[t.id] && live[t.id].done) || (t.parsed + t.skipped + t.duplicate + t.failed);
          const pct = t.total ? Math.round(done / t.total * 100) : 0;
          const on = t.id === cur, shown = on && menuOpen;
          return (
            <React.Fragment key={t.id}>
              <div className={`sb-task ${on ? 'active' : ''} ${shown ? 'open' : ''}`} onClick={() => select(t)} title={t.dir}>
                <span className={`dot s-${t.status}`} />
                {!collapsed && <>
                  <div className="sbt-main">
                    <div className="sbt-name">{t.name}{t.watch ? <span className="watch-dot" title={`已开启定时监测更新（每天 ${(config && config.watch && config.watch.time) || ''}）`}> 📡</span> : null}</div>
                    <div className="sbt-meta"><span className={`status s-${t.status}`}>{STATUS_LABEL[t.status]}</span>{isActive(t) ? <>{` ${pct}%`}{t.eta && t.eta.remainingMs !== null ? <> · <EtaLine eta={t.eta} compact /></> : null}</> : t.status === 'pending' ? ` · 第 ${t.queuePos} 位` : t.status === 'draft' ? '' : ` · ${t.parsed} 解析`}</div>
                    {isActive(t) && <div className="sbt-bar"><div style={{ width: `${pct}%` }} /></div>}
                  </div>
                  <div className="sbt-ops">
                    {['draft', 'interrupted', 'paused', 'cancelled'].includes(t.status) && <button className="icon-btn tiny start" title={t.status === 'draft' ? '开始解析' : '继续（从断点）'} onClick={act(() => startParse(t.id, t.status === 'draft' ? 'start' : 'resume'))}>▶</button>}
                    {t.status === 'running' && <button className="icon-btn tiny pause" title="暂停（可从断点继续）" onClick={act(() => api.pauseTask(t.id).then(T.refresh))}>⏸</button>}
                  </div>
                  <span className="sbt-caret" title={shown ? '收起任务详情菜单' : '展开任务详情菜单'}>{shown ? '▾' : '▸'}</span>
                </>}
              </div>
              {shown && <div className="sb-group sb-task-menu" data-tour="task-menu">{TASK_NAV.map(item)}</div>}
            </React.Fragment>
          );
        })}
      </div>
      {!collapsed && tasks.length > 3 && <div className="sb-tasks-grip" title="上下拖动调整任务列表高度（双击恢复默认）" onMouseDown={drag} onDoubleClick={() => setUserH(null)} />}
    </>
  );
}
