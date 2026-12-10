// 业务与技术全景图 of a topic. The viewer (four panels: architecture, layered comments, module details, data sources)
// is panorama-kit's PanoramaView (UI skill reference/panorama); this page adds the app shell: build / update / rebuild,
// export, the empty state, AI progress and help.
import React, { useEffect, useState } from 'react';
import { GET } from '../api';
import { useApp } from '../store';
import { BackButton, Empty, PageHelp, Popover, usePopover } from '../components/ui';
import { useAiCall } from '../components/Suggest';
import { fmtTime, KIND_LABEL } from '../lib/format';
import { useTopic } from './TopicPages';
import { PanoramaView, PanoramaData, PanoramaSource } from '../panorama-kit/PanoramaView';
import '../panorama-kit/panorama.css';

type Pano = { data: PanoramaData | null; items?: Record<string, PanoramaSource>; lang?: string; engine?: string; item_count?: number; updated_at?: string; pending: number };

export function PanoramaPage({ topicId }: { topicId: number }) {
  const t = useTopic(topicId); const { go, toast } = useApp();
  const [p, setP] = useState<Pano | null>(null);
  const ai = useAiCall(); const exp = usePopover();
  const load = () => GET<Pano>(`/api/topics/${topicId}/panorama`).then(setP);
  useEffect(() => { load(); }, [topicId]); // eslint-disable-line
  const build = async (mode: 'update' | 'rebuild') => {
    const r = await ai.call<Pano & { unchanged?: boolean }>(`/api/topics/${topicId}/panorama/build`, { mode });
    if (r) { setP(r); toast(r.unchanged ? 'info' : 'success', r.unchanged ? '没有新资料，全景图保持不变' : `全景图已${mode === 'rebuild' ? '重建' : p?.data ? '更新' : '建立'}`, { topicId, category: '全景图' }); }
  };
  const d = p?.data;

  return (
    <div className="page fill">
      <div className="page-head"><BackButton /><h1>🏛 业务与技术全景图</h1><span className="sub">{t?.name}</span><span className="spacer" />
        {d && p?.pending ? <span className="tag t3" title="上次生成后新采集的资料">{p.pending} 条新资料</span> : null}
        {d && <button className="btn sm" disabled={ai.busy} onClick={() => build('update')} title="把上次之后新采集的资料补充进全景图">↻ 更新</button>}
        {d && <button className="btn sm ghost" disabled={ai.busy} onClick={() => build('rebuild')} title="根据全部资料重新生成">重建</button>}
        {d && <button className="btn sm primary" onClick={exp.open}>📤 导出 ▾</button>}
      </div>
      <Popover anchor={exp.anchor} onClose={exp.close} width={200}>
        {([['pptx', '📊 PowerPoint'], ['docx', '📝 Word'], ['md', '📄 Markdown'], ['html', '🌐 HTML']] as const).map(([f, l]) => <a key={f} className="menu-item" href={`/api/topics/${topicId}/panorama/export?format=${f}`} download onClick={() => exp.close()}>{l}</a>)}
      </Popover>
      {ai.status}
      {!p ? <div className="muted">正在加载…</div> : !d ? (
        <Empty icon="🏛" title="还没有全景图">
          <div>根据这个主题的基线资料与历次新动态（{p.pending} 条），勾勒它的业务领域与 ICT 技术领域全景：只填写资料能证实的信息，不知道的先留白。</div>
          <button className="btn primary" style={{ marginTop: 10 }} disabled={ai.busy || !p.pending} onClick={() => build('rebuild')}>🏛 建立全景图</button>
        </Empty>
      ) : (
        <PanoramaView key={topicId} id="panorama" data={d} sources={p.items || {}}
          meta={{ itemCount: p.item_count, pending: p.pending, updatedAt: p.updated_at, engine: p.engine }}
          kindLabel={(k) => KIND_LABEL[k] || k} formatDate={(s) => fmtTime(s)}
          onOpenSource={(id, list) => go({ name: 'item', topicId, params: { id: Number(id), list: list.map(Number) } }, { remember: true })} />
      )}
      <PageHelp title="业务与技术全景图" guideAnchor="业务与技术全景图">
        <ul>
          <li>根据基线资料与历次新动态，为主题建档：上方是业务领域模块，下方按技术层列出 ICT 支撑模块。实线框为已确认（蓝）/ 部分确认（黄），虚线框为暂无确认信息（留白）。</li>
          <li>点模块：右上显示详细信息（已确认的描述、事实及其来源、相关厂商），右下列出数据源，可进入详细描述或打开原文。左下是分层分级的评论（整体 / 领域 / 模块），点评论跳到对应模块。</li>
          <li>四个面板都可以拖动分隔线调整大小、拖动标题交换位置、⤢ 或双击标题最大化（Esc 还原）、— 最小化到下方停靠栏；布局会被记住。</li>
          <li>“↻ 更新”把上次之后新采集的资料补充进来，“重建”根据全部资料重新生成；内容语言跟随“设置 → 外观 → 界面语言”。可导出为 PowerPoint、Word、Markdown、HTML。</li>
        </ul>
      </PageHelp>
    </div>
  );
}
