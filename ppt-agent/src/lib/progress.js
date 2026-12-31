import { fileName, fmtClock } from './format';

// 解析动态只保留最近的文件记录（上万个文件时完整列表会让每次更新都复制整个数组，界面假死）
const FILES_KEEP = 500;
const pushFile = (list, item) => (list.length >= FILES_KEEP ? [...list.slice(-(FILES_KEEP - 1)), item] : [...list, item]);
/** 把主进程推送的解析进度事件归并为每个任务的实时状态 */
export function reduceProgress(prev, e) {
  const cur = { feed: [], files: [], ...(prev[e.taskId] || {}) };
  const feed = (line) => { cur.feed = [...cur.feed.slice(-599), line]; };
  const t = fmtClock(e.at);
  switch (e.stage) {
    case 'scanning': cur.stage = 'scanning'; cur.scan = { dirs: e.dirs, found: e.found, current: e.current }; break;
    case 'scanned': cur.total = e.total; cur.files = []; cur.index = 0; feed(`${t} 🔍 扫描完成：共发现 ${e.total} 个文档`); break;
    case 'file': Object.assign(cur, { stage: 'file', index: e.index, total: e.total, file: e.file, slide: 0, slideTotal: 0, slideTitle: '' }); feed(`${t} 📄 [${e.index}/${e.total}] ${fileName(e.file)}`); break;
    case 'parse': case 'thumb': case 'store': cur.stage = e.stage; if (e.stage === 'thumb') feed(`${t}    🖼 生成页面截图…`); break;
    case 'slide': Object.assign(cur, { stage: 'slide', slide: e.slide, slideTotal: e.slideTotal, slideTitle: e.slideTitle, unit: e.unit });
      cur.scans = [...(cur.scans || []).slice(-200), { seq: (cur.seq = (cur.seq || 0) + 1), file: e.file, index: cur.index, total: cur.total, slide: e.slide, slideTotal: e.slideTotal, title: e.slideTitle, unit: e.unit, kind: e.kind, detail: e.detail }];
      feed(`${t}    第 ${e.slide}/${e.slideTotal} ${e.unit || '页'}：${e.slideTitle || '（无标题）'}`); break;
    case 'parsed': cur.stage = 'parsed'; cur.files = pushFile(cur.files, { file: e.file, kind: e.kind, slides: e.slides, unit: e.unit, dark: e.dark, notes: e.notes, videos: e.videos, ms: e.ms, titles: e.titles, action: 'parsed' });
      feed(`${t}    ✅ 解析完成：${e.slides} ${e.unit || '页'}，${e.ms}ms`); break;
    case 'result': cur.files = pushFile(cur.files, { file: e.file, action: e.action }); feed(`${t}    ${e.action === 'failed' ? '❌ 解析失败' : e.action === 'skipped' ? '⏭ 已解析过，跳过' : '♻️ 重复文件，未重复解析'}`); break;
    case 'tag': cur.stage = 'tag'; cur.files = cur.files.map((f) => (f.file === e.file ? { ...f, tags: e.tags, category: e.category } : f));
      cur.tagFeed = [...(cur.tagFeed || []).slice(-60), { seq: (cur.seq = (cur.seq || 0) + 1), file: e.file, tags: e.tags, category: e.category }]; feed(`${t} 🏷 ${fileName(e.file)}：${e.category} · ${e.tags.slice(0, 10).join('、')}…`); break;
    case 'relate': cur.relate = e; feed(`${t} 🔗 页面关联：${e.pages} 页已打页面标签，${e.linked} 页有相似推荐（相似 PPT 页 ${e.ppt} 条${e.withWord ? `，文档（Word / PDF）↔ PPT ${e.word} 条` : ''}）`); break;
    case 'done': cur.stage = 'done'; cur.message = e.message; feed(`${t} 🏁 任务结束：${e.message}`); break;
    // 子任务（v3.5）：总任务的解析动态显示正在执行的子任务
    case 'split': cur.parts = e.parts; feed(`${t} 🧩 共 ${e.total} 个文档，超过每个子任务 ${e.size} 个的上限，拆分为 ${e.parts} 个子任务依次执行`); break;
    case 'subscanned': cur.total = e.total; cur.files = []; cur.index = 0; cur.sub = e.sub; cur.subLabel = e.subLabel; feed(`${t} ▶ ${e.subLabel}：${e.total} 个文档`); break;
    case 'subdone': feed(`${t} ✔ ${e.subLabel} 结束：${e.message}`); break;
    default: break;
  }
  const next = { ...prev, [e.taskId]: cur };
  // 解析动态只保留最近 20 个任务（v3.12：子任务很多时不无限累积）
  const keys = Object.keys(next);
  if (keys.length > 20) for (const k of keys.slice(0, keys.length - 20)) if (k !== String(e.taskId)) delete next[k];
  return next;
}
