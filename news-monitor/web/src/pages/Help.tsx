import React, { useEffect, useMemo, useRef, useState } from 'react';
import { marked } from 'marked';
import { useApp } from '../store';

type Head = { level: number; text: string; id: string };
function render(md: string) {
  const heads: Head[] = []; let n = 0;
  const renderer = new marked.Renderer();
  renderer.heading = ({ tokens, depth }: any) => {
    const text = tokens.map((t: any) => t.raw).join(''); const id = `h-${n++}`;
    if (depth <= 3) heads.push({ level: depth, text, id });
    return `<h${depth} id="${id}" data-text="${text.replace(/"/g, '')}">${marked.parseInline(text)}</h${depth}>`;
  };
  return { html: marked.parse(md, { renderer, async: false }) as string, heads };
}

function Doc({ md, anchor, search }: { md: string; anchor?: string; search?: string }) {
  const { html, heads } = useMemo(() => render(md), [md]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!anchor || !box.current) return;
    const el = [...box.current.querySelectorAll('h1,h2,h3')].find((h) => (h as HTMLElement).dataset.text?.includes(anchor));
    el?.scrollIntoView({ block: 'start' });
  }, [anchor, html]);
  const visibleHeads = search ? heads.filter((h) => h.text.toLowerCase().includes(search.toLowerCase())) : heads;
  return (
    <div style={{ display: 'flex', gap: 16, minHeight: 0, flex: 1 }}>
      <div className="toc card" style={{ width: 230, flexShrink: 0, overflow: 'auto', padding: 8 }}>
        {visibleHeads.map((h) => <a key={h.id} className={h.level === 3 ? 'l3' : ''} onClick={() => box.current?.querySelector('#' + h.id)?.scrollIntoView({ behavior: 'smooth' })}>{h.text}</a>)}
      </div>
      <div ref={box} className="card md" style={{ flex: 1, overflow: 'auto', maxWidth: 'none' }} dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}

export function HelpPage({ params = {} }: { params?: Record<string, any> }) {
  const { toggle } = useApp();
  const [tab, setTab] = useState<'guide' | 'versions' | 'req'>(params.tab || 'guide');
  const [guide, setGuide] = useState(''); const [req, setReq] = useState(''); const [q, setQ] = useState('');
  useEffect(() => { fetch('/api/docs/guide').then((r) => r.text()).then(setGuide); fetch('/api/docs/requirements').then((r) => r.text()).then(setReq); }, []);
  const versions = useMemo(() => {
    const m = req.match(/## 版本记录([\s\S]*?)(\n## |$)/); const body = m ? m[1] : '';
    const parts = body.split(/\n(?=### )/).filter((x) => x.trim().startsWith('###'));
    return parts.filter((p) => !q || p.toLowerCase().includes(q.toLowerCase())).join('\n\n');
  }, [req, q]);
  const save = (name: string, text: string) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown' })); a.download = name; a.click(); };
  return (
    <div className="page fill">
      <div className="page-head"><h1>帮助</h1><span className="spacer" />
        <button className="btn sm" onClick={() => window.dispatchEvent(new Event('nm-tour'))}>▶ 播放操作引导</button>
        <button className="btn sm" onClick={() => window.dispatchEvent(new Event('nm-welcome'))}>欢迎页</button>
        <button className="btn sm ghost" onClick={() => toggle('help')}>收起</button>
      </div>
      <div className="tabs">
        {([['guide', '使用说明'], ['versions', '版本记录'], ['req', '需求文档']] as const).map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      <div className="tab-body" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {tab === 'guide' && <Doc md={guide} anchor={params.anchor} />}
        {tab === 'versions' && <>
          <div className="row" style={{ marginBottom: 10 }}><input className="input sm" placeholder="搜索版本记录…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 260 }} /></div>
          <div className="card md" style={{ flex: 1, overflow: 'auto', maxWidth: 'none' }} dangerouslySetInnerHTML={{ __html: marked.parse(versions || '（无匹配记录）', { async: false }) as string }} />
        </>}
        {tab === 'req' && <>
          <div className="row" style={{ marginBottom: 10 }}>
            <button className="btn sm" onClick={() => save('业界动态监测-需求文档.md', req)}>保存为 Markdown</button>
            <a className="btn sm" href="/api/docs/requirements.docx">保存为 Word</a>
          </div>
          <Doc md={req} />
        </>}
      </div>
    </div>
  );
}
