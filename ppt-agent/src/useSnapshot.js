import { useEffect, useRef, useState } from 'react';
import { api, on } from './api';
import { usePageData } from './usePageData';

/**
 * 统计快照（v3.24）：服务端保存上次的统计结果，用户点“↻ 刷新”才重新计算；info.fresh = false 时界面显示“有更新”。
 * v3.34：界面自己也保存一份（usePageData），打开页面立即显示，不等主进程；服务端的结果比界面新时才再取一次。
 * fetcher(mode, part)：mode = 'get' | 'refresh'，返回数据，part(部分结果) 在第一次加载时逐步显示；默认用通用接口 api.snap(name, args, mode)。
 */
export function useSnapshot(name, args, { fetcher = null } = {}) {
  const [info, setInfo] = useState(null);
  const argsRef = useRef(args); argsRef.current = args;
  const key = `snap:${name}:${JSON.stringify(args)}`;
  const keyRef = useRef(key); keyRef.current = key;
  const page = usePageData(key, async ({ force, part }) => {
    const mode = force ? 'refresh' : 'get';
    const d = await (fetcher ? fetcher(mode, part) : api.snap(name, argsRef.current, mode).then((r) => r.data));
    check();
    return d;
  }, { once: true, atHint: info && info.at, staleHint: !!(info && info.has !== false && info.fresh === false) });
  const pageRef = useRef(page); pageRef.current = page;
  function check() {
    const k = keyRef.current;
    return api.snapInfo(name, argsRef.current).then((i) => { if (keyRef.current === k) setInfo(i); return i; }).catch(() => null);
  }
  // 显示的是保存的那份：服务端后来又统计过（如在别的页面刷新）就取新的
  useEffect(() => { check().then((i) => { const p = pageRef.current; if (i && i.at && p.data && p.saved && p.at < i.at) p.reload(); }); }, [key]);
  useEffect(() => on('library', () => check()), []);
  return { data: page.data, partial: page.partial, at: page.at, setData: page.setData, info, busy: page.busy, refresh: page.refresh, reload: page.reload, check };
}
