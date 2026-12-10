// 应用语言：界面文字运行时翻译层。
// 源码中的中文界面文字保持不变；当设置为其他语言时，通过 MutationObserver 将页面上的
// 文本节点与 placeholder / title / aria-label 属性按词典替换，并记住原文，切回中文即恢复。
// 词典：dict.psv（每行：中文|English|Türkçe|Deutsch|Français|Español）。
// 不翻译：输入框内容、代码、用户/采集内容区（[data-no-i18n]、.md-body、pre、code）。
import raw from './dict.psv?raw';

export type Lang = 'zh' | 'en' | 'tr' | 'de' | 'fr' | 'es';
export const LANGS: { id: Lang; label: string }[] = [
  { id: 'zh', label: '中文' }, { id: 'en', label: 'English' }, { id: 'tr', label: 'Türkçe' },
  { id: 'de', label: 'Deutsch' }, { id: 'fr', label: 'Français' }, { id: 'es', label: 'Español' },
];
const COL: Record<Exclude<Lang, 'zh'>, number> = { en: 1, tr: 2, de: 3, fr: 4, es: 5 };

const DICT = new Map<string, string[]>();
for (const line of raw.split(/\r?\n/)) {
  const parts = line.split('|');
  if (parts.length === 6 && parts[0] && !DICT.has(parts[0].trim())) DICT.set(parts[0].trim(), parts.map((p) => p.trim()));
}

// 带数字的短语（React 会把模板拆成多个文本节点，所以也按片段匹配）
const PATTERNS: [RegExp, Record<Exclude<Lang, 'zh'>, string>][] = [
  [/^(\d+) 分钟前$/, { en: '$1 min ago', tr: '$1 dk önce', de: 'vor $1 Min.', fr: 'il y a $1 min', es: 'hace $1 min' }],
  [/^(\d+) 小时前$/, { en: '$1 h ago', tr: '$1 sa önce', de: 'vor $1 Std.', fr: 'il y a $1 h', es: 'hace $1 h' }],
  [/^(\d+) 天前$/, { en: '$1 days ago', tr: '$1 gün önce', de: 'vor $1 Tagen', fr: 'il y a $1 j', es: 'hace $1 días' }],
  [/^(\d+) 条新资料$/, { en: '$1 new items', tr: '$1 yeni öğe', de: '$1 neue Einträge', fr: '$1 nouveaux éléments', es: '$1 elementos nuevos' }],
  [/^(\d+) 条$/, { en: '$1 items', tr: '$1 öğe', de: '$1 Einträge', fr: '$1 éléments', es: '$1 elementos' }],
  [/^(\d+) 词 · (\d+)\/(\d+) 源 · 检查 (.+)$/, { en: '$1 terms · $2/$3 sources · checked $4', tr: '$1 terim · $2/$3 kaynak · kontrol $4', de: '$1 Begriffe · $2/$3 Quellen · geprüft $4', fr: '$1 termes · $2/$3 sources · vérifié $4', es: '$1 términos · $2/$3 fuentes · comprobado $4' }],
];

const CJK = /[㐀-鿿]/;
const LEAD = /^[^\p{L}\p{N}]*/u;            // emoji / 符号 / 空白前缀
const TRAIL = /(\s*(?:[（(]\s*[\d,]+\s*[)）]|\d+|[▾…›→:：]))*\s*$/u; // 计数、箭头、冒号等后缀
const cache = new Map<string, string | null>();

/** 翻译一段界面文字；找不到时返回 null（保留原文）。 */
export function tr(text: string, lang: Lang = current): string | null {
  if (lang === 'zh' || !CJK.test(text)) return null;
  const key = lang + '\u0000' + text;
  if (cache.has(key)) return cache.get(key)!;
  let out: string | null = null;
  const tt = text.trim();
  for (const [re, tpl] of PATTERNS) if (re.test(tt)) { out = text.replace(tt, tt.replace(re, tpl[lang])); out = out.replace(/(从未|刚刚|\d+ (?:分钟前|小时前|天前))$/, (m) => tr(m, lang) ?? m); break; }
  const exact = out ? null : DICT.get(tt);
  if (exact) out = text.replace(tt, exact[COL[lang]]);
  else if (!out) {
    const lead = text.match(LEAD)?.[0] || '';
    const rest = text.slice(lead.length);
    const trail = rest.match(TRAIL)?.[0] || '';
    const core = rest.slice(0, rest.length - trail.length).trim();
    const hit = core && DICT.get(core);
    if (hit) out = lead + rest.slice(0, rest.length - trail.length).replace(core, hit[COL[lang]]) + trail;
  }
  if (cache.size > 5000) cache.clear();
  cache.set(key, out);
  return out;
}

/** 供代码直接使用：t('取消') → 当前语言的文字（无翻译时原样返回）。 */
export const t = (zh: string) => tr(zh) ?? zh;

let current: Lang = 'zh';
const textOrig = new WeakMap<Text, { orig: string; out: string }>();
const attrOrig = new WeakMap<Element, Record<string, { orig: string; out: string }>>();
const ATTRS = ['placeholder', 'title', 'aria-label'];
const SKIP = 'script,style,textarea,input,pre,code,[contenteditable="true"],[data-no-i18n],.md-body';

function skipped(el: Element | null) { return !!el && !!el.closest(SKIP); }

function doText(n: Text) {
  const rec = textOrig.get(n);
  const data = n.data;
  if (rec && data === rec.out) { if (current === 'zh') n.data = rec.orig; else { const o = tr(rec.orig); if (o && o !== data) { n.data = o; rec.out = o; } } return; }
  // 新文字（或被 React 更新过）：以当前内容为原文
  if (current === 'zh' || !CJK.test(data) || skipped(n.parentElement)) { if (rec) textOrig.delete(n); return; }
  const o = tr(data);
  if (o && o !== data) { textOrig.set(n, { orig: data, out: o }); n.data = o; }
}

function doAttrs(el: Element) {
  if (skipped(el.parentElement) && el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') return;
  let recs = attrOrig.get(el);
  for (const a of ATTRS) {
    const v = el.getAttribute(a); if (v == null) continue;
    const rec = recs?.[a];
    let orig = v;
    if (rec && v === rec.out) orig = rec.orig;
    if (current === 'zh') { if (rec && v === rec.out) el.setAttribute(a, rec.orig); if (recs) delete recs[a]; continue; }
    const o = tr(orig);
    if (o && o !== v) { if (!recs) attrOrig.set(el, (recs = {})); recs[a] = { orig, out: o }; el.setAttribute(a, o); }
  }
}

function walk(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) { doText(root as Text); return; }
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const el = root as Element;
  if (el.matches('script,style')) return;
  doAttrs(el);
  el.querySelectorAll('[placeholder],[title],[aria-label]').forEach(doAttrs);
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) doText(n as Text);
}

let observer: MutationObserver | null = null;
let titleOrig = '';

/** 设置界面语言并（重新）翻译整个页面。 */
export function applyLang(lang: Lang) {
  if (!LANGS.some((l) => l.id === lang)) lang = 'zh';
  const changed = lang !== current;
  current = lang;
  document.documentElement.lang = { zh: 'zh-CN', en: 'en', tr: 'tr', de: 'de', fr: 'fr', es: 'es' }[lang];
  if (!titleOrig) titleOrig = document.title;
  document.title = lang === 'zh' ? titleOrig : (tr(titleOrig) ?? titleOrig);
  if (!observer) {
    observer = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === 'characterData') doText(m.target as Text);
        else if (m.type === 'attributes') doAttrs(m.target as Element);
        else m.addedNodes.forEach(walk);
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }
  if (changed || lang !== 'zh') walk(document.body);
  window.dispatchEvent(new CustomEvent('nm-lang', { detail: lang }));
}

export const currentLang = () => current;
