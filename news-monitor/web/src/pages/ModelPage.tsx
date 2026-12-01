import React, { useCallback } from 'react';
import { useApp } from '../store';
import { DataTable, Col } from '../components/DataTable';
import { PageHelp } from '../components/ui';
import { ModelConnectionPanel, McCall } from '../model-connection/ModelConnectionPanel';
import { fmtTime } from '../lib/format';

const cols: Col<McCall>[] = [
  { key: 'time', title: '时间', width: 140, type: 'date', render: (r) => fmtTime(r.time) },
  { key: 'label', title: '功能', width: 120 },
  { key: 'profile', title: '连接', width: 120 },
  { key: 'model', title: '模型', width: 160 },
  { key: 'ok', title: '结果', width: 70, value: (r) => (r.ok ? '成功' : '失败'), render: (r) => <span className={`st ${r.ok ? 'st-ok' : 'st-err'}`}>{r.ok ? '成功' : '失败'}</span> },
  { key: 'ms', title: '耗时(ms)', width: 90, type: 'number' },
  { key: 'tokens', title: 'Tokens', width: 80, type: 'number' },
  { key: 'inChars', title: '输入字数', width: 80, type: 'number', hidden: true },
  { key: 'error', title: '错误 / 回复预览', width: 360, value: (r) => r.error || r.preview, render: (r) => <span className="cell-2 small" title={r.hint}>{r.error ? `${r.error}${r.hint ? ` 💡${r.hint}` : ''}` : r.preview}</span> },
];

export function ModelPage() {
  const { confirm, toast, on, refresh } = useApp();
  const subscribe = useCallback((fn: (c: McCall) => void) => on('model.call', fn), [on]);
  return (
    <div className="page">
      <div className="page-head"><h1>🔌 模型连接</h1><span className="sub">所有使用大模型的功能都通过这里配置的连接调用</span></div>
      <ModelConnectionPanel confirm={(m) => confirm(m)} toast={(l, m) => { toast(l, m, { category: '模型连接' }); refresh(); }} subscribeCalls={subscribe}
        renderCalls={(rows) => <div style={{ height: 340, display: 'flex' }}><DataTable id="model-calls" rows={rows} columns={cols} rowKey={(r) => r.id} defaultSort={{ key: 'time', dir: 'desc' }} /></div>} />
      <PageHelp title="模型连接" guideAnchor="模型连接">
        <ol><li>选服务商（会自动填好地址和模型），粘贴 API Key，点“🔌 测试”看每一项检查结果，再“保存”。</li><li>打开“允许连接模型接口”后，远程模型才会被调用；本地模型（Ollama 等）不受此开关限制。</li><li>“功能使用”里可以逐项关闭大模型，或为某个功能指定不同的连接。</li><li>“调用记录”实时显示每次调用的耗时、Tokens 和错误原因。</li></ol>
      </PageHelp>
    </div>
  );
}
