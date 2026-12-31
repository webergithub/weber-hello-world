import React, { useEffect, useState } from 'react';
import { busy, topLayer } from '../lib/api';

// 接口 → 提示里显示的内容
const WHAT = { library: '资料库', overview: '资料库总览', categories: '分类与标签', taskDetail: '任务详情', analytics: '总览统计', groups: '相似分组', history: '解析历史',
  fileDetail: '文件', slideDetail: '页面', notesChanges: '讲解词修改', recycleList: '回收站', searchHistory: '搜索历史', searchHistoryResult: '搜索结果', subtaskFiles: '子任务清单', summaryList: '总结列表', related: '相关推荐', exportSlides: '导出', procRun: 'PPT 处理', procFile: '页面', procTexts: '文字归类', generateDeck: '生成 PPT' };

/** “正在加载…”提示：当前界面发起的接口超过 0.3 秒还没返回时，显示在这个界面（页面内容区或弹窗）中央；切到别的页面、页签或关闭弹窗后不再显示（v3.39） */
export default function BusyHint() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const off = busy.subscribe(() => setTick((x) => x + 1));
    const iv = setInterval(() => setTick((x) => x + 1), 200);
    return () => { off(); clearInterval(iv); };
  }, []);
  const o = busy.oldest();
  if (!o || Date.now() - o.t0 < 300) return null;
  const sec = Math.floor((Date.now() - o.t0) / 1000);
  const layer = topLayer();
  const box = layer ? layer.firstElementChild || layer : document.querySelector('main.main');
  if (!box) return null;
  const r = box.getBoundingClientRect();
  return <div className="busy-hint" role="status" data-method={o.method} style={{ left: r.left + r.width / 2, top: r.top + r.height / 2, maxWidth: r.width - 16 }}><span className="spin" />正在加载{WHAT[o.method] ? `${WHAT[o.method]}` : '数据'}…{sec >= 2 ? ` ${sec}s` : ''}</div>;
}
