import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './app/App';
import StartupDataDir from './app/DataDirDialog';
import ErrorBoundary from './app/ErrorBoundary';
import { logError, stackOf } from './lib/api';
import './styles.css';

// v3.25：界面的未捕获错误与未处理的 Promise 拒绝都写入运行日志（带堆栈），便于分析崩溃
window.addEventListener('error', (e) => logError(`界面错误：${e.message}${e.filename ? `（${String(e.filename).split('/').pop()}:${e.lineno}:${e.colno}）` : ''}${stackOf(e.error)}`));
window.addEventListener('unhandledrejection', (e) => { const r = e.reason; logError(`界面未处理的异步错误：${(r && r.message) || r}${stackOf(r)}`); });
// 启动时先在单独的窗口中选择数据目录（#boot-datadir），选定后主进程再创建资料库与主窗口
createRoot(document.getElementById('root')).render(<ErrorBoundary name="整个界面">{location.hash === '#boot-datadir' ? <StartupDataDir /> : <App />}</ErrorBoundary>);
