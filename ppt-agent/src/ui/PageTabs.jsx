import React from 'react';
import { useApp } from '../app/ctx';
import { MENU_ITEMS, menuOf } from '../app/menuLayout';

/** 页头标题：同一个菜单下有几个页面时显示为可切换的页签，否则只是标题。page = 当前页面；children = 标题后面的数量等 */
export default function PageTabs({ page, children }) {
  const app = useApp();
  const m = MENU_ITEMS[menuOf(page)];
  return <>
    <div className="page-tabs">{m.tabs.map(([k, label]) => <button key={k} data-page={k} className={k === page ? 'on' : ''} onClick={() => k !== page && app.go({ type: k })}>{label}</button>)}</div>
    {children && <span className="vh-note">{children}</span>}
  </>;
}
