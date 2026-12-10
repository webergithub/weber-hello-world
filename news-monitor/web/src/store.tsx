import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Folder, GET, Notice, POST, Run, Target, Topic, onSlowRequest, subscribe } from './api';
import { applyLang, Lang } from './i18n';

export type View = { name: string; topicId?: number; params?: Record<string, any> };
export type Toast = { id: number; level: string; message: string; target?: Target };

type Ctx = {
  state: AppState | null; topics: Topic[]; folders: Folder[]; refreshFolders: () => Promise<void>; view: View; canGoBack: boolean; slow: boolean; toasts: Toast[]; runs: Map<number, Run>;
  refresh: () => Promise<void>; refreshTopics: () => Promise<void>;
  go: (v: View, opts?: { remember?: boolean }) => void; back: () => void; toggle: (name: string, params?: Record<string, any>) => void;
  toast: (level: string, message: string, opts?: { target?: Target; category?: string; topicId?: number }) => void;
  openTarget: (t: Target) => void; dismissToast: (id: number) => void;
  on: (type: string, fn: (data: any) => void) => () => void;
  confirm: (message: string, opts?: { ok?: string; danger?: boolean }) => Promise<boolean>;
  prompt: (message: string, initial?: string) => Promise<string | null>;
  dialog: React.ReactNode;
};
const C = createContext<Ctx>(null as any);
export const useApp = () => useContext(C);

const sameView = (a: View, b: View) => a.name === b.name && a.topicId === b.topicId && JSON.stringify(a.params || {}) === JSON.stringify(b.params || {});

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AppState | null>(null);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [view, setView] = useState<View>({ name: 'dashboard' });
  const [stack, setStack] = useState<View[]>([]);
  const [togglePrev, setTogglePrev] = useState<View | null>(null);
  const [slow, setSlow] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [runs, setRuns] = useState<Map<number, Run>>(new Map());
  const [dialog, setDialog] = useState<React.ReactNode>(null);
  const listeners = useRef(new Map<string, Set<(d: any) => void>>());
  const viewRef = useRef(view); viewRef.current = view;

  const refresh = useCallback(async () => { setState(await GET<AppState>('/api/state')); }, []);
  const refreshTopics = useCallback(async () => { setTopics(await GET<Topic[]>('/api/topics')); }, []);
  const refreshFolders = useCallback(async () => { const f = await GET<Folder[]>('/api/folders'); setFolders([...f]); }, []);

  const dismissToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const showToast = useCallback((level: string, message: string, target?: Target) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-4), { id, level, message, target }]);
    setTimeout(() => dismissToast(id), level === 'error' ? 9000 : 5000);
  }, [dismissToast]);
  const toast: Ctx['toast'] = useCallback((level, message, opts = {}) => {
    showToast(level, message, opts.target);
    POST('/api/notifications', { level, message, target: opts.target, category: opts.category || '操作', topicId: opts.topicId }).catch(() => {});
  }, [showToast]);

  const go: Ctx['go'] = useCallback((v, opts = {}) => {
    if (sameView(v, viewRef.current)) return;
    if (opts.remember) setStack((s) => [...s.slice(-20), viewRef.current]); else setStack([]);
    setTogglePrev(null);
    setView(v);
  }, []);
  const back = useCallback(() => {
    setStack((s) => { if (!s.length) return s; const prev = s[s.length - 1]; setView(prev); return s.slice(0, -1); });
  }, []);
  const toggle = useCallback((name: string, params?: Record<string, any>) => {
    if (viewRef.current.name === name) { setView(togglePrev || { name: 'dashboard' }); setTogglePrev(null); return; }
    if (!togglePrev) setTogglePrev(viewRef.current);
    setView({ name, params });
  }, [togglePrev]);

  const openTarget = useCallback((t: Target) => {
    if (!t?.view) return;
    if (t.view === 'item') go({ name: 'item', topicId: t.topicId, params: { id: t.itemId } }, { remember: true });
    else if (t.view === 'run') go({ name: 'run', topicId: t.topicId ?? undefined, params: { id: t.runId } }, { remember: true });
    else go({ name: t.view, topicId: t.topicId, params: t.sourceId ? { sourceId: t.sourceId } : undefined }, { remember: true });
  }, [go]);

  const on = useCallback((type: string, fn: (d: any) => void) => {
    const m = listeners.current; if (!m.has(type)) m.set(type, new Set()); m.get(type)!.add(fn);
    return () => { m.get(type)!.delete(fn); };
  }, []);

  const confirm: Ctx['confirm'] = useCallback((message, opts = {}) => new Promise<boolean>((resolve) => {
    const done = (v: boolean) => { setDialog(null); resolve(v); };
    setDialog(
      <div className="modal-back" onMouseDown={() => done(false)}>
        <div className="modal small" onMouseDown={(e) => e.stopPropagation()}>
          <div className="modal-body" style={{ whiteSpace: 'pre-wrap' }}>{message}</div>
          <div className="modal-foot">
            <button className="btn" onClick={() => done(false)}>取消</button>
            <button className={`btn ${opts.danger ? 'danger' : 'primary'}`} autoFocus onClick={() => done(true)}>{opts.ok || '确定'}</button>
          </div>
        </div>
      </div>,
    );
  }), []);

  const prompt: Ctx['prompt'] = useCallback((message, initial = '') => new Promise<string | null>((resolve) => {
    let value = initial;
    const done = (v: string | null) => { setDialog(null); resolve(v); };
    setDialog(
      <div className="modal-back" onMouseDown={() => done(null)}>
        <div className="modal small" onMouseDown={(e) => e.stopPropagation()}>
          <div className="modal-body"><div style={{ marginBottom: 8 }}>{message}</div>
            <input className="input" style={{ width: '100%' }} autoFocus defaultValue={initial} onChange={(e) => { value = e.target.value; }} onKeyDown={(e) => { if (e.key === 'Enter') done(value.trim() || null); if (e.key === 'Escape') done(null); }} /></div>
          <div className="modal-foot"><button className="btn" onClick={() => done(null)}>取消</button><button className="btn primary" onClick={() => done(value.trim() || null)}>确定</button></div>
        </div>
      </div>,
    );
  }), []);

  useEffect(() => { onSlowRequest(setSlow); refresh(); refreshTopics(); refreshFolders(); }, [refresh, refreshTopics, refreshFolders]);

  useEffect(() => {
    let topicTimer: any = null;
    const topicsSoon = () => { clearTimeout(topicTimer); topicTimer = setTimeout(() => { refreshTopics(); refresh(); }, 600); };
    return subscribe((evs) => {
      const runUpdates: Run[] = [];
      for (const e of evs) {
        if (e.type === 'run.progress') { runUpdates.push(e.data); topicsSoon(); }
        if (e.type === 'notification') { const n = e.data as Notice; showToast(n.level, n.message, n.target); topicsSoon(); }
        if (e.type === 'notifications.changed' || e.type === 'settings' || e.type === 'items.changed') topicsSoon();
        if (e.type === 'folders.changed') { refreshFolders(); topicsSoon(); }
        listeners.current.get(e.type)?.forEach((f) => f(e.data));
      }
      if (runUpdates.length) setRuns((m) => { const n = new Map(m); for (const r of runUpdates) n.set(r.id, r); return n; });
    });
  }, [refresh, refreshTopics, refreshFolders, showToast]);

  useEffect(() => {
    const th = state?.settings.theme;
    if (!th || th === 'system') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', th);
  }, [state?.settings.theme]);
  useEffect(() => { if (state) applyLang((state.settings.lang || 'zh') as Lang); }, [state?.settings.lang, !!state]); // eslint-disable-line

  const value = useMemo<Ctx>(() => ({ state, topics, folders, refreshFolders, view, canGoBack: stack.length > 0, slow, toasts, runs, refresh, refreshTopics, go, back, toggle, toast, openTarget, dismissToast, on, confirm, prompt, dialog }),
    [state, topics, folders, refreshFolders, view, stack.length, slow, toasts, runs, refresh, refreshTopics, go, back, toggle, toast, openTarget, dismissToast, on, confirm, prompt, dialog]);
  return <C.Provider value={value}>{children}</C.Provider>;
}

export function useEvent(type: string, fn: (d: any) => void) {
  const { on } = useApp(); const ref = useRef(fn); ref.current = fn;
  useEffect(() => on(type, (d) => ref.current(d)), [on, type]);
}
