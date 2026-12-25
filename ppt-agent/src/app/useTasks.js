import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, on, quietly } from '../lib/api';
import { STATUS_LABEL } from '../lib/format';
import { recall, remember } from '../lib/lastNums';
import { liveStore } from '../lib/liveStore';
import { useJson } from '../lib/store';

const top = (list) => list.filter((t) => !t.parent_id); // 总任务（子任务在总任务的“子任务”页签中）

/**
 * 解析任务：列表（先用上次记住的，接口返回后替换）、实时状态、当前任务；主进程每 120ms 合并推送一批状态。
 * onEnd()：有任务结束，解析结果变了。返回的 slow = 给页面用的任务列表（v3.23）：任务增减 / 状态 / 名称变化时立即更新，
 * 其余最多 3 秒更新一次；要看实时进度的页面用 liveStore 的 useLive()。
 */
export function useTasks({ toast, onEnd }) {
  const [all, setAll] = useState(() => recall('sidebar.tasks', []));
  const tasks = useMemo(() => top(all), [all]);
  const [live, setLive] = useState({});
  const [cur, setCur] = useJson('ppta.curTask', null);
  const ref = useRef(all); // 事件回调里用的最新列表
  const loaded = useRef(false);
  const refresh = useCallback(() => quietly(() => api.tasks()).then((t) => { loaded.current = true; setAll(t); }), []);
  useEffect(() => { ref.current = all; if (loaded.current) remember('sidebar.tasks', top(all).slice(0, 200)); }, [all]);
  useEffect(() => { if (tasks.length && !tasks.some((t) => t.id === cur)) setCur(tasks[0].id); if (!tasks.length && cur) setCur(null); }, [tasks]);
  useEffect(() => { liveStore.set((st) => ({ ...st, liveTasks: live, allTasks: all, tasks })); }, [live, all, tasks]);

  useEffect(() => {
    refresh();
    const last = {}; // 每个任务上一次的状态
    const find = (id) => ref.current.find((x) => x.id === id);
    const onTask = (t) => {
      setLive((m) => ({ ...m, [t.id]: t }));
      const before = last[t.id] !== undefined ? last[t.id] : (find(t.id) || {}).status;
      last[t.id] = t.status;
      if (before === t.status || t.parent_id) return; // 子任务的完成 / 暂停由总任务汇总提示
      // 从排队 / 解析中 / 暂停中变为结束时提示一次
      if (!['done', 'failed', 'cancelled', 'paused'].includes(t.status) || !t.finished_at || t.quiet || !['pending', 'running', 'pausing'].includes(before)) return;
      onEnd();
      const repeat = /增量扫描|补扫/.test(t.message || '') ? 0 : (t.skipped || 0) + (t.duplicate || 0);
      toast(`任务「${t.name}」${STATUS_LABEL[t.status]}：${t.message || ''}${repeat ? `（${repeat} 个文件已解析过，可在“解析任务”中选择是否重新解析）` : ''}`, t.status === 'failed' ? 'error' : 'info', { label: '查看任务', link: { type: 'task', id: t.id }, cat: '解析任务' });
    };
    // 开始 / 排队 / 暂停 / 结束时再整体刷新一次（其他任务的排队位置等）；解析中的进度更新不刷新
    let timer = null;
    const soft = () => { clearTimeout(timer); timer = setTimeout(refresh, 400); };
    const off = on('taskBatch', (list) => {
      if (list.some((t) => t.status !== 'running' || (find(t.id) || {}).status !== 'running')) soft();
      setAll((ts) => {
        const byId = new Map(list.map((t) => [t.id, t]));
        const known = new Set(ts.map((t) => t.id));
        if (list.some((t) => !known.has(t.id))) setTimeout(refresh, 0);
        return ts.map((t) => (byId.has(t.id) ? { ...t, ...byId.get(t.id) } : t));
      });
      list.forEach(onTask);
    });
    return () => { off(); clearTimeout(timer); };
  }, []);

  const [slowAll, setSlow] = useState([]);
  const slowKey = useRef(''), slowTimer = useRef(null);
  useEffect(() => {
    const key = all.map((t) => `${t.id}:${t.status}:${t.name}:${t.watch ? 1 : 0}:${t.deleted ? 1 : 0}`).join('|');
    if (key !== slowKey.current) { slowKey.current = key; clearTimeout(slowTimer.current); slowTimer.current = null; setSlow(all); return; }
    if (!slowTimer.current) slowTimer.current = setTimeout(() => { slowTimer.current = null; setSlow(ref.current); }, 3000);
  }, [all]);
  useEffect(() => () => clearTimeout(slowTimer.current), []);
  const slow = useMemo(() => ({ all: slowAll, tasks: top(slowAll) }), [slowAll]);
  return { all, tasks, live, cur, setCur, refresh, slow };
}
