// 侧栏菜单布局（v3.24）：分组（母）与菜单项（子）的顺序、归属、显示 / 隐藏都可在“设置 → 菜单布局”中拖动调整。
// 保存在 config.menu = { groups: [{ key, title, icon, color, hidden, items: [key] }], hidden: [菜单项 key] }。
// “解析任务”模块（含任务详情菜单）固定在顶部；帮助、设置、反馈在侧栏底部，都不参与布局。

export const MENU_ITEMS = {
  search: { icon: '🔍', label: '智能搜索' },
  analytics: { icon: '📈', label: '总览分析' },
  alllib: { icon: '🗂', label: '所有资料库' },
  monitor: { icon: '🕘', label: '全部任务与历史', sub: [['queue', '任务队列'], ['live', '解析动态'], ['history', '解析历史']] },
  groups: { icon: '🧩', label: '相似分组' },
  tags: { icon: '🏷', label: '标签管理' },
  notesreview: { icon: '✍', label: '完善讲解词' },
  basket: { icon: '🧺', label: '导出篮' },
  mdexport: { icon: '📝', label: '导出 Markdown' },
  panorama: { icon: '🗺', label: '全景图', unread: true, badgeTitle: '未读' },
  pptproc: { icon: '🎛', label: 'PPT 处理' },
  generate: { icon: '✨', label: '智能生成' },
  merge: { icon: '🧬', label: '智能合成', wip: true },
  llmwiki: { icon: '⚗', label: 'LLMWiki 炼丹' },
  wikichat: { icon: '💬', label: 'LLMWiki 问答与工作' },
  plugins: { icon: '🤖', label: 'PPT_Agent', plugin: true },
  recycle: { icon: '🗑', label: '回收站' },
  logs: { icon: '📜', label: '运行日志', badgeTitle: '进行中的异步任务' },
  notices: { icon: '🔔', label: '通知管理' },
};

export const MENU_COLORS = [['over', '绿'], ['smart', '紫'], ['maint', '橙'], ['detail', '蓝']];

export const DEFAULT_MENU = {
  groups: [
    { key: 'over', title: '总览分析', icon: '📊', color: 'over', items: ['search', 'analytics', 'alllib', 'monitor', 'groups', 'tags', 'notesreview'] },
    { key: 'smart', title: '智能模块', icon: '🤖', color: 'smart', items: ['basket', 'mdexport', 'pptproc', 'generate', 'merge', 'llmwiki', 'wikichat', 'panorama', 'plugins'] },
    { key: 'maint', title: '维护', icon: '🧰', color: 'maint', items: ['recycle', 'logs', 'notices'] },
  ],
  hidden: [],
};

// v3.35：黑白底互转、字体统一合并为“PPT 处理”。旧布局中的这两项换成新菜单项（位置沿用；两项都隐藏时才隐藏）
const MERGED = { convert: 'pptproc', fontunify: 'pptproc' };
const renamed = (k) => MERGED[k] || k;

const clone = (m) => JSON.parse(JSON.stringify(m));

/** 把保存的布局与当前版本的菜单项合并：未知的菜单项丢弃，新版本新增的菜单项放回默认分组（旧配置可直接使用） */
export function normalizeMenu(saved) {
  if (!saved || !Array.isArray(saved.groups) || !saved.groups.length) return clone(DEFAULT_MENU);
  const seen = new Set();
  const groups = [];
  for (const g of saved.groups) {
    if (!g || !g.key || groups.some((x) => x.key === g.key)) continue;
    const def = DEFAULT_MENU.groups.find((d) => d.key === g.key);
    const items = (Array.isArray(g.items) ? g.items : []).map(renamed).filter((k) => MENU_ITEMS[k] && !seen.has(k) && seen.add(k));
    groups.push({ key: String(g.key), title: String(g.title || (def && def.title) || '分组').slice(0, 20), icon: String(g.icon || (def && def.icon) || '📁').slice(0, 4),
      color: MENU_COLORS.some(([c]) => c === g.color) ? g.color : (def ? def.color : 'over'), hidden: !!g.hidden, items });
  }
  for (const d of DEFAULT_MENU.groups) {
    const miss = d.items.filter((k) => !seen.has(k));
    if (!miss.length) continue;
    let g = groups.find((x) => x.key === d.key);
    if (!g) { g = { ...clone(d), items: [] }; groups.push(g); }
    for (const k of miss) { seen.add(k); const at = d.items.indexOf(k); const after = d.items.slice(0, at).reverse().find((x) => g.items.includes(x)); g.items.splice(after ? g.items.indexOf(after) + 1 : 0, 0, k); }
  }
  const hid = Array.isArray(saved.hidden) ? saved.hidden : [];
  const hidden = hid.filter((k) => !MERGED[k] || hid.includes('pptproc') || Object.keys(MERGED).every((x) => hid.includes(x))).map(renamed).filter((k) => MENU_ITEMS[k]);
  return { groups, hidden: [...new Set(hidden)] };
}

/** 去掉空的自定义分组（分组本身不含内容，不算删除，不进回收站） */
export function compactMenu(m) {
  const groups = m.groups.filter((g) => g.items.length || DEFAULT_MENU.groups.some((d) => d.key === g.key));
  return { groups, hidden: m.hidden };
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
