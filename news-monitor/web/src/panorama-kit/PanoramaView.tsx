// PanoramaView —— 可复用的“业务与技术全景图”查看器（desktop-app-ui-conventions 技能 reference/panorama；复制到项目中原样使用）。
// 像幻灯片一样的四个面板：左上 架构图（业务模块在上，ICT 模块按技术层在下）、左下 分层分级评论、右上 选中模块的详细信息、
// 右下 数据源。点模块联动详情与数据源；未知模块虚线留白。只依赖 React 与 PanelGrid；样式见 panorama.css。
// 页面外壳（标题、↻ 更新 / 重建、导出、空状态、AI 进度）由项目自己做，见 README。
import React, { useMemo, useState } from 'react';
import { PanelGrid, PANEL_GRID_LABELS, PanelGridLabels } from './PanelGrid';
export { panelGridLabels } from './PanelGrid';

export type PanoramaRef = number | string;
export type PanoramaFact = { text: string; refs: PanoramaRef[] };
export type PanoramaModule = { id: string; name: string; parent: string | null; layer?: string; desc: string; status: 'known' | 'partial' | 'unknown'; facts: PanoramaFact[]; vendors: string[] };
export type PanoramaComment = { level: number; scope: string; text: string; refs: PanoramaRef[] };
export type PanoramaData = { overview: string; business: PanoramaModule[]; ict: PanoramaModule[]; comments: PanoramaComment[]; gaps: string[] };
export type PanoramaSource = { id: PanoramaRef; title: string; url?: string; kind?: string; date?: string; source?: string };
export type PanoramaMeta = { itemCount?: number; pending?: number; updatedAt?: string; engine?: string };

export const PANORAMA_LABELS = {
  zh: {
    arch: '架构图（业务模块 / 技术支撑）', comments: '评论（分层分级）', detail: '详细信息', sources: '数据源',
    business: '业务领域', support: '▲ 技术支撑', other: '其他', status: { known: '已确认', partial: '部分确认', unknown: '待补充' }, legendUnknown: '待补充（留白）',
    level: ['', '整体', '领域', '模块'], gaps: '待确认：', back: '返回概述', overview: '概述', none: '暂无',
    blank: '暂无已确认的信息（留白）。新资料出现后点“↻ 更新”补充。', vendors: '相关厂商：', facts: '条事实',
    bizCount: '业务模块', ictCount: '技术模块', confirmed: '已确认', basedOn: '依据资料', items: '条', pendingNote: (n: number) => `（另有 ${n} 条新资料未纳入）`, updated: '更新时间',
    clickHint: '点左侧架构图中的模块查看详情；虚线框为暂无确认信息的模块（留白）。', noSources: '这个模块还没有数据源。', commentSources: '评论引用的数据源会列在这里。',
    openDetail: '查看详细描述', original: '原文',
  },
  en: {
    arch: 'Architecture (business / ICT)', comments: 'Comments (by level)', detail: 'Details', sources: 'Data sources',
    business: 'Business domains', support: '▲ ICT support', other: 'Other', status: { known: 'Confirmed', partial: 'Partly confirmed', unknown: 'Unknown' }, legendUnknown: 'Unknown (left blank)',
    level: ['', 'Overall', 'Domain', 'Module'], gaps: 'To confirm: ', back: 'Back to overview', overview: 'Overview', none: 'None yet',
    blank: 'No confirmed information yet (left blank). Click “↻ Update” when new material arrives.', vendors: 'Vendors: ', facts: 'facts',
    bizCount: 'Business modules', ictCount: 'ICT modules', confirmed: 'confirmed', basedOn: 'Based on', items: 'items', pendingNote: (n: number) => ` (${n} new items not yet included)`, updated: 'Updated',
    clickHint: 'Click a module in the architecture to see details; dashed boxes have no confirmed information yet.', noSources: 'This module has no sources yet.', commentSources: 'Sources cited by comments are listed here.',
    openDetail: 'Open details', original: 'Original',
  },
  tr: {
    arch: 'Mimari (iş / BİT)', comments: 'Yorumlar (seviyeye göre)', detail: 'Ayrıntılar', sources: 'Veri kaynakları',
    business: 'İş alanları', support: '▲ BİT desteği', other: 'Diğer', status: { known: 'Doğrulandı', partial: 'Kısmen doğrulandı', unknown: 'Bilinmiyor' }, legendUnknown: 'Bilinmiyor (boş)',
    level: ['', 'Genel', 'Alan', 'Modül'], gaps: 'Doğrulanacak: ', back: 'Genel bakışa dön', overview: 'Genel bakış', none: 'Henüz yok',
    blank: 'Henüz doğrulanmış bilgi yok (boş). Yeni malzeme gelince “↻ Güncelle”ye tıklayın.', vendors: 'Tedarikçiler: ', facts: 'olgu',
    bizCount: 'İş modülleri', ictCount: 'BİT modülleri', confirmed: 'doğrulanan', basedOn: 'Dayanak', items: 'öğe', pendingNote: (n: number) => ` (${n} yeni öğe henüz eklenmedi)`, updated: 'Güncellendi',
    clickHint: 'Ayrıntılar için mimarideki bir modüle tıklayın; kesikli kutularda henüz doğrulanmış bilgi yok.', noSources: 'Bu modülün henüz kaynağı yok.', commentSources: 'Yorumlarda atıf yapılan kaynaklar burada listelenir.',
    openDetail: 'Ayrıntıları aç', original: 'Orijinal',
  },
  de: {
    arch: 'Architektur (Geschäft / IKT)', comments: 'Kommentare (nach Ebene)', detail: 'Details', sources: 'Datenquellen',
    business: 'Geschäftsbereiche', support: '▲ IKT-Unterstützung', other: 'Sonstige', status: { known: 'Bestätigt', partial: 'Teilweise bestätigt', unknown: 'Unbekannt' }, legendUnknown: 'Unbekannt (leer)',
    level: ['', 'Gesamt', 'Bereich', 'Modul'], gaps: 'Zu bestätigen: ', back: 'Zurück zum Überblick', overview: 'Überblick', none: 'Noch keine',
    blank: 'Noch keine bestätigten Informationen (leer). Bei neuem Material „↻ Aktualisieren“.', vendors: 'Anbieter: ', facts: 'Fakten',
    bizCount: 'Geschäftsmodule', ictCount: 'IKT-Module', confirmed: 'bestätigt', basedOn: 'Grundlage', items: 'Einträge', pendingNote: (n: number) => ` (${n} neue Einträge noch nicht berücksichtigt)`, updated: 'Aktualisiert',
    clickHint: 'Modul in der Architektur anklicken; gestrichelte Kästen haben noch keine bestätigten Informationen.', noSources: 'Für dieses Modul gibt es noch keine Quellen.', commentSources: 'Von Kommentaren zitierte Quellen erscheinen hier.',
    openDetail: 'Details öffnen', original: 'Original',
  },
  fr: {
    arch: 'Architecture (métier / TIC)', comments: 'Commentaires (par niveau)', detail: 'Détails', sources: 'Sources de données',
    business: 'Domaines métier', support: '▲ Support TIC', other: 'Autres', status: { known: 'Confirmé', partial: 'Partiellement confirmé', unknown: 'Inconnu' }, legendUnknown: 'Inconnu (laissé vide)',
    level: ['', 'Global', 'Domaine', 'Module'], gaps: 'À confirmer : ', back: 'Retour à l’aperçu', overview: 'Aperçu', none: 'Aucun pour l’instant',
    blank: 'Pas encore d’information confirmée (vide). Cliquez sur « ↻ Mettre à jour » quand de nouvelles sources arrivent.', vendors: 'Fournisseurs : ', facts: 'faits',
    bizCount: 'Modules métier', ictCount: 'Modules TIC', confirmed: 'confirmés', basedOn: 'Basé sur', items: 'éléments', pendingNote: (n: number) => ` (${n} nouveaux éléments non intégrés)`, updated: 'Mis à jour',
    clickHint: 'Cliquez sur un module pour le détail ; les cadres pointillés n’ont pas encore d’information confirmée.', noSources: 'Ce module n’a pas encore de source.', commentSources: 'Les sources citées par les commentaires apparaissent ici.',
    openDetail: 'Ouvrir le détail', original: 'Original',
  },
  es: {
    arch: 'Arquitectura (negocio / TIC)', comments: 'Comentarios (por nivel)', detail: 'Detalles', sources: 'Fuentes de datos',
    business: 'Áreas de negocio', support: '▲ Soporte TIC', other: 'Otros', status: { known: 'Confirmado', partial: 'Parcialmente confirmado', unknown: 'Desconocido' }, legendUnknown: 'Desconocido (en blanco)',
    level: ['', 'General', 'Área', 'Módulo'], gaps: 'Por confirmar: ', back: 'Volver al resumen', overview: 'Resumen', none: 'Aún no hay',
    blank: 'Aún sin información confirmada (en blanco). Pulsa «↻ Actualizar» cuando haya material nuevo.', vendors: 'Proveedores: ', facts: 'hechos',
    bizCount: 'Módulos de negocio', ictCount: 'Módulos TIC', confirmed: 'confirmados', basedOn: 'Basado en', items: 'elementos', pendingNote: (n: number) => ` (${n} elementos nuevos sin incluir)`, updated: 'Actualizado',
    clickHint: 'Pulsa un módulo para ver detalles; los cuadros discontinuos aún no tienen información confirmada.', noSources: 'Este módulo aún no tiene fuentes.', commentSources: 'Aquí aparecen las fuentes citadas en los comentarios.',
    openDetail: 'Abrir detalle', original: 'Original',
  },

};
export type PanoramaLabels = typeof PANORAMA_LABELS.zh;
export const panoramaLabels = (lang?: string): PanoramaLabels => (PANORAMA_LABELS as Record<string, PanoramaLabels>)[lang || 'zh'] || PANORAMA_LABELS.en;

/** 内容语言：中文 / English / 小语种。名称用本语言书写。 */
export const PANORAMA_LANGS = [{ id: 'zh', label: '中文' }, { id: 'en', label: 'English' }, { id: 'tr', label: 'Türkçe' }, { id: 'de', label: 'Deutsch' }, { id: 'fr', label: 'Français' }, { id: 'es', label: 'Español' }];

/**
 * 内容语言切换：value 为当前显示的语言，source 为原始生成语言，available 为已缓存的译本；选择未缓存的语言由 onChange 发起翻译。
 * 选项后缀：● 原文，✓ 已有译本，… 需要翻译。
 */
export function PanoramaLangSwitch({ value, source, available = [], onChange, busy, title = '🌐', hint }: { value: string; source?: string; available?: string[]; onChange: (lang: string) => void; busy?: boolean; title?: string; hint?: string }) {
  return (
    <label className="pano-lang" title={hint}>
      <span>{title}</span>
      <select value={value} disabled={busy} onChange={(e) => onChange(e.target.value)}>
        {PANORAMA_LANGS.map((l) => <option key={l.id} value={l.id}>{l.label}{l.id === source ? ' ●' : available.includes(l.id) ? ' ✓' : ' …'}</option>)}
      </select>
    </label>
  );
}

export type PanoramaViewProps = {
  data: PanoramaData;
  sources: Record<string, PanoramaSource>;     // 引用到的资料（键为 ref）
  meta?: PanoramaMeta;
  id?: string;                                  // 面板布局的记忆键
  labels?: PanoramaLabels; gridLabels?: PanelGridLabels;
  kindLabel?: (kind: string) => string;         // 资料类型的显示名
  formatDate?: (s?: string) => string;
  onOpenSource?: (ref: PanoramaRef, list: PanoramaRef[]) => void;   // 进入资料详情（不传则直接打开 url）
};

const defDate = (s?: string) => (s ? String(s).slice(0, 16).replace('T', ' ') : '');

export function PanoramaView({ data: d, sources, meta = {}, id = 'panorama', labels = PANORAMA_LABELS.zh, gridLabels = PANEL_GRID_LABELS.zh, kindLabel = (k) => k, formatDate = defDate, onOpenSource }: PanoramaViewProps) {
  const L = labels;
  const [sel, setSel] = useState<string | null>(null);
  const [hl, setHl] = useState<PanoramaRef | null>(null);
  const all = useMemo(() => [...d.business, ...d.ict], [d]);
  const mod = all.find((m) => m.id === sel) || null;
  const refs = useMemo(() => {
    const ids = mod ? mod.facts.flatMap((f) => f.refs) : d.comments.flatMap((c) => c.refs);
    return [...new Set(ids)].map((x) => sources[String(x)]).filter(Boolean);
  }, [d, sources, mod]);
  const open = (ref: PanoramaRef, list: PanoramaRef[]) => { if (onOpenSource) onOpenSource(ref, list); else { const u = sources[String(ref)]?.url; if (u) window.open(u, '_blank', 'noreferrer'); } };
  const box = (m: PanoramaModule, sub?: boolean) => (
    <div key={m.id} className={`pa-mod st-${m.status} ${sel === m.id ? 'on' : ''} ${sub ? 'sub' : ''}`} onClick={() => setSel(m.id)} title={`${m.name} · ${L.status[m.status]}${m.facts.length ? ` · ${m.facts.length} ${L.facts}` : ''}`}>
      <span className="pm-name">{m.name}</span>{m.facts.length > 0 && <span className="pm-n">{m.facts.length}</span>}
    </div>
  );

  const arch = (
    <div className="pano-arch">
      <div className="pa-band">
        <div className="pa-label biz">{L.business}</div>
        <div className="pa-mods">{d.business.filter((m) => !m.parent).map((m) => (
          <div key={m.id} className="pa-group">{box(m)}{d.business.filter((c) => c.parent === m.id).map((c) => box(c, true))}</div>
        ))}</div>
      </div>
      <div className="pa-arrow">{L.support}</div>
      {Object.entries(d.ict.reduce((g, m) => { (g[m.layer || L.other] ||= []).push(m); return g; }, {} as Record<string, PanoramaModule[]>)).map(([layer, ms]) => (
        <div key={layer} className="pa-band"><div className="pa-label ict">{layer}</div><div className="pa-mods">{ms.map((m) => box(m))}</div></div>
      ))}
      <div className="pa-legend"><span className="pl known">{L.status.known}</span><span className="pl partial">{L.status.partial}</span><span className="pl unknown">{L.legendUnknown}</span></div>
    </div>
  );
  const comments = (
    <div className="pano-comments">
      {[1, 2, 3].map((lv) => { const cs = d.comments.filter((c) => c.level === lv); return cs.length ? (
        <details key={lv} open={lv < 3}>
          <summary className={`pc-level l${lv}`}>{L.level[lv]}（{cs.length}）</summary>
          {cs.map((c, i) => { const target = all.find((m) => m.id === c.scope || m.name === c.scope); return (
            <div key={i} className={`pc-item l${lv} ${target && target.id === sel ? 'on' : ''}`} onClick={() => target && setSel(target.id)}>
              <span className="pc-scope">{target ? target.name : c.scope}</span>{c.text}{c.refs.length > 0 && <span className="pc-refs">📎{c.refs.length}</span>}
            </div>
          ); })}
        </details>
      ) : null; })}
      {d.gaps.length > 0 && <div className="pc-gaps"><b>{L.gaps}</b>{d.gaps.join('、')}</div>}
    </div>
  );
  const confirmed = (ms: PanoramaModule[]) => ms.filter((m) => m.status !== 'unknown').length;
  const detail = mod ? (
    <div className="pano-detail">
      <div className="pano-dhead"><h3>{mod.name}</h3><span className={`ps ps-${mod.status}`}>{L.status[mod.status]}</span>{mod.layer && <span className="pano-tag">{mod.layer}</span>}<span className="pg-grow" /><button className="pg-dbtn ghost" onClick={() => setSel(null)}>{L.back}</button></div>
      {mod.desc ? <p>{mod.desc}</p> : <p className="pano-blank">{L.blank}</p>}
      {mod.facts.length > 0 && <ol className="pano-facts">{mod.facts.map((f, i) => (
        <li key={i}>{f.text}{f.refs.map((x) => sources[String(x)] && <a key={String(x)} className="pf-ref" onMouseEnter={() => setHl(x)} onMouseLeave={() => setHl(null)} onClick={() => open(x, [x])} title={sources[String(x)].title}>[{sources[String(x)].source || sources[String(x)].title}]</a>)}</li>
      ))}</ol>}
      {mod.vendors.length > 0 && <div className="pano-vendors">{L.vendors}{mod.vendors.map((v) => <span key={v} className="pano-tag">{v}</span>)}</div>}
      {d.comments.filter((c) => c.scope === mod.id || c.scope === mod.name).map((c, i) => <div key={i} className="pano-note">💬 {c.text}</div>)}
    </div>
  ) : (
    <div className="pano-detail">
      <h3>{L.overview}</h3>
      <p>{d.overview || <span className="pano-blank">{L.none}</span>}</p>
      <div className="pano-kv">
        <span>{L.bizCount}</span><b>{d.business.length}（{L.confirmed} {confirmed(d.business)}）</b>
        <span>{L.ictCount}</span><b>{d.ict.length}（{L.confirmed} {confirmed(d.ict)}）</b>
        {meta.itemCount != null && <><span>{L.basedOn}</span><b>{meta.itemCount} {L.items}{meta.pending ? L.pendingNote(meta.pending) : ''}</b></>}
        {meta.updatedAt && <><span>{L.updated}</span><b>{formatDate(meta.updatedAt)}{meta.engine ? ` · ${meta.engine}` : ''}</b></>}
      </div>
      <div className="pano-hint">{L.clickHint}</div>
    </div>
  );
  const srcPanel = (
    <div className="pano-sources">
      {!refs.length ? <div className="pano-hint">{mod ? L.noSources : L.commentSources}</div> : refs.map((s) => (
        <div key={String(s.id)} className={`ps-row ${hl === s.id ? 'hl' : ''}`}>
          {s.kind && <span className="pano-tag">{kindLabel(s.kind)}</span>}
          <a className="pg-grow ps-title" onClick={() => open(s.id, refs.map((r) => r.id))} title={L.openDetail}>{s.title}</a>
          <span className="ps-meta">{[s.source, formatDate(s.date).slice(0, 10)].filter(Boolean).join(' · ')}</span>
          {s.url && <a className="ps-open" href={s.url} target="_blank" rel="noreferrer" title={L.original}>↗</a>}
        </div>
      ))}
    </div>
  );
  return (
    <PanelGrid id={id} labels={gridLabels} panels={[
      { key: 'arch', icon: '🧩', title: L.arch, body: arch },
      { key: 'comments', icon: '💬', title: L.comments, body: comments },
      { key: 'detail', icon: '📋', title: mod ? `${L.detail} · ${mod.name}` : L.detail, body: detail },
      { key: 'sources', icon: '🔗', title: `${L.sources}（${refs.length}）`, body: srcPanel },
    ]} />
  );
}
