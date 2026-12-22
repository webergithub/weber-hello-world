// 📰 媒体覆盖：任务是否覆盖了所属国家的主流媒体、航空 / 机场与 ICT 行业媒体、国际通讯社。
// 每个分组用“限定站点”的新闻检索跟踪（检索词随跟踪词自动更新，读近 7 天），一键补充并建立基线。
import React, { useEffect, useState } from 'react';
import { GET, POST } from '../api';
import { useApp } from '../store';
import { Modal } from './ui';
import { LANG_NAME } from './Suggest';

export type MediaGroup = { key: string; label: string; category: string; lang: string; sites: { name: string; domain: string }[]; queries: number; terms: string | null; covered: number; sourceIds: number[] };
export type MediaInfo = { country: string; code: string; catalogHasCountry: boolean; groups: MediaGroup[]; general: number };

export function useMediaCoverage(topicId: number) {
  const [m, setM] = useState<MediaInfo | null>(null);
  const load = () => GET<MediaInfo>(`/api/topics/${topicId}/media`).then(setM).catch(() => setM(null));
  useEffect(() => { load(); }, [topicId]); // eslint-disable-line
  return { media: m, reload: load, covered: m ? m.groups.filter((g) => g.covered).length : 0, total: m ? m.groups.length : 0 };
}

export function MediaCoverageDialog({ topicId, media, onClose, onDone }: { topicId: number; media: MediaInfo; onClose: () => void; onDone: () => void }) {
  const { toast, go } = useApp();
  const open = media.groups.filter((g) => !g.covered && g.queries > 0);
  const [pick, setPick] = useState<Set<string>>(() => new Set(open.map((g) => g.key)));
  const [busy, setBusy] = useState(false);
  const toggle = (k: string) => setPick((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });
  const add = async () => {
    setBusy(true);
    try {
      const r = await POST<{ added: number; runId: number | null }>(`/api/topics/${topicId}/media`, { keys: [...pick] });
      toast('success', `已补充 ${r.added} 个重点媒体检索${r.runId ? '，正在建立基线' : ''}`, { topicId });
      onDone();
      if (r.runId) go({ name: 'run', topicId, params: { id: r.runId } }, { remember: true }); else onClose();
    } catch (e: any) { toast('warn', e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title="📰 媒体覆盖" size="wide" onClose={onClose} foot={<>
      <span className="muted small" style={{ marginRight: 'auto' }}>已覆盖 {media.groups.filter((g) => g.covered).length} / {media.groups.length} 组 · 通用新闻检索 {media.general} 个</span>
      <button className="btn" onClick={onClose}>关闭</button>
      <button className="btn primary" disabled={busy || !pick.size} onClick={add}>补充所选并建立基线（{pick.size}）</button>
    </>}>
      <div className="callout" style={{ marginBottom: 10 }}>
        <span>按“限定站点”的新闻检索跟踪重点媒体：报道出现在这些网站的任何页面都能被发现，不只是首页；检索词随跟踪词自动更新，每次读取近 7 天。</span>
      </div>
      {!media.catalogHasCountry && <div className="callout warn" style={{ marginBottom: 10 }}>
        <span>{media.country ? `媒体目录中暂无“${media.country}”的全国性主流媒体` : '任务还没有设置所属国家'}——可在“跟踪词”页设置所属国家，或用“🤖 AI 生成/补充”补充当地媒体。</span>
      </div>}
      <div className="media-groups">
        {media.groups.map((g) => (
          <label key={g.key} className={`media-group ${g.covered ? 'done' : ''}`}>
            <input type="checkbox" disabled={!!g.covered || !g.queries} checked={!!g.covered || pick.has(g.key)} onChange={() => toggle(g.key)} />
            <div className="mg-body">
              <div className="mg-head"><b>{g.label}</b><span className="tag">{g.category}</span><span className="tag t2">{LANG_NAME[g.lang] || g.lang}</span>
                <span className="spacer" />{g.covered ? <span className="st st-ok">✓ 已覆盖</span> : g.queries ? <span className="st st-wait">未覆盖</span> : <span className="muted small">{g.terms}</span>}</div>
              <div className="mg-sites">{g.sites.map((s) => <span key={s.domain} title={s.domain}>{s.name}</span>)}</div>
            </div>
          </label>
        ))}
      </div>
    </Modal>
  );
}
