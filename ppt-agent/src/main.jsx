import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import StartupDataDir from './components/DataDirDialog';
import './styles.css';

import ErrorBoundary from './components/ErrorBoundary';

// v3.25：界面的未捕获错误与未处理的 Promise 拒绝都写入运行日志（带堆栈），便于分析崩溃
const clientErr = (msg) => { try { window.ppta && window.ppta.call('clientLog', 'error', msg); } catch { /* ignore */ } };
const stackOf = (e) => (e && e.stack ? `\n堆栈：\n${String(e.stack).split('\n').slice(1, 8).join('\n')}` : '');
window.addEventListener('error', (e) => clientErr(`界面错误：${e.message}${e.filename ? `（${String(e.filename).split('/').pop()}:${e.lineno}:${e.colno}）` : ''}${stackOf(e.error)}`));
window.addEventListener('unhandledrejection', (e) => { const r = e.reason; clientErr(`界面未处理的异步错误：${(r && r.message) || r}${stackOf(r)}`); });
// 启动时先在单独的窗口中选择数据目录（#boot-datadir），选定后主进程再创建资料库与主窗口
createRoot(document.getElementById('root')).render(<ErrorBoundary name="整个界面">{location.hash === '#boot-datadir' ? <StartupDataDir /> : <App />}</ErrorBoundary>);
