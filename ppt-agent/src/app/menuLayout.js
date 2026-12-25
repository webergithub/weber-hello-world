// 侧栏菜单布局（v3.24；v261224 起默认按使用故事线分组）：分组（母）与菜单项（子）的顺序、归属、显示 / 隐藏都可在“设置 → 菜单布局”中拖动调整。
// 保存在 config.menu = { rev, groups: [{ key, title, icon, color, hidden, items: [key] }], hidden: [菜单项 key] }；rev = 布局的代次，没有 rev 的是 v261223 及以前保存的。
// “① 解析任务”模块（含任务详情菜单、“🗂 全部”）固定在顶部；帮助、设置、反馈在侧栏底部，都不参与布局。

// tabs：同一个菜单下的几个页面（页头用 ui/PageTabs 切换），每个页面仍有自己的视图类型，旧的跳转、通知链接照常可用
export const MENU_ITEMS = {
  alllib: { icon: '🗂', label: '资料库', tabs: [['alllib', '🗂 资料库'], ['analytics', '📈 总览分析']] },
  groups: { icon: '🧩', label: '相似分组' },
  tags: { icon: '🏷', label: '标签管理' },
  plugins: { icon: '🤖', label: 'PPT_Agent', plugin: true },
  llmwiki: { icon: '⚗', label: 'LLMWiki 炼丹' },
  panorama: { icon: '🗺', label: '全景图', unread: true, badgeTitle: '未读' },
  search: { icon: '🔍', label: '智能搜索' },
  ask: { icon: '💬', label: 'LLMWiki 问答与工作', tabs: [['ask', '💬 LLMWiki 问答'], ['work', '🛠 LLMWiki 工作']], keepTab: true }, // keepTab：点菜单回到上次用的页签
  pptproc: { icon: '🎛', label: 'PPT 处理', tabs: [['pptproc', '🎛 PPT 处理'], ['notesreview', '✍ 完善讲解词']] },
  basket: { icon: '🧺', label: '导出', tabs: [['basket', '🧺 导出篮'], ['mdexport', '📝 导出 Markdown']] },
  recycle: { icon: '🗑', label: '回收站' },
  logs: { icon: '📜', label: '运行日志', badgeTitle: '进行中的异步任务' },
  notices: { icon: '🔔', label: '通知管理' },
};
/** 页面 → 它所在的菜单项（页签中的页面也算） */
export const menuOf = (type) => Object.keys(MENU_ITEMS).find((k) => k === type || (MENU_ITEMS[k].tabs || []).some(([t]) => t === type)) || type;

export const MENU_COLORS = [['over', '绿'], ['smart', '紫'], ['maint', '橙'], ['detail', '蓝']];

export const MENU_REV = 3;
export const DEFAULT_MENU = {
  rev: MENU_REV,
  groups: [
    { key: 'organize', title: '整理资料', icon: '②', color: 'over', items: ['alllib', 'groups', 'tags'] },
    { key: 'refine', title: '提炼知识', icon: '③', color: 'smart', items: ['plugins', 'llmwiki', 'panorama'] },
    { key: 'find', title: '查找与生成', icon: '④', color: 'detail', items: ['search', 'ask'] },
    { key: 'deliver', title: 'PPT处理', icon: '⑤', color: 'over', items: ['pptproc', 'basket'] },
    { key: 'maint', title: '维护', icon: '🧰', color: 'maint', items: ['recycle', 'logs', 'notices'] },
  ],
  hidden: [],
};

// 合并、拆分过的菜单：旧菜单项 → 现在的菜单项（“全部任务与历史”不再是菜单，入口是“解析任务”右侧的“🗂 全部”）
const MOVED = { convert: ['pptproc'], fontunify: ['pptproc'], analytics: ['alllib'], mdexport: ['basket'], wikichat: ['ask'], work: ['ask'], generate: ['ask'], merge: ['ask'], notesreview: ['pptproc'], monitor: [] };
const now = (k) => MOVED[k] || (MENU_ITEMS[k] ? [k] : []);
/** 隐藏：现在的菜单项对应的旧菜单项全部隐藏时才隐藏（only：旧布局里出现过的菜单项） */
const hiddenNow = (hid, only) => Object.keys(MENU_ITEMS).filter((k) => {
  const from = [k, ...Object.keys(MOVED).filter((o) => MOVED[o].includes(k))].filter((o) => hid.includes(o) || only.has(o));
  return from.length > 0 && from.every((o) => hid.includes(o));
});

const clone = (m) => JSON.parse(JSON.stringify(m));

const LEGACY = { over: ['总览分析', '📊', 'over'], smart: ['智能模块', '🤖', 'smart'], maint: ['维护', '🧰', 'maint'] };

/**
 * 把保存的布局与当前版本的菜单项合并：未知的菜单项丢弃，新增的菜单项放回默认分组。
 * v261223 及以前保存的布局（没有 rev）：改用新的默认布局，隐藏的菜单仍然隐藏；keepOld = true 时沿用旧的分组与顺序（“恢复旧版布局”）。
 */
export function normalizeMenu(saved, keepOld = false) {
  if (!saved || !Array.isArray(saved.groups) || !saved.groups.length) return clone(DEFAULT_MENU);
  if (saved.rev === 2) saved = fromRev2(saved);
  const hid = Array.isArray(saved.hidden) ? saved.hidden : [];
  const hidden = hiddenNow(hid, new Set(saved.groups.flatMap((g) => (g && Array.isArray(g.items) ? g.items : []))));
  if (!saved.rev && !keepOld) return { ...clone(DEFAULT_MENU), hidden };
  const seen = new Set();
  const groups = [];
  for (const g of saved.groups) {
    if (!g || !g.key || groups.some((x) => x.key === g.key)) continue;
    const def = DEFAULT_MENU.groups.find((d) => d.key === g.key), old = LEGACY[g.key] || [];
    const items = (Array.isArray(g.items) ? g.items : []).flatMap(now).filter((k) => !seen.has(k) && seen.add(k));
    groups.push({ key: String(g.key), title: String(g.title || (def && def.title) || old[0] || '分组').slice(0, 20), icon: String(g.icon || (def && def.icon) || old[1] || '📁').slice(0, 4),
      color: MENU_COLORS.some(([c]) => c === g.color) ? g.color : (def ? def.color : old[2] || 'over'), hidden: !!g.hidden, items });
  }
  for (const d of DEFAULT_MENU.groups) {
    const miss = d.items.filter((k) => !seen.has(k));
    if (!miss.length) continue;
    let g = groups.find((x) => x.key === d.key);
    if (!g) { g = { ...clone(d), items: [] }; groups.push(g); }
    for (const k of miss) { seen.add(k); const at = d.items.indexOf(k); const after = d.items.slice(0, at).reverse().find((x) => g.items.includes(x)); g.items.splice(after ? g.items.indexOf(after) + 1 : 0, 0, k); }
  }
  return { rev: MENU_REV, groups, hidden };
}

/** 第 2 代布局（4.0 – 4.2）的“查找问答”与“生成 PPT”合成一组：没改过名称的合并，改过名称的留作自己的分组；整组隐藏的，其中的菜单仍然隐藏 */
function fromRev2(m) {
  const find = m.groups.find((g) => g && g.key === 'find'), make = m.groups.find((g) => g && g.key === 'make');
  const retitle = (g) => (g && g.key === 'find' && g.title === '查找问答' ? { ...g, title: '查找与生成' } : g && g.key === 'deliver' ? { ...g, icon: g.icon === '⑥' ? '⑤' : g.icon, title: g.title === '处理交付' ? 'PPT处理' : g.title } : g);
  if (!make || make.title !== '生成 PPT') return { ...m, groups: m.groups.map(retitle) };
  if (!find) return { ...m, groups: m.groups.map((g) => retitle(g === make ? { ...g, key: 'find', title: '查找与生成', icon: '④', color: 'detail' } : g)) };
  const off = [find, make].filter((g) => g.hidden), hidden = !!find.hidden && !!make.hidden;
  return { ...m, hidden: hidden ? m.hidden : [...(m.hidden || []), ...off.flatMap((g) => g.items || [])],
    groups: m.groups.filter((g) => g !== make).map((g) => retitle(g === find ? { ...g, hidden, items: [...(find.items || []), ...(make.items || [])] } : g)) };
}

/** 去掉空的自定义分组（分组本身不含内容，不算删除，不进回收站） */
export function compactMenu(m) {
  const groups = m.groups.filter((g) => g.items.length || DEFAULT_MENU.groups.some((d) => d.key === g.key));
  return { ...m, groups };
}

/** 把菜单项 key 移到分组 gKey 的 index 位置（index 为空 = 末尾） */
export function moveItem(m, key, gKey, index = null) {
  const n = clone(m);
  for (const g of n.groups) { const i = g.items.indexOf(key); if (i >= 0) { g.items.splice(i, 1); if (g.key === gKey && index !== null && i < index) index -= 1; } }
  const g = n.groups.find((x) => x.key === gKey);
  if (!g) return m;
  g.items.splice(index === null ? g.items.length : Math.max(0, Math.min(index, g.items.length)), 0, key);
  return n;
}

/** 把分组移到 index 位置 */
export function moveGroup(m, gKey, index) {
  const n = clone(m);
  const i = n.groups.findIndex((g) => g.key === gKey);
  if (i < 0) return m;
  const [g] = n.groups.splice(i, 1);
  n.groups.splice(Math.max(0, Math.min(i < index ? index - 1 : index, n.groups.length)), 0, g);
  return n;
}

export const sameMenu = (a, b) => JSON.stringify(a) === JSON.stringify(b);
