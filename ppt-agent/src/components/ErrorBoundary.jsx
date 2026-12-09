import React from 'react';

const log = (msg) => { try { window.ppta && window.ppta.call('clientLog', 'error', msg); } catch { /* ignore */ } };

// 界面出错保护（v3.25）：某个页面渲染出错时只替换该区域，不让整个程序白屏；错误与组件栈写入运行日志
export default class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err, info) {
    log(`界面渲染出错（${this.props.name || '页面'}）：${err && err.message}\n堆栈：\n${(err && err.stack || '').split('\n').slice(1, 8).join('\n')}\n组件：${(info && info.componentStack || '').split('\n').filter(Boolean).slice(0, 8).join(' ← ')}`);
  }
  componentDidUpdate(prev) { if (this.state.err && prev.resetKey !== this.props.resetKey) this.setState({ err: null }); } // eslint-disable-line react/no-did-update-set-state
  render() {
    if (!this.state.err) return this.props.children;
    return (
      <div className="view"><div className="err-box">
        <h3>⚠ 这个页面出错了</h3>
        <div className="muted">{String(this.state.err && this.state.err.message || this.state.err)}</div>
        <div className="row">
          <button className="btn primary" onClick={() => this.setState({ err: null })}>重新加载此页面</button>
          <button className="btn" onClick={() => location.reload()}>重新加载界面</button>
          {this.props.onLogs && <button className="btn ghost" onClick={this.props.onLogs}>查看运行日志</button>}
        </div>
      </div></div>
    );
  }
}
