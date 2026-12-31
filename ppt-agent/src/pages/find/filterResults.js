// 搜索结果的多选过滤：原文语言、底色。只在界面上过滤已有结果，勾选立即生效，不重新搜索
export const FILTERS = [
  { key: 'langs', label: '原文', options: [['zh', '中文'], ['en', '英文']] },
  { key: 'themes', label: '底色', options: [['light', '白底'], ['dark', '黑底']] },
];

/** 一组里全不选或全选都是不限 */
const picked = (f, key) => { const v = (f && f[key]) || []; const all = FILTERS.find((x) => x.key === key).options.length; return v.length && v.length < all ? v : null; };
export const filtering = (f) => FILTERS.some((x) => picked(f, x.key));

/**
 * 文字以哪种语言为主：一个英文单词约等于 1.7 个汉字。中文页里夹着英文术语、缩写仍算中文；
 * 两种语言篇幅相当的（中英对照页）两边都算。没有文字时返回空数组
 */
export function langsOf(text) {
  const t = String(text || '');
  const zh = (t.match(/[㐀-鿿]/g) || []).length / 1.7, en = (t.match(/[A-Za-z]{2,}/g) || []).length;
  if (!zh && !en) return [];
  const share = zh / (zh + en);
  return [...(share >= 0.35 ? ['zh'] : []), ...(share <= 0.5 ? ['en'] : [])];
}

/** 文件的主要语言由主进程给出（mainLang）；以前保存的结果没有，按解析时的判断 */
const fileLangs = ({ file, mainLang }) => (mainLang ? [mainLang] : { zh: ['zh'], en: ['en'], mixed: ['zh', 'en'] }[file.lang] || []);

/** 返回与 result 结构相同的对象，只留下符合条件的页面、文件与总结；“命中 N 页”按留下的页面重新统计 */
export function filterResults(result, f) {
  if (!result || !filtering(f)) return result;
  const langs = picked(f, 'langs'), themes = picked(f, 'themes');
  const byId = new Map(result.files.map((x) => [x.file.id, x]));
  const langOk = (l) => !langs || l.some((x) => langs.includes(x));
  // 只看页面上的文字，不看讲解词；只有图片的页面按所在文件的语言
  const pageOk = (s) => {
    if (themes && !themes.includes(s.theme === 'dark' ? 'dark' : 'light')) return false;
    if (!langs) return true;
    const l = langsOf(`${s.title || ''}\n${s.text || ''}`);
    return langOk(l.length ? l : fileLangs(byId.get(s.file_id) || { file: {} }));
  };
  const slides = {}, hits = new Map(), had = new Set();
  for (const [k, list] of Object.entries(result.slides)) {
    slides[k] = (list || []).filter((s) => { had.add(s.file_id); if (!pageOk(s)) return false; hits.set(s.file_id, (hits.get(s.file_id) || 0) + 1); return true; });
  }
  // 有命中页的文件看命中页；只有文件名、标签或总结命中的，看文件本身
  const fileOk = (x) => { const file = x.file; return (had.has(file.id) ? hits.has(file.id) : langOk(fileLangs(x)) && (!themes || file.theme === 'mixed' || themes.includes(file.theme))); };
  const files = result.files.filter(fileOk).map((x) => ({ ...x, hits: hits.get(x.file.id) || 0 }));
  const keep = new Set(files.map((x) => x.file.id));
  return { ...result, slides, files, summaries: (result.summaries || []).filter((h) => keep.has(h.file_id)) };
}
