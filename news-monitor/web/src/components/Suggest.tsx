// AI suggestion editors shared by the new-topic wizard and the terms / sources pages.
import React, { useState } from 'react';
import { ApiError, POST } from '../api';
import { AiMissing } from './ui';
import { AiProgress, useAiTrace } from './AiProgress';
import { SOURCE_TYPES } from '../lib/format';

export type TermSug = { term: string; lang?: string; kind?: string; note?: string; exists?: boolean; on?: boolean; origin?: string };
export type VendorSug = { name: string; category?: string; relation?: string; website?: string; exists?: boolean; on?: boolean; origin?: string };
export type SourceSug = { name: string; url: string; type: string; category?: string; lang?: string; reason?: string; keyword_filter?: boolean; site_map?: boolean; exists?: boolean; on?: boolean; origin?: string; feed_url?: string };
/** Source types that are websites (a structure map makes sense) */
export const SITE_MAP_OK = (type: string) => !['rss', 'news_search', 'linkedin', 'facebook', 'x', 'instagram', 'youtube', 'weibo', 'wechat'].includes(type);

/** Languages offered for tracking terms (code → name); the server sends the same list at /api/languages. */
export const LANGS: [string, string][] = [['zh', '中文'], ['en', '英语'], ['tr', '土耳其语'], ['fr', '法语'], ['es', '西班牙语'], ['de', '德语'], ['ar', '阿拉伯语'], ['ru', '俄语'], ['pt', '葡萄牙语'], ['it', '意大利语'], ['ja', '日语'], ['ko', '韩语'], ['nl', '荷兰语'], ['pl', '波兰语'], ['id', '印尼语'], ['ms', '马来语'], ['th', '泰语'], ['vi', '越南语'], ['hi', '印地语'], ['fa', '波斯语'], ['he', '希伯来语'], ['el', '希腊语'], ['sv', '瑞典语'], ['uk', '乌克兰语']];
export const LANG_NAME: Record<string, string> = Object.fromEntries(LANGS);

/** Every AI call: sends a trace id, shows the unified progress bar (details folded), missing-model and error states. */
export function useAiCall() {
  const [busy, setBusy] = useState(false); const [missing, setMissing] = useState<string | null>(null);
  const { trace, start, finish, clear } = useAiTrace();
  const call = async <T,>(path: string, body: any = {}): Promise<T | null> => {
    setBusy(true); setMissing(null);
    const traceId = start();
    try { const r = await POST<T>(path, { ...body, traceId }); finish(true); return r; } catch (e: any) {
      if (e instanceof ApiError && e.code === 'MODEL_NOT_READY') { setMissing(e.message); clear(); } else finish(false, e.message);
      return null;
    } finally { setBusy(false); }
  };
  const status = missing ? <AiMissing reason={missing} /> : trace ? <AiProgress trace={trace} onClose={clear} /> : null;
  return { busy, call, status };
}

/** Multi-select languages; AI-suggested ones are marked “建议”. */
export function LanguagePicker({ value, onChange, suggested = [], country }: { value: string[]; onChange: (v: string[]) => void; suggested?: string[]; country?: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? LANGS : LANGS.filter(([c]) => value.includes(c) || suggested.includes(c) || ['zh', 'en', 'tr', 'fr', 'es', 'de', 'ar', 'ru', 'pt', 'ja'].includes(c));
  const toggle = (c: string) => onChange(value.includes(c) ? value.filter((x) => x !== c) : [...value, c]);
  return (
    <div className="row" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
      <span className="muted small nowrap" style={{ paddingTop: 3 }}>{country ? <>所属国家 <b style={{ color: 'var(--text)' }}>{country}</b> · </> : null}监测语言</span>
      <div className="lang-chips">
        {shown.map(([c, n]) => <button key={c} type="button" className={`lang-chip ${value.includes(c) ? 'on' : ''}`} onClick={() => toggle(c)} title={c}>{n}{suggested.includes(c) && <span className="sug">建议</span>}</button>)}
        <button type="button" className="lang-chip" onClick={() => setAll(!all)}>{all ? '收起' : `更多语言（${LANGS.length}）`}</button>
      </div>
    </div>
  );
}

/** Guess a term's language from its script (used when the user leaves the language on “自动识别”). */
export function guessLang(term: string, langs: string[] = []): string {
  const has = (c: string) => !langs.length || langs.includes(c);
  if (/[\u3040-\u30ff]/.test(term)) return 'ja';
  if (/[\uac00-\ud7af]/.test(term)) return 'ko';
  if (/[\u4e00-\u9fff]/.test(term)) return 'zh';
  if (/[\u0600-\u06ff]/.test(term)) return 'ar';
  if (/[\u0400-\u04ff]/.test(term)) return 'ru';
  if (/[ğışİŞĞ]/.test(term) && has('tr')) return 'tr';
  if (/[ñ¿¡]/.test(term) && has('es')) return 'es';
  if (/[ß]|[äöü]/.test(term) && has('de')) return 'de';
  if (/[çéèêëàâîïôœùû]/i.test(term) && has('fr')) return 'fr';
  if (/[ãõ]/.test(term) && has('pt')) return 'pt';
  return 'en';
}

export const LangSelect = ({ value, onChange, langs, auto }: { value?: string; onChange: (v: string) => void; langs?: string[]; auto?: boolean }) => (
  <select className="input sm" style={{ width: 104 }} value={value || ''} onChange={(e) => onChange(e.target.value)} title="语言">
    <option value="">{auto ? '自动识别' : '（未标注）'}</option>
    {LANGS.filter(([c]) => !langs || langs.includes(c) || c === value).map(([c, n]) => <option key={c} value={c}>{n}</option>)}
  </select>
);

export function TermEditor({ list, setList, langs }: { list: TermSug[]; setList: (l: TermSug[]) => void; langs?: string[] }) {
  const [input, setInput] = useState(''); const [lang, setLang] = useState('');
  const add = () => {
    const parts = input.split(/[,，;；\n]/).map((s) => s.trim()).filter(Boolean);
    const have = new Set(list.map((x) => x.term.toLowerCase()));
    setList([...list, ...parts.filter((p) => !have.has(p.toLowerCase())).map((term) => ({ term, lang: lang || guessLang(term, langs), kind: '手工', origin: 'manual', on: true }))]); setInput('');
  };
  const upd = (i: number, patch: Partial<TermSug>) => setList(list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const byLang = list.reduce<Record<string, number>>((m, x) => { m[x.lang || ''] = (m[x.lang || ''] || 0) + 1; return m; }, {});
  return (
    <div>
      <div className="row" style={{ marginBottom: 8 }}>
        <LangSelect value={lang} onChange={setLang} langs={langs} auto />
        <input className="input grow" placeholder="手工补充跟踪词，多个用逗号分隔，回车添加" value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <button className="btn" onClick={add} disabled={!input.trim()}>＋ 添加</button>
        <button className="btn ghost sm" onClick={() => setList(list.map((x) => ({ ...x, on: !x.exists })))}>全选</button>
        <button className="btn ghost sm" onClick={() => setList(list.map((x) => ({ ...x, on: false })))}>全不选</button>
      </div>
      {Object.keys(byLang).length > 1 && <div className="muted small" style={{ marginBottom: 6 }}>{Object.entries(byLang).map(([c, n]) => `${LANG_NAME[c] || '未标注'} ${n}`).join(' · ')}</div>}
      <div className="suggest-list" style={{ maxHeight: 360 }}>
        {list.map((x, i) => (
          <div key={i} className={`suggest-row ${x.exists ? 'dim' : ''}`}>
            <input type="checkbox" checked={!!x.on && !x.exists} disabled={x.exists} onChange={(e) => upd(i, { on: e.target.checked })} />
            <input className="input sm" style={{ width: 220 }} value={x.term} onChange={(e) => upd(i, { term: e.target.value })} />
            <LangSelect value={x.lang} onChange={(v) => upd(i, { lang: v })} />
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

/** Related vendors (e.g. ICT suppliers such as Cisco): used to build the monitoring scope, never matched in content. */
export function VendorEditor({ list, setList }: { list: VendorSug[]; setList: (l: VendorSug[]) => void }) {
  const [n, setN] = useState({ name: '', website: '' });
  const add = () => { if (!n.name.trim()) return; let w = n.website.trim(); if (w && !/^https?:\/\//.test(w)) w = 'https://' + w; setList([...list, { name: n.name.trim(), website: w, category: 'ICT', relation: '', origin: 'manual', on: true }]); setN({ name: '', website: '' }); };
  const upd = (i: number, patch: Partial<VendorSug>) => setList(list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <div>
      <div className="row" style={{ marginBottom: 8 }}>
        <input className="input" style={{ width: 180 }} placeholder="厂商名称，如 Cisco" value={n.name} onChange={(e) => setN({ ...n, name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <input className="input grow" placeholder="官网或新闻页（可空）" value={n.website} onChange={(e) => setN({ ...n, website: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <button className="btn" onClick={add} disabled={!n.name.trim()}>＋ 添加厂商</button>
      </div>
      <div className="suggest-list" style={{ maxHeight: 280 }}>
        {list.map((x, i) => (
          <div key={i} className={`suggest-row ${x.exists ? 'dim' : ''}`}>
            <input type="checkbox" checked={!!x.on && !x.exists} disabled={x.exists} onChange={(e) => upd(i, { on: e.target.checked })} />
            <input className="input sm" style={{ width: 160 }} value={x.name} onChange={(e) => upd(i, { name: e.target.value })} />
            <input className="input sm" style={{ width: 90 }} value={x.category || ''} placeholder="类别" onChange={(e) => upd(i, { category: e.target.value })} />
            <input className="input sm" style={{ width: 170 }} value={x.relation || ''} placeholder="与监测对象的关系" onChange={(e) => upd(i, { relation: e.target.value })} />
            <input className="input sm grow" value={x.website || ''} placeholder="官网 / 新闻页" onChange={(e) => upd(i, { website: e.target.value })} />
            <span className={`tag ${x.origin === 'manual' ? 't3' : ''}`}>{x.exists ? '已添加' : x.origin === 'manual' ? '手工' : 'AI'}</span>
          </div>
        ))}
        {!list.length && <div className="empty small">暂无相关厂商</div>}
      </div>
    </div>
  );
}

/** convert vendor suggestions to term rows (role = vendor) */
export const vendorTerms = (list: VendorSug[]) => list.filter((x) => x.on && !x.exists && x.name.trim()).map((x) => ({ term: x.name.trim(), role: 'vendor', kind: x.category || '厂商', note: x.relation || '', website: x.website || '', origin: x.origin === 'manual' ? 'manual' : 'ai' }));

export function SourceEditor({ list, setList }: { list: SourceSug[]; setList: (l: SourceSug[]) => void }) {
  const [n, setN] = useState({ name: '', url: '', type: 'website' });
  const add = () => {
    let url = n.url.trim(); if (!/^https?:\/\//.test(url)) url = 'https://' + url;
    setList([...list, { ...n, url, name: n.name || url.replace(/^https?:\/\//, '').split('/')[0], origin: 'manual', on: true, keyword_filter: !['official', 'newsroom', 'linkedin', 'facebook', 'x'].includes(n.type), site_map: n.type === 'official' }]); setN({ name: '', url: '', type: n.type });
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
            <label className="check small" title="建立网站结构图：每次检查在结构图上用红色角标标出新增 / 更新 / 移除的页面" style={{ visibility: SITE_MAP_OK(x.type) ? 'visible' : 'hidden' }}><input type="checkbox" checked={!!x.site_map} onChange={(e) => upd(i, { site_map: e.target.checked })} />结构图</label>
            <span className={`tag ${x.origin === 'manual' ? 't3' : x.origin === 'auto' ? 't2' : ''}`}>{x.origin === 'manual' ? '手工' : x.origin === 'auto' ? '自动' : 'AI'}</span>
          </div>
        ))}
        {!list.length && <div className="empty small">暂无来源，可在上方手工添加</div>}
      </div>
    </div>
  );
}
