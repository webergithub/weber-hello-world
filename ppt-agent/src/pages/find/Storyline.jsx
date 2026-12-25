import React from 'react';
import { api } from '../../lib/api';
import { usePageData } from '../../lib/usePageData';
import { useApp } from '../../app/ctx';

// 使用故事线（v261224）：从解析到交付的六步，数字是每一步已有的内容，点击进入该步的主页面；顺序与侧栏分组一致
const STEPS = [
  ['①', '解析任务', 'monitor', (n) => `${n.tasks} 个任务`],
  ['②', '整理资料', 'alllib', (n) => `${n.files} 个文档`],
  ['③', '提炼知识', 'llmwiki', (n) => `${n.wiki} 份已炼丹`],
  ['④', '查找问答', 'ask', (n) => `${n.asks} 个会话`],
  ['⑤', '生成 PPT', 'work', (n) => `${n.works} 份工作`],
  ['⑥', '处理交付', 'pptproc', (n) => `${n.procs} 次处理`],
];

export default function Storyline() {
  const app = useApp();
  const n = usePageData('storyline', () => api.storyline(), { light: true, deps: [app.taskTick] }).data;
  return (
    <div className="story">
      {STEPS.map(([no, name, type, text]) => (
        <button key={type} className="story-step" onClick={() => app.go({ type })}>
          <span className="story-no">{no}</span><b>{name}</b><span className="muted small">{n ? text(n) : '…'}</span>
        </button>
      ))}
    </div>
  );
}
