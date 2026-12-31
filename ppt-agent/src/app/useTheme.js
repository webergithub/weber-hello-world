import { useEffect, useState } from 'react';
import { api, on } from '../lib/api';
import { useText } from '../lib/store';

/** 界面主题：黑色 / 白色 / 跟随系统。返回 pick(模式)：只换界面；保存到设置由调用处做（App 的 setTheme） */
export function useTheme() {
  const [mode, setMode] = useText('ppta.theme', 'system');
  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  const [sys, setSys] = useState(() => (mq && mq.matches ? 'light' : 'dark'));
  const theme = mode === 'system' ? sys : mode;
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  useEffect(() => {
    api.systemTheme().then(setSys).catch(() => {});
    const change = () => setSys(mq.matches ? 'light' : 'dark');
    if (mq) mq.addEventListener('change', change);
    const off = on('systemTheme', setSys);
    return () => { off(); if (mq) mq.removeEventListener('change', change); };
  }, []);
  return setMode;
}
