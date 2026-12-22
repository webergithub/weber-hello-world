export type Topic = {
  id: number; name: string; input: string; description: string; created_at: string; updated_at: string;
  term_count: number; source_count: number; ready_count: number; baseline_count: number; doc_count: number;
  update_count: number; unread_count: number; last_checked: string | null; run_status: string | null;
  workspace: string; languages: string; country: string; site_badge: number;
  ai_relevant_count: number; ai_relevant_unread: number; ai_pending: number;
};
export type Term = { id: number; topic_id: number; term: string; lang: string; kind: string; origin: string; note: string; enabled: number; created_at: string; sort: number; role: 'entity' | 'vendor'; website: string };
export type Source = {
  id: number; topic_id: number; name: string; url: string; type: string; category: string; feed_url: string; origin: string; reason: string;
  enabled: number; keyword_filter: number; max_pages: number | null; max_depth: number | null; status: string; status_note: string;
  watch_urls: { url: string; kind: string }[]; summary: string; baseline_at: string | null; last_checked: string | null; last_error: string;
  created_at: string; page_count: number; doc_count: number; update_count: number;
  site_map: number; site_pages: number; site_last_changes: number | null;
};
export type Item = {
  id: number; source_id: number; topic_id: number; url: string; kind: string; title: string; published_at: string | null; summary: string;
  summary_engine: string; matched_terms: string[]; content_type: string; size: number; file_path: string; screenshot_path: string;
  is_baseline: number; change_type: string; first_seen: string; last_seen: string; read: number; source_name: string; source_category: string; topic_name: string;
  text?: string; diff_excerpt?: string; source_url?: string;
  ai_aviation: string; ai_ict: string; ai_ai: string; ai_relevant: number | null; ai_score: number | null; ai_category: string; ai_reason: string; ai_engine: string; ai_checked_at: string | null;
  folder_ids: number[];
};
export type Folder = { id: number; name: string; icon: string; sort: number; count?: number };
export type Run = {
  id: number; type: 'baseline' | 'check'; trigger: string; topic_id: number | null; source_ids: number[]; status: string;
  progress: { total?: number; done?: number; stage?: string; current?: string; sourceName?: string; sourceId?: number; pages?: number; docs?: number; newItems?: number };
  stats: Record<string, number>; error: string; queued_at: string; started_at: string | null; finished_at: string | null;
  feed?: FeedEvent[];
};
export type FeedEvent = { seq: number; time: string; level: string; message: string; url?: string; source: string; sourceId: number; runId?: number };
export type Notice = { id: number; time: string; category: string; level: string; message: string; target: Target; topic_id: number | null; topic_name: string | null; read: number };
export type Target = { view?: string; topicId?: number; itemId?: number; runId?: number; sourceId?: number };
export type LogEntry = { time: string; level: string; module: string; message: string; topicId?: number; sourceId?: number };
export type Settings = {
  theme: 'light' | 'dark' | 'system';
  lang?: 'zh' | 'en' | 'tr' | 'de' | 'fr' | 'es';
  digest?: { maxItems: number; maxChars: number; onlyRelevant: boolean; auto: boolean };
  panorama?: { auto: boolean };
  welcome: { showOnStart: boolean };
  schedule: { enabled: boolean; time: string; mode: string; lastRunDate: string; newsEveryHours?: number; lastNewsRun?: string };
  crawl: { delayMs: number; maxPages: number; maxDepth: number; maxDocs: number; maxDocMB: number; timeoutSec: number; respectRobots: boolean; screenshots: boolean; notifyPageChange: boolean; changeMinLines: number; userAgent: string };
  shortcuts?: Record<string, string>;
};
export type AppState = { logFile?: { file: string; fallbackFrom: string | null }; settingsFile?: { file: string; fallbackFrom: string | null }; settingsMigratedFrom?: string | null; settingsStatus?: any; version: string; settings: Settings; ai: { ready: boolean; reason?: string; engine?: string }; screenshot: { ok: boolean; reason?: string }; schedule: { next: string | null; sources: number; nextNews?: string | null; newsSources?: number }; unread: number; dataDir: string };

export class ApiError extends Error { code?: string; status: number; constructor(m: string, status: number, code?: string) { super(m); this.status = status; this.code = code; } }

let slowHandler: ((on: boolean) => void) | null = null;
export const onSlowRequest = (f: (on: boolean) => void) => { slowHandler = f; };
let pending = 0;

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  pending++;
  const t = setTimeout(() => slowHandler?.(true), 300);
  try {
    const r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    const j = r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text();
    if (!r.ok) throw new ApiError((j as any)?.error || String(j) || `HTTP ${r.status}`, r.status, (j as any)?.code);
    return j as T;
  } finally { clearTimeout(t); if (--pending === 0) slowHandler?.(false); }
}
export const GET = <T = any>(p: string) => api<T>('GET', p);
export const POST = <T = any>(p: string, b?: unknown) => api<T>('POST', p, b ?? {});

type Ev = { seq: number; type: string; data: any };
export function subscribe(onEvents: (evs: Ev[]) => void) {
  let es: EventSource | null = null; let closed = false;
  const open = () => {
    es = new EventSource('/api/events');
    es.onmessage = (m) => { try { onEvents(JSON.parse(m.data)); } catch { /* ignore */ } };
    es.onerror = () => { es?.close(); if (!closed) setTimeout(open, 3000); };
  };
  open();
  return () => { closed = true; es?.close(); };
}

/** file references: "ws:<topicId>/<path>" (task workspace) or a path inside the data folder */
export const fileUrl = (p: string) => (p.startsWith('ws:') ? `/ws/${p.slice(3).split('/').map(encodeURIComponent).join('/')}` : `/data/${p}`);
