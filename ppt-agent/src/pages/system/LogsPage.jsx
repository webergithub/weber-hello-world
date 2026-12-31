import React from 'react';
import RefreshBar from '../../ui/RefreshBar';
import JobsView from './JobsView';
import LogView from './LogView';

/** 运行日志 + 异步任务两个页签；active = 进行中的异步任务数 */
export default function LogsPage({ tab = 'log', setTab, active }) {
  const jobs = tab === 'jobs';
  return (
    <div className="view">
      <div className="view-head">
        <div className="vh-title">{jobs ? '⏱ 异步任务' : '📜 运行日志'}</div>
        <div className="seg log-tabs">
          <button className={jobs ? '' : 'on'} onClick={() => setTab('log')}>📜 运行日志</button>
          <button className={jobs ? 'on' : ''} onClick={() => setTab('jobs')}>⏱ 异步任务{active ? `（${active}）` : ''}</button>
        </div>
        <div className="spacer" /><RefreshBar />
      </div>
      <div className={`tab-body${jobs ? ' pad flex-col' : ''}`}>{jobs ? <JobsView /> : <LogView />}</div>
    </div>
  );
}
