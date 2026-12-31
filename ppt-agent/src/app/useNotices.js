import { useCallback, useEffect, useRef, useState } from 'react';
import { on } from '../lib/api';
import { useJson } from '../lib/store';

const KEEP = 500;
const CATS = [[/任务|解析|扫描/, '解析任务'], [/搜索|检索/, '智能搜索'], [/导出/, '导出'], [/转换|黑底|白底/, 'PPT 处理'], [/回收站|删除|还原/, '回收站'], [/设置|快捷键|主题|接口/, '设置']];
const catOf = (msg) => (CATS.find(([re]) => re.test(msg)) || [null, '其他'])[1];

/**
 * 提示与通知：右下角的提示几秒后消失，同时记入“维护 → 通知管理”（本机保存最近 500 条）。
 * toast(文字, 级别, { label, cat, link, run })：link = 可以保存的跳转目标，在通知里点一下能再跳一次；open(link) 由 App 提供。
 */
export function useNotices(open) {
  const [notices, setNotices] = useJson('ppta.notices', []);
  const [toasts, setToasts] = useState([]);
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => on('trashRestore', (e) => {
    if (!e || e.kind !== 'notices' || !e.data || !Array.isArray(e.data.items)) return;
    setNotices((n) => { const have = new Set(n.map((x) => x.id)); return [...e.data.items.filter((x) => !have.has(x.id)), ...n].sort((a, b) => b.at - a.at).slice(0, KEEP); });
  }), []);
  const toast = useCallback((msg, kind = 'info', action) => {
    const { label, link = null, cat } = action || {};
    const id = Math.random();
    const run = action && (action.run || (link ? () => openRef.current(link) : null));
    setToasts((t) => [...t, { id, msg, kind, action: run ? { label: label || '查看', run } : null }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 8000 : 5000);
    setNotices((n) => [{ id: `${Date.now()}-${Math.round(id * 1e6)}`, at: Date.now(), msg, kind, link, label, cat: cat || catOf(msg), read: false }, ...n].slice(0, KEEP));
  }, []);
  return { notices, setNotices, toasts, toast };
}
