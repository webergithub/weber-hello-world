// Unified progress + interaction log for every AI analysis in the app.
// Coarse progress bar by default; "详情" (folded) shows model / address, the prompts sent, the reply as it streams,
// the HTTP requests (address, status, request id) and the parse result. Fed by server 'ai.trace' events.
import React, { useEffect, useRef, useState } from 'react';
import { useEvent } from '../store';

type Req = { url: string; model: string; key: string; bytes: number; status: number | null; ms: number | null; requestId: string; error: string };
export type AiTrace = {
  traceId: string; startedAt: number; phase: 'start' | 'request' | 'stream' | 'reply' | 'parse' | 'done';
  label?: string; engine?: string; model?: string; url?: string; protocol?: string; system?: string; user?: string; inChars?: number;
  chars?: number; text?: string; ms?: number; tokens?: number; requests?: Req[]; ok?: boolean; error?: string; summary?: string;
};

const newId = () => `ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** Start a traced AI call: returns the trace id to send with the request, and the live state for <AiProgress>. */
export function useAiTrace() {
  const [trace, setTrace] = useState<AiTrace | null>(null);
  const idRef = useRef<string | null>(null);
  useEvent('ai.trace', (e: any) => {
    if (e.traceId !== idRef.current) return;
    setTrace((t) => {
      const base: AiTrace = t || { traceId: e.traceId, startedAt: Date.now(), phase: 'start' };
      const next: AiTrace = { ...base, ...e };
      if (e.phase === 'stream') next.text = e.text;
      if (e.phase === 'done' && e.ok === undefined) next.ok = base.ok;
      return next;
    });
  });
  const start = () => { const id = newId(); idRef.current = id; setTrace({ traceId: id, startedAt: Date.now(), phase: 'start' }); return id; };
  /** mark the end from the HTTP response, in case the last trace event was lost */
  const finish = (ok: boolean, error?: string) => setTrace((t) => (t && t.phase !== 'done' ? { ...t, phase: 'done', ok, error: error || t.error } : t));
  return { trace, start, finish, clear: () => { idRef.current = null; setTrace(null); } };
}

const PHASE_TEXT: Record<AiTrace['phase'], string> = { start: '准备请求…', request: '已发送，等待模型回复…', stream: '正在接收回复', reply: '回复完成，正在整理…', parse: '正在解析结果…', done: '完成' };
function percent(t: AiTrace) {
  switch (t.phase) {
    case 'start': return 5; case 'request': return 15;
    case 'stream': return Math.round(25 + 60 * (1 - Math.exp(-(t.chars || 0) / 1500)));
    case 'reply': return 88; case 'parse': return 94; default: return 100;
  }
}

export function AiProgress({ trace, onClose, title }: { trace: AiTrace | null; onClose?: () => void; title?: string }) {
  const [, tick] = useState(0);
  const replyRef = useRef<HTMLPreElement>(null);
  const running = !!trace && trace.phase !== 'done';
  useEffect(() => { if (!running) return; const t = setInterval(() => tick((n) => n + 1), 500); return () => clearInterval(t); }, [running]);
  useEffect(() => { if (replyRef.current) replyRef.current.scrollTop = replyRef.current.scrollHeight; }, [trace?.text]);
  if (!trace) return null;
  const secs = ((trace.phase === 'done' && trace.ms ? trace.ms : Date.now() - trace.startedAt) / 1000).toFixed(trace.phase === 'done' ? 1 : 0);
  const failed = trace.phase === 'done' && trace.ok === false;
  const pct = percent(trace);
  const label = title || trace.label || 'AI 分析';
  const head = failed ? `✖ ${label}失败` : trace.phase === 'done' ? `✔ ${label}完成` : `🤖 ${label}：${PHASE_TEXT[trace.phase]}`;
  return (
    <div className={`ai-run ${failed ? 'bad' : trace.phase === 'done' ? 'ok' : ''}`}>
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        <b className="nowrap">{head}</b>
        <span className="muted small ellipsis">{[`${secs} 秒`, trace.chars ? `已接收 ${trace.chars.toLocaleString()} 字` : '', trace.tokens ? `${trace.tokens} tokens` : '', trace.summary || ''].filter(Boolean).join(' · ')}</span>
        <span className="grow" />
        {onClose && !running && <button className="icon-btn" style={{ width: 22, height: 22 }} onClick={onClose}>✕</button>}
      </div>
      <div className="progress" style={{ marginTop: 6 }}><i style={{ width: `${pct}%`, background: failed ? 'var(--danger)' : trace.phase === 'done' ? 'var(--ok)' : undefined }} /></div>
      {failed && trace.error && <div className="small" style={{ marginTop: 6, color: 'var(--danger)' }}>{trace.error}</div>}
      <details className="ai-details">
        <summary>详情（交互日志）</summary>
        <div className="kv"><span>引擎 / 模型</span><span>{trace.engine === 'fake' ? '本地测试替身' : trace.model || '—'}</span></div>
        {trace.url && <div className="kv"><span>接口地址</span><span>{trace.url}（{trace.protocol === 'messages' ? 'Messages 协议' : 'OpenAI 兼容协议'}）</span></div>}
        {trace.inChars !== undefined && <div className="kv"><span>发送内容</span><span>{trace.inChars.toLocaleString()} 字</span></div>}
        {trace.system && <details><summary className="small">系统提示词</summary><pre className="ai-pre">{trace.system}</pre></details>}
        {trace.user && <details><summary className="small">发送给模型的内容{(trace.inChars || 0) > (trace.user || '').length ? `（前 ${trace.user.length} 字）` : ''}</summary><pre className="ai-pre">{trace.user}</pre></details>}
        <div className="small muted" style={{ marginTop: 6 }}>模型回复{running ? '（实时）' : ''}</div>
        <pre ref={replyRef} className="ai-pre">{trace.text || (running ? '…' : '（无）')}</pre>
        {(trace.requests || []).map((q, i) => (
          <div key={i} className="small muted">请求 {i + 1}：{q.url} · 模型 {q.model} · Key {q.key} · {q.bytes} B · HTTP {q.status ?? '—'}{q.ms != null ? ` · ${q.ms}ms` : ''}{q.requestId ? ` · 请求 ID ${q.requestId}` : ''}{q.error ? ` · ${q.error.slice(0, 160)}` : ''}</div>
        ))}
        {trace.summary && <div className="kv"><span>解析结果</span><span>{trace.summary}</span></div>}
      </details>
    </div>
  );
}
