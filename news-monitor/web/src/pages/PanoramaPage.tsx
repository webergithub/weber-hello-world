// 业务与技术全景图 of a topic. The viewer (four panels: architecture, layered comments, module details, data sources)
// is panorama-kit's PanoramaView (UI skill reference/panorama); this page adds the app shell: build / update / rebuild,
// export, the empty state, AI progress and help.
import React, { useEffect, useState } from 'react';
import { GET, api } from '../api';
import { useApp } from '../store';
import { BackButton, Empty, PageHelp, Popover, Switch, usePopover } from '../components/ui';
import { useAiCall } from '../components/Suggest';
import { fmtTime, KIND_LABEL } from '../lib/format';
import { useTopic } from './TopicPages';
import { t as uiText } from '../i18n';
import { PanoramaView, PanoramaData, PanoramaSource, PanoramaLangSwitch, PANORAMA_LANGS, panoramaLabels, panelGridLabels } from '../panorama-kit/PanoramaView';
import '../panorama-kit/panorama.css';

type Pano = { auto?: boolean; auto_day?: string; data: PanoramaData | null; items?: Record<string, PanoramaSource>; lang?: string; source?: string; available?: string[]; missing?: string | null; engine?: string; item_count?: number; updated_at?: string; pending: number };
const langName = (id?: string | null) => PANORAMA_LANGS.find((l) => l.id === id)?.label || id || '';

export function PanoramaPage({ topicId }: { topicId: number }) {
  const t = useTopic(topicId); const { go, toast, state, refresh } = useApp();
  const ui = state?.settings.lang || 'zh';
  const [p, setP] = useState<Pano | null>(null);
  const [lang, setLang] = useState<string>(ui);            // content language shown (defaults to the interface language)
  const ai = useAiCall(); const exp = usePopover();
  const load = (l = lang) => GET<Pano>(`/api/topics/${topicId}/panorama?lang=${l}`).then(setP);
  useEffect(() => { load(); }, [topicId]); // eslint-disable-line
  useEffect(() => { setLang(ui); load(ui); }, [ui]); // eslint-disable-line
  const translate = async (l: string) => {
    const r = await ai.call<Pano>(`/api/topics/${topicId}/panorama/translate`, { lang: l });
    if (r) { setP(r); toast('success', `全景图已切换为 ${langName(l)}`, { topicId, category: '全景图' }); }
  };
  // choosing a language that has no translation yet translates it (AI, with progress); cached ones switch at once
  const switchLang = async (l: string) => {
    setLang(l);
    const r = await GET<Pano>(`/api/topics/${topicId}/panorama?lang=${l}`); setP(r);
    if (r.data && r.missing === l) await translate(l);
  };
  const build = async (mode: 'update' | 'rebuild') => {
    const r = await ai.call<Pano & { unchanged?: boolean }>(`/api/topics/${topicId}/panorama/build`, { mode, lang });
    if (r) { setP(r); toast(r.unchanged ? 'info' : 'success', r.unchanged ? '没有新资料，全景图保持不变' : `全景图已${mode === 'rebuild' ? '重建' : p?.data ? '更新' : '建立'}`, { topicId, category: '全景图' }); }
  };
  const d = p?.data;

  return (
    <div className="page fill">
      <div className="page-head"><BackButton /><h1>🏛 业务与技术全景图</h1><span className="sub">{t?.name}</span><span className="spacer" />
        {d && p?.pending ? <span className="tag t3" title="上次生成后新采集的资料">{p.pending} 条新资料</span> : null}
        {p && <label className="row small nowrap" style={{ gap: 6 }} title={`每天随定时检查自动把新资料补充进全景图（每个任务每天一次）${p.auto_day ? `；上次自动更新 ${p.auto_day}` : ''}。设置 → 定时任务 中也可修改`}>每日自动更新<Switch on={p.auto !== false} onChange={async (v) => { await api('PUT', '/api/settings', { panorama: { auto: v } }); setP({ ...p, auto: v }); refresh(); }} /></label>}
        {d && <button className="btn sm" disabled={ai.busy} onClick={() => build('update')} title="立即把上次之后新采集的资料补充进全景图（手动刷新）">↻ 更新</button>}
        {d && <button className="btn sm ghost" disabled={ai.busy} onClick={() => build('rebuild')} title="根据全部资料重新生成">重建</button>}
        {d && <PanoramaLangSwitch value={p?.missing ? (p.lang || lang) : lang} source={p?.source} available={p?.available} busy={ai.busy} onChange={switchLang} hint="内容语言：● 原文，✓ 已有译本，… 选择后由 AI 翻译" />}
        {d && <button className="btn sm primary" onClick={exp.open}>📤 导出 ▾</button>}
      </div>
      <Popover anchor={exp.anchor} onClose={exp.close} width={200}>
        {([['pptx', '📊 PowerPoint'], ['docx', '📝 Word'], ['md', '📄 Markdown'], ['html', '🌐 HTML']] as const).map(([f, l]) => <a key={f} className="menu-item" href={`/api/topics/${topicId}/panorama/export?format=${f}&lang=${p?.lang || ''}`} download onClick={() => exp.close()}>{l}</a>)}
      </Popover>
      {ai.status}
      {!p ? <div className="muted">正在加载…</div> : !d ? (
        <Empty icon="🏛" title="还没有全景图">
          <div>根据这个主题的基线资料与历次新动态（{p.pending} 条），勾勒它的业务领域与 ICT 技术领域全景：只填写资料能证实的信息，不知道的先留白。</div>
          <button className="btn primary" style={{ marginTop: 10 }} disabled={ai.busy || !p.pending} onClick={() => build('rebuild')}>🏛 建立全景图</button>
        </Empty>
      ) : (
        <>
        {p.missing && <div className="callout warn row" style={{ marginBottom: 8 }}><span>当前显示原文</span><b>{langName(p.source)}</b><span>·</span><b>{langName(p.missing)}</b><span>版本尚未生成</span><span className="spacer" /><button className="btn sm primary" disabled={ai.busy} onClick={() => translate(p.missing!)}>🌐 生成译文</button></div>}
        <div className="pano-host" data-no-i18n>
        <PanoramaView key={topicId} id="panorama" data={d} sources={p.items || {}} labels={panoramaLabels(ui)} gridLabels={panelGridLabels(ui)}
          meta={{ itemCount: p.item_count, pending: p.pending, updatedAt: p.updated_at, engine: p.engine }}
          kindLabel={(k) => uiText(KIND_LABEL[k] || k)} formatDate={(s) => fmtTime(s)}
          onOpenSource={(id, list) => go({ name: 'item', topicId, params: { id: Number(id), list: list.map(Number) } }, { remember: true })} />
        </div>
        </>
      )}
      <PageHelp title="业务与技术全景图" guideAnchor="业务与技术全景图">
        <ul>
          <li>根据基线资料与历次新动态，为主题建档：上方是业务领域模块，下方按技术层列出 ICT 支撑模块。实线框为已确认（蓝）/ 部分确认（黄），虚线框为暂无确认信息（留白）。</li>
          <li>点模块：右上显示详细信息（已确认的描述、事实及其来源、相关厂商），右下列出数据源，可进入详细描述或打开原文。左下是分层分级的评论（整体 / 领域 / 模块），点评论跳到对应模块。</li>
          <li>四个面板都可以拖动分隔线调整大小、拖动标题交换位置、⤢ 或双击标题最大化（Esc 还原）、— 最小化到下方停靠栏；布局会被记住。</li>
          <li>每日自动更新（默认开）：每天随定时检查，把新采集的资料补充进全景图——新的事实、资料与模块的关联；还没有全景图的任务会自动建立；已翻译的语言随之更新，完成后有通知。也可以随时点“↻ 更新”手动刷新，“重建”根据全部资料重新生成。</li>
          <li>🌐 内容语言：中文 / English / Türkçe / Deutsch / Français / Español，默认与界面语言相同。● 为原文，✓ 为已有译本（立即切换），… 选择后由 AI 翻译（只译文字，模块、来源与确认状态不变）。更新或重建后译本会重新生成。</li>
          <li>可导出为 PowerPoint、Word、Markdown、HTML，导出的是当前显示的语言。</li>
        </ul>
      </PageHelp>
    </div>
  );
}
