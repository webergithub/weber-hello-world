// 搜索结果的排序：左侧“相关 PPT”与右侧页面用同一种方式。加一种排序只需在 SORTS 里加一项
export const SORTS = [['rel', '相关性'], ['recent', '最近打开']];

/** 输入了几个词；以前保存的结果没有这个数，按词组算 */
export function wordCount(analysis) {
  const req = analysis.groups.filter((g) => g.required);
  return analysis.words || (req.length ? req : analysis.groups).length;
}

const cmp = (...ks) => (a, b) => { for (const k of ks) { const d = k(b) - k(a); if (d) return d; } return 0; };

/** 页面中原样出现的查询词数；以前保存的结果没有这个数，按页面文字算 */
function exactOf(s) {
  if (s.exact !== undefined) return s.exact;
  const text = `${s.title || ''}\n${s.text || ''}\n${s.notes || ''}`.toLowerCase();
  return s.matched.filter((t) => text.includes(t.toLowerCase())).length;
}

/**
 * opened：{ 文件 id: 最近一次打开的时间 }。
 * 相关性：输入多个词时，全部查询词原样出现（完全匹配）的在最前，其次匹配到的词多的，再次原样出现的词多的，最后比相关度；
 * 文件取文件名与各页中最好的一个。最近打开：按文件最近打开的时间，没有打开过的排在后面，仍按相关性。
 * 返回 { files, pages, all（所有页按相关性）, fit(页面), fileFit(文件 id) }；fit = { words, full }，只有一个词时为 null
 */
export function sortResults(result, by, opened = {}) {
  const total = wordCount(result.analysis);
  const multi = total > 1;
  const NONE = { words: 0, full: false, rank: 0 };
  const make = (words, exact) => ({ words, full: exact === total, rank: (exact === total ? 1e6 : 0) + words * 1000 + exact });
  const pageFit = new Map(), best = new Map();
  const lists = Object.values(result.slides).map((l) => l || []);
  if (multi) {
    const top = (id, x) => { if (x.rank > (best.get(id) || NONE).rank) best.set(id, x); };
    for (const f of result.files) top(f.file.id, make(f.nameWords ?? Math.round((f.nameScore || 0) * total), f.nameExact || 0));
    for (const l of lists) for (const s of l) { const x = make(s.words ?? s.matched.length, exactOf(s)); pageFit.set(s.id, x); top(s.file_id, x); }
  }
  const pRank = (s) => (pageFit.get(s.id) || NONE).rank, fRank = (f) => (best.get(f.file.id) || NONE).rank;
  const at = (id) => (by === 'recent' && opened[id]) || 0;
  // sort 是稳定的：都相同时保持检索给出的顺序（文件名 → 标签 → 内容）
  const files = [...result.files].sort(cmp((f) => at(f.file.id), fRank));
  const pages = Object.fromEntries(Object.entries(result.slides).map(([k, l]) => [k, [...(l || [])].sort(cmp((s) => at(s.file_id), pRank, (s) => s.score))]));
  return { files, pages, all: lists.flat().sort(cmp(pRank, (s) => s.score)), total, fit: (s) => (multi && pageFit.get(s.id)) || null, fileFit: (id) => (multi && best.get(id)) || null };
}
