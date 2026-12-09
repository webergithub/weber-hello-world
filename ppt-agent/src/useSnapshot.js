import { useEffect, useRef, useState } from 'react';
import { api, on } from './api';

/**
 * 统计快照（v3.24）：打开页面时先显示上次保存的统计（服务端快照，很快），再异步检查数据是否有变化（info.fresh = false 时界面显示“有更新”），
 * 用户点“↻ 刷新”才重新计算。资料库变化（library 事件）只重新检查，不重算。
 * fetcher(mode)：mode = 'get' | 'refresh'，返回数据；默认用通用接口 api.snap(name, args, mode)。
 */
export function useSnapshot(name, args, { fetcher = null, deps = [] } = {}) {
  const [data, setData] = useState(null);
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const argsRef = useRef(args);
  argsRef.current = args;
  const fetch = (mode) => (fetcher ? fetcher(mode) : api.snap(name, argsRef.current, mode).then((r) => r.data));
  const check = () => api.snapInfo(name, argsRef.current).then(setInfo).catch(() => {});
  const load = async (mode = 'get') => {
    if (mode === 'refresh') setBusy(true);
    try { const d = await fetch(mode); setData(d); await check(); return d; } finally { setBusy(false); }
  };
  useEffect(() => { let off = false; fetch('get').then((d) => { if (!off) { setData(d); check(); } }).catch(() => { if (!off) setData((x) => x); }); return () => { off = true; }; }, deps);
  useEffect(() => on('library', () => check()), deps);
  return { data, setData, info, busy, refresh: () => load('refresh'), reload: () => load('get'), check };
}
