import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '../store';
import { SOURCE_STATUS, RUN_STATUS } from '../lib/format';

/** Viewport-positioned popover: never clipped by drawers / overflow containers. */
export function Popover({ anchor, onClose, children, width, className = '' }: { anchor: HTMLElement | null; onClose: () => void; children: React.ReactNode; width?: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxH: number } | null>(null);
  useLayoutEffect(() => {
    if (!anchor || !ref.current) return;
    const a = anchor.getBoundingClientRect(); const el = ref.current; const w = el.offsetWidth; const h = el.offsetHeight;
    const vw = window.innerWidth; const vh = window.innerHeight;
    const left = Math.max(8, Math.min(a.left, vw - w - 8));
    const below = vh - a.bottom - 8; const above = a.top - 8;
    const openUp = h > below && above > below;
    const maxH = Math.max(160, openUp ? above : below);
    setPos({ left, top: openUp ? Math.max(8, a.top - Math.min(h, maxH) - 4) : a.bottom + 4, maxH });
  }, [anchor]);
  useEffect(() => {
    if (!anchor) return; // closed popovers must not listen (they used to swallow Esc for the whole page)
    const down = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node) && !anchor?.contains(e.target as Node)) onClose(); };
    const scroll = (e: Event) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    document.addEventListener('mousedown', down); window.addEventListener('scroll', scroll, true); window.addEventListener('resize', onClose); document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', down); window.removeEventListener('scroll', scroll, true); window.removeEventListener('resize', onClose); document.removeEventListener('keydown', key, true); };
  }, [anchor, onClose]);
  if (!anchor) return null;
  return createPortal(
    <div ref={ref} className={`pop ${className}`} style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, maxHeight: pos?.maxH, width }}>{children}</div>,
    document.body,
  );
}

export function usePopover() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return { anchor, open: (e: React.MouseEvent) => setAnchor(anchor ? null : (e.currentTarget as HTMLElement)), close: () => setAnchor(null) };
}

export function Modal({ title, onClose, children, foot, size = '' }: { title: React.ReactNode; onClose: () => void; children: React.ReactNode; foot?: React.ReactNode; size?: '' | 'small' | 'wide' }) {
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k); }, [onClose]);
  return createPortal(
    <div className="modal-back" onMouseDown={onClose}>
      <div className={`modal ${size}`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head"><h2>{title}</h2><button className="icon-btn" onClick={onClose} title="关闭">✕</button></div>
        <div className="modal-body">{children}</div>
        {foot && <div className="modal-foot">{foot}</div>}
      </div>
    </div>,
    document.body,
  );
}

export const Switch = ({ on, onChange, title, disabled }: { on: boolean; onChange: (v: boolean) => void; title?: string; disabled?: boolean }) => (
  <button type="button" className={`switch ${on ? 'on' : ''}`} title={title} disabled={disabled} onClick={(e) => { e.stopPropagation(); if (!disabled) onChange(!on); }} />
);

export function Stat({ k, v, unit, onClick, mc, active }: { k: string; v: React.ReactNode; unit?: string; onClick?: () => void; mc?: string; active?: boolean }) {
  return (
    <div className={`stat ${active ? 'active' : ''}`} onClick={onClick} style={mc ? ({ '--mc': mc } as any) : undefined} role="button">
      <div className="k">{k}</div><div className="v">{v}{unit && <small>{unit}</small>}</div>
    </div>
  );
}

export const SourceStatus = ({ s, note }: { s: string; note?: string }) => { const x = SOURCE_STATUS[s] || { label: s, cls: 'st-muted' }; return <span className={`st ${x.cls}`} title={note}>{x.label}</span>; };
export const RunStatus = ({ s }: { s: string }) => { const x = RUN_STATUS[s] || { label: s, cls: 'st-muted' }; return <span className={`st ${x.cls}`}>{x.label}</span>; };
export const Tags = ({ list, max = 4, cls = '' }: { list: string[]; max?: number; cls?: string }) => (
  <>{list.slice(0, max).map((t) => <span key={t} className={`tag ${cls}`}>{t}</span>)}{list.length > max && <span className="tag t4" title={list.slice(max).join('、')}>+{list.length - max}</span>}</>
);

export function Empty({ icon = '🗂', title, children }: { icon?: string; title: string; children?: React.ReactNode }) {
  return <div className="empty"><div className="big">{icon}</div><div style={{ fontSize: 14, color: 'var(--text-2)' }}>{title}</div><div style={{ marginTop: 10 }}>{children}</div></div>;
}

export function BackButton() {
  const { canGoBack, back } = useApp();
  if (!canGoBack) return null;
  return <button className="btn sm back-btn" onClick={back}>← 返回</button>;
}

/** Shown wherever an AI feature is used without a configured model. */
export function AiMissing({ reason, compact }: { reason?: string; compact?: boolean }) {
  const { go } = useApp();
  return (
    <div className="callout warn">
      <span>🤖 {reason || '大模型未配置'}，无法自动解析。{!compact && '可先手工添加，或配置模型连接后重试。'}</span>
      <button className="btn sm primary" onClick={() => go({ name: 'model' }, { remember: true })}>去设置</button>
    </div>
  );
}

export function Toasts() {
  const { toasts, dismissToast, openTarget } = useApp();
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.level}`}>
          <div className={`msg ${t.target?.view ? 'link' : ''}`} onClick={() => { if (t.target?.view) { openTarget(t.target); dismissToast(t.id); } }}>{t.message}</div>
          <button className="icon-btn" style={{ width: 22, height: 22 }} onClick={() => dismissToast(t.id)}>✕</button>
        </div>
      ))}
    </div>
  );
}

/** Floating "?" in the bottom-left of each page with that page's guide. */
export function PageHelp({ title, children, guideAnchor }: { title: string; children: React.ReactNode; guideAnchor?: string }) {
  const p = usePopover(); const { toggle } = useApp();
  return (
    <>
      <button className="page-help" title="本页操作说明" onClick={p.open} data-tour="page-help">?</button>
      <Popover anchor={p.anchor} onClose={p.close} className="help-pop">
        <h3>{title}</h3>
        <div>{children}</div>
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn xs" onClick={() => { p.close(); toggle('help', { tab: 'guide', anchor: guideAnchor }); }}>查看帮助指南</button>
          <button className="btn xs ghost" onClick={() => { p.close(); toggle('settings', { section: 'shortcuts' }); }}>快捷键设置</button>
        </div>
      </Popover>
    </>
  );
}

export function useDragWidth(key: string, initial: number, min = 180, max = 700) {
  const [w, setW] = useState<number>(() => { try { return Number(localStorage.getItem('nm.w.' + key)) || initial; } catch { return initial; } });
  const start = (e: React.MouseEvent) => {
    e.preventDefault(); const x0 = e.clientX; const w0 = w;
    const move = (ev: MouseEvent) => setW(Math.max(min, Math.min(max, w0 + ev.clientX - x0)));
    const up = (ev: MouseEvent) => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); const nw = Math.max(min, Math.min(max, w0 + ev.clientX - x0)); try { localStorage.setItem('nm.w.' + key, String(nw)); } catch { /* */ } };
    document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
  };
  const reset = () => { setW(initial); try { localStorage.removeItem('nm.w.' + key); } catch { /* */ } };
  return { w, start, reset };
}
