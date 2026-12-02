import React from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider } from './store';
import { App } from './App';
import './styles.css';

// UI errors go to the app's single log file (deduplicated, at most 20 per minute)
let sent = 0; const recent = new Set<string>();
const report = (message: string, stack?: string) => {
  const key = message + (stack || '').slice(0, 200); if (recent.has(key) || sent > 20) return;
  recent.add(key); sent++; setTimeout(() => { recent.delete(key); sent--; }, 60000);
  fetch('/api/log/client', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message, stack, url: location.href }) }).catch(() => {});
};
window.addEventListener('error', (e) => report(e.message || '界面错误', e.error?.stack));
window.addEventListener('unhandledrejection', (e) => report(`未处理的 Promise 拒绝：${e.reason?.message || e.reason}`, e.reason?.stack));

createRoot(document.getElementById('root')!).render(<AppProvider><App /></AppProvider>);
