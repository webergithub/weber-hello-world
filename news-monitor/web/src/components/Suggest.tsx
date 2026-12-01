// AI suggestion editors shared by the new-topic wizard and the terms / sources pages.
import React, { useState } from 'react';
import { ApiError, POST } from '../api';
import { AiMissing } from './ui';
import { SOURCE_TYPES } from '../lib/format';

export type TermSug = { term: string; lang?: string; kind?: string; note?: string; exists?: boolean; on?: boolean; origin?: string };
export type SourceSug = { name: string; url: string; type: string; category?: string; reason?: string; keyword_filter?: boolean; exists?: boolean; on?: boolean; origin?: string; feed_url?: string };

export function useAiCall() {
  const [busy, setBusy] = useState(false); const [missing, setMissing] = useState<string | null>(null); const [error, setError] = useState('');
  const call = async <T,>(path: string, body: any = {}): Promise<T | null> => {
    setBusy(true); setMissing(null); setError('');
    try { return await POST<T>(path, body); } catch (e: any) {
      if (e instanceof ApiError && e.code === 'MODEL_NOT_READY') setMissing(e.message); else setError(e.message); return null;
    } finally { setBusy(false); }
  };
  const status = busy ? <div className="callout">⏳ AI 正在分析，请稍候…</div> : missing ? <AiMissing reason={missing} /> : error ? <div className="callout warn">AI 调用失败：{error}</div> : null;
  return { busy, call, status };
}

export function TermEditor({ list, setList }: { list: TermSug[]; setList: (l: TermSug[]) => void }) {
  const [input, setInput] = useState('');
  const add = () => {
    const parts = input.split(/[,，;；\n]/).map((s) => s.trim()).filter(Boolean);
    const have = new Set(list.map((x) => x.term.toLowerCase()));
    setList([...list, ...parts.filter((p) => !have.has(p.toLowerCase())).map((term) => ({ term, kind: '手工', origin: 'manual', on: true }))]); setInput('');
  };
  const upd = (i: number, patch: Partial<TermSug>) => setList(list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <div>
      <div className="row" style={{ marginBottom: 8 }}>
        <input className="input grow" placeholder="手工补充跟踪词，多个用逗号分隔，回车添加" value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <button className="btn" onClick={add} disabled={!input.trim()}>＋ 添加</button>
        <button className="btn ghost sm" onClick={() => setList(list.map((x) => ({ ...x, on: !x.exists })))}>全选</button>
        <button className="btn ghost sm" onClick={() => setList(list.map((x) => ({ ...x, on: false })))}>全不选</button>
      </div>
      <div className="suggest-list" style={{ maxHeight: 360 }}>
        {list.map((x, i) => (
          <div key={i} className={`suggest-row ${x.exists ? 'dim' : ''}`}>
            <input type="checkbox" checked={!!x.on && !x.exists} disabled={x.exists} onChange={(e) => upd(i, { on: e.target.checked })} />
            <input className="input sm" style={{ width: 220 }} value={x.term} onChange={(e) => upd(i, { term: e.target.value })} />
            <input className="input sm" style={{ width: 60 }} value={x.lang || ''} placeholder="语言" onChange={(e) => upd(i, { lang: e.target.value })} />
            <input className="input sm" style={{ width: 80 }} value={x.kind || ''} placeholder="类型" onChange={(e) => upd(i, { kind: e.target.value })} />
            <span className="muted small grow ellipsis" title={x.note}>{x.exists ? '已在清单中' : x.note}</span>
            <span className={`tag ${x.origin === 'manual' ? 't3' : ''}`}>{x.origin === 'manual' ? '手工' : 'AI'}</span>
          </div>
        ))}
        {!list.length && <div className="empty small">暂无建议，可在上方手工添加</div>}
      </div>
    </div>
  );
}

export function SourceEditor({ list, setList }: { list: SourceSug[]; setList: (l: SourceSug[]) => void }) {
  const [n, setN] = useState({ name: '', url: '', type: 'website' });
  const add = () => {
    let url = n.url.trim(); if (!/^https?:\/\//.test(url)) url = 'https://' + url;
    setList([...list, { ...n, url, name: n.name || url.replace(/^https?:\/\//, '').split('/')[0], origin: 'manual', on: true, keyword_filter: !['official', 'newsroom', 'linkedin', 'facebook', 'x'].includes(n.type) }]); setN({ name: '', url: '', type: n.type });
  };
  const upd = (i: number, patch: Partial<SourceSug>) => setList(list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <div>
      <div className="row" style={{ marginBottom: 8 }}>
        <input className="input" style={{ width: 160 }} placeholder="名称（可空）" value={n.name} onChange={(e) => setN({ ...n, name: e.target.value })} />
        <input className="input grow" placeholder="网址，如 https://www.redhat.com/en/about/newsroom" value={n.url} onChange={(e) => setN({ ...n, url: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && n.url.trim() && add()} />
        <select className="input" value={n.type} onChange={(e) => setN({ ...n, type: e.target.value })}>{Object.entries(SOURCE_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <button className="btn" onClick={add} disabled={!n.url.trim()}>＋ 添加</button>
      </div>
      <div className="suggest-list" style={{ maxHeight: 400 }}>
        {list.map((x, i) => (
          <div key={i} className={`suggest-row ${x.exists ? 'dim' : ''}`}>
            <input type="checkbox" checked={!!x.on && !x.exists} disabled={x.exists} onChange={(e) => upd(i, { on: e.target.checked })} />
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                <input className="input sm" style={{ width: 200 }} value={x.name} onChange={(e) => upd(i, { name: e.target.value })} />
                <input className="input sm grow" value={x.url} onChange={(e) => upd(i, { url: e.target.value })} />
              </div>
              <div className="muted small ellipsis" style={{ marginTop: 2 }} title={x.reason}>{x.exists ? '已在监测范围中' : x.reason}</div>
            </div>
            <select className="input sm" value={x.type} onChange={(e) => upd(i, { type: e.target.value })}>{Object.entries(SOURCE_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <input className="input sm" style={{ width: 90 }} value={x.category || ''} placeholder="类别" onChange={(e) => upd(i, { category: e.target.value })} />
            <label className="check small" title="只在内容提到跟踪词时才通知"><input type="checkbox" checked={!!x.keyword_filter} onChange={(e) => upd(i, { keyword_filter: e.target.checked })} />仅命中词</label>
            <span className={`tag ${x.origin === 'manual' ? 't3' : x.origin === 'auto' ? 't2' : ''}`}>{x.origin === 'manual' ? '手工' : x.origin === 'auto' ? '自动' : 'AI'}</span>
          </div>
        ))}
        {!list.length && <div className="empty small">暂无来源，可在上方手工添加</div>}
      </div>
    </div>
  );
}
