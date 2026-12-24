'use strict';
// 读写 Office 文件（OOXML）的公共小函数（v261224 合并）：部件路径、关系文件、XML 转义、DOM 遍历。
const { posix } = require('path');

const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
/** 已经压缩过的媒体：放进新文件时直接存放，不再压缩 */
const BINARY_STORE = /\.(mp4|m4v|mov|wmv|avi|mkv|webm|mp3|wav|m4a|wma|png|jpe?g|gif|emf|wmf|tiff?)$/i;

// ---------- 部件路径 ----------
/** 部件的关系文件：ppt/slides/slide1.xml → ppt/slides/_rels/slide1.xml.rels */
const relsPathOf = (part) => posix.join(posix.dirname(part), '_rels', posix.basename(part) + '.rels');
/** 关系里的 Target → 包内绝对路径 */
const resolveTarget = (part, target) => (target.startsWith('/') ? target.slice(1) : posix.normalize(posix.join(posix.dirname(part), target)));
/** 包内绝对路径 → 关系里的相对 Target */
const relTarget = (from, to) => posix.relative(posix.dirname(from), to);

// ---------- XML 文字 ----------
const escXml = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unescXml = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');

/** 关系列表 [{ id, type, target, external }] → .rels 文件内容 */
const relsXml = (list) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map((r) => `<Relationship Id="${escXml(r.id)}" Type="${escXml(r.type)}" Target="${escXml(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`;

// ---------- DOM（@xmldom/xmldom）----------
/** 直接子元素；给 name 时只要这个标签 */
const kids = (el, name) => { const out = []; for (let c = el && el.firstChild; c; c = c.nextSibling) if (c.nodeType === 1 && (!name || c.nodeName === name)) out.push(c); return out; };
/** 所有后代中的这个标签 */
const all = (el, name) => Array.from(el.getElementsByTagName(name));
/** 数字属性，没有时返回 d */
const num = (el, a, d = null) => (el && el.hasAttribute(a) && el.getAttribute(a) !== '' ? Number(el.getAttribute(a)) : d);

module.exports = { NS_A, NS_P, NS_R, NS_C, BINARY_STORE, relsPathOf, resolveTarget, relTarget, escXml, unescXml, relsXml, kids, all, num };
