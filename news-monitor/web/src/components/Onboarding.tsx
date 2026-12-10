import React, { useEffect, useLayoutEffect, useState } from 'react';
import { POST, api } from '../api';
import { useApp } from '../store';
import { Modal } from './ui';
import { LangSelect } from './LangSelect';
import { QuickModelCard } from './QuickModel';
import { ls } from '../lib/format';

export function Welcome({ onClose, onTour }: { onClose: () => void; onTour: () => void }) {
  const { state, refresh, go } = useApp();
  const [again, setAgain] = useState(false);
  const close = async (tour = false) => {
    ls.set('welcomeSeen', true);
    if (state?.settings.welcome.showOnStart !== again) { await api('PUT', '/api/settings', { welcome: { showOnStart: again } }); refresh(); }
    onClose(); if (tour) onTour();
  };
  const cards = [
    ['🔑', '关键词 → 跟踪词', '输入“土航”，AI 补全为 土耳其航空 / Turkish Airlines / THY 等'],
    ['🌐', '生成监测范围', '官网、新闻页、LinkedIn / Facebook、行业媒体、ICT 供应商'],
    ['📚', '建立基线', '下载公开页面、历史文章与 PDF/Office 文档，生成小结'],
    ['🕘', '每日定时检查', '与基线比较，发现新文章、新文档、页面更新'],
    ['🖼', '截图与摘要', '新内容自动截图保存，AI 生成中文摘要'],
    ['🔔', '通知', '应用内通知，点击直达内容详情'],
  ];
  return (
    <Modal title="欢迎使用 业界动态监测" onClose={() => close()} foot={<>
      <LangSelect compact />
      <label className="check small" style={{ marginRight: 'auto' }}><input type="checkbox" checked={again} onChange={(e) => setAgain(e.target.checked)} />下次打开时继续显示</label>
      <button className="btn" onClick={() => close(true)}>操作引导</button>
      <button className="btn primary" onClick={() => { close(); go({ name: 'new-topic' }); }}>新建第一个监测主题</button>
    </>}>
      <QuickModelCard />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
        {cards.map(([i, t, d]) => <div key={t} className="card"><div style={{ fontSize: 22 }}>{i}</div><b>{t}</b><div className="muted small">{d}</div></div>)}
      </div>
      <div className="callout" style={{ marginTop: 14 }}>流程：关键词 → 跟踪词 → 监测范围 → 建立基线 → 每日检查 → 新动态通知</div>
    </Modal>
  );
}

type Step = { sel: string; title: string; todo: string; see: string; view?: { name: string } };
const STEPS: Step[] = [
  { sel: '[data-tour="new-topic"]', title: '新建监测主题', todo: '点击这里，输入一个关键词（如“土航”）。', see: 'AI 解析出跟踪词清单与监测范围，你可以逐项修改。' },
  { sel: '[data-tour="topics"]', title: '监测主题', todo: '点击某个主题卡片。', see: '卡片显示跟踪词数、已建基线的来源数、最近检查时间和未读数。' },
  { sel: '[data-tour="scoped"]', title: '主题菜单', todo: '选中主题后，菜单展开在主题下方。', see: '任务向导、概览、跟踪词、监测范围、网站结构、基线资料库、新动态（原始汇总 / 每日要闻 / AI 识别 / 收藏文件夹）、运行记录、任务文件夹——只显示该主题的数据；“🤖 AI 识别新动态”默认只显示与机场航司强相关的动态；“🗂 任务文件夹”是该任务在数据目录里的文件夹（下载的文档、截图、生成文件、报告）。' },
  { sel: '[data-tour="new-topic"] .btn-split', title: '导入历史任务', todo: '点 ▾ →“导入历史任务（任务文件夹）…”，选择历史任务的任务文件夹。', see: '自动关联它原来所属的数据目录，连同采集记录、结构图、AI 识别与收藏导入；设置在“维护 → 导入历史设置”中导入。' },
  { sel: '[data-tour="overview"]', title: '总览', todo: '查看仪表盘或全部新动态。', see: '跨所有主题的统计，数字和柱子都可点击下钻。', view: { name: 'dashboard' } },
  { sel: '[data-tour="check-all"]', title: '立即检查', todo: '不想等定时任务时，点这里检查全部已建基线的来源。', see: '自动进入实时进度页。' },
  { sel: '[data-tour="model"]', title: '模型连接', todo: '选择服务商、粘贴 API Key，点“🔌 测试”后保存。', see: '每项检查的结果与修复建议；可按功能关闭大模型或指定不同模型。' },
  { sel: '[data-tour="maint"]', title: '通知与日志', todo: '新动态、任务完成都会进入“通知管理”。', see: '运行日志记录每一步操作，可筛选、导出。' },
  { sel: '[data-tour="settings"]', title: '设置', todo: '配置 AI 接口、定时检查时间、采集参数、主题外观。', see: 'AI 未配置时，可手工完成全部步骤。' },
  { sel: '[data-tour="page-help"]', title: '本页说明', todo: '每个页面左下角都有“?”。', see: '点开查看本页的操作说明和快捷键。' },
];

export function Tour({ onClose }: { onClose: () => void }) {
  const { go } = useApp();
  const [i, setI] = useState(0); const [rect, setRect] = useState<DOMRect | null>(null);
  const st = STEPS[i];
  useEffect(() => { if (st.view) go(st.view as any); }, [i]); // eslint-disable-line
  useLayoutEffect(() => {
    const upd = () => { const el = document.querySelector(st.sel); setRect(el ? el.getBoundingClientRect() : null); };
    upd(); const t = setTimeout(upd, 150); window.addEventListener('resize', upd); return () => { clearTimeout(t); window.removeEventListener('resize', upd); };
  }, [i, st.sel]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); if (e.key === 'ArrowRight') setI((x) => Math.min(STEPS.length - 1, x + 1)); if (e.key === 'ArrowLeft') setI((x) => Math.max(0, x - 1)); };
    document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k);
  }, [onClose]);
  const r = rect || new DOMRect(window.innerWidth / 2 - 100, window.innerHeight / 2 - 40, 200, 80);
  const left = Math.min(window.innerWidth - 360, r.right + 16); const top = Math.max(10, Math.min(window.innerHeight - 220, r.top));
  return (
    <>
      <div className="tour-spot" style={{ left: r.left - 6, top: r.top - 6, width: r.width + 12, height: r.height + 12 }} />
      <div className="tour-card" style={{ left: left < r.right ? Math.max(10, r.left - 356) : left, top }}>
        <div className="muted small">第 {i + 1} / {STEPS.length} 步</div>
        <h3 style={{ margin: '4px 0 8px' }}>{st.title}</h3>
        <div>👉 {st.todo}</div><div style={{ marginTop: 4 }}>👀 {st.see}</div>
        <div className="row" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
          <button className="btn sm ghost" onClick={onClose}>跳过</button>
          <button className="btn sm" disabled={!i} onClick={() => setI(i - 1)}>上一步</button>
          {i < STEPS.length - 1 ? <button className="btn sm primary" onClick={() => setI(i + 1)}>下一步</button> : <button className="btn sm primary" onClick={onClose}>完成</button>}
        </div>
      </div>
    </>
  );
}

export function Feedback({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState(''); const { toast } = useApp();
  const send = async () => { await POST('/api/feedback', { text }); toast('success', '感谢反馈！已加入发送队列（发件邮箱配置完成后自动发送）', { category: '反馈' }); onClose(); };
  return (
    <Modal title="💬 反馈" size="small" onClose={onClose} foot={<><button className="btn" onClick={onClose}>取消</button><button className="btn primary" disabled={!text.trim()} onClick={send}>发送</button></>}>
      <textarea className="input" rows={6} autoFocus placeholder="遇到的问题、希望增加的功能…" value={text} onChange={(e) => setText(e.target.value)} />
    </Modal>
  );
}
