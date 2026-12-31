'use strict';
// 一页幻灯片的“排版清单”与修改（v4.4，AI 校验字体和排版使用）：
//   describe(page) → 给大模型看的清单：每个对象的位置（磅）、文字、字体、字号、对齐，以及程序量出来的问题；
//   apply(page, edits) → 把大模型给的修改写回 XML。只改位置 / 字体 / 字号 / 加粗 / 对齐 / 行距，不改文字、图片内容和颜色；
//   写回后逐项核对：放不下的缩小字号，撞到别的对象或超出页面的退回原位，保证新版不会比原来更乱。
const { XMLSerializer, DOMParser } = require('@xmldom/xmldom');
const { kids, all, num, NS_A } = require('../base/ooxml');
const { tidy } = require('../base/util');
const { applyRun, phOf, TITLE_PH, FOOT_PH, drawn } = require('./fontunify');
const L = require('./pptlayout');

const EMU = 12700;
const r1 = (n) => Math.round(n * 10) / 10;
const KIND = { 'p:sp': '形状', 'p:pic': '图片', 'p:graphicFrame': '图表', 'p:grpSp': '组合' };
const PH_NAME = { title: '标题', ctrTitle: '标题', subTitle: '副标题', body: '正文', obj: '正文' };
const NV = { 'p:sp': 'p:nvSpPr', 'p:pic': 'p:nvPicPr', 'p:graphicFrame': 'p:nvGraphicFramePr', 'p:grpSp': 'p:nvGrpSpPr' };
const groupOf = (el) => { let g = null; for (let p = el.parentNode; p; p = p.parentNode) if (p.nodeName === 'p:grpSp') g = p; return g; };
const inFallback = (el) => { for (let p = el.parentNode; p; p = p.parentNode) if (p.nodeName === 'mc:Fallback') return true; return false; };
const spPrOf = (el) => kids(el, el.nodeName === 'p:grpSp' ? 'p:grpSpPr' : 'p:spPr')[0];
const xfrmOf = (el) => (el.nodeName === 'p:graphicFrame' ? kids(el, 'p:xfrm')[0] : spPrOf(el) && kids(spPrOf(el), 'a:xfrm')[0]);
const textOf = (doc) => all(doc, 'a:t').map((t) => t.textContent).join('\u0001');

class Page {
  /** chain = Deck.chain(part)（版式 / 母版，用来取继承的位置与字号） */
  constructor(xml, chain) {
    this.doc = new DOMParser().parseFromString(xml, 'text/xml');
    const s = all(chain.pres, 'p:sldSz')[0];
    this.size = { w: num(s, 'cx', 12192000), h: num(s, 'cy', 6858000) };
    this.ctx = new L.Ctx(chain);
    this.text = textOf(this.doc);
    this.els = []; let n = 0;
    const linked = new Set([...all(this.doc, 'a:stCxn'), ...all(this.doc, 'a:endCxn')].map((x) => x.getAttribute('id')));
    for (const el of all(this.doc, '*')) {
      if (!KIND[el.nodeName] || inFallback(el)) continue;
      const g = groupOf(el);
      if (g && el.nodeName !== 'p:sp') continue; // 组合里只列出文字，位置随组合整体移动
      const ph = el.nodeName === 'p:sp' ? phOf(el) : null; const pt = ph ? ph.getAttribute('type') || 'body' : '';
      if (FOOT_PH.has(pt)) continue;
      const tb = el.nodeName === 'p:sp' ? kids(el, 'p:txBody')[0] : null;
      const has = !!tb && all(tb, 'a:t').some((t) => t.textContent.trim());
      if (ph && !has && el.nodeName === 'p:sp') continue; // 空占位符放映时看不见
      if (g && !has) continue;
      const nv = kids(el, NV[el.nodeName])[0]; const id = nv && kids(nv, 'p:cNvPr')[0] && kids(nv, 'p:cNvPr')[0].getAttribute('id');
      const x = xfrmOf(el);
      this.els.push({ id: `e${++n}`, el, ph: pt, tb: has ? tb : null, tbl: all(el, 'a:tbl')[0] || null, group: g, lock: !!g || linked.has(id) || !!(x && num(x, 'rot', 0)) });
    }
    for (const e of this.els) if (e.group) e.gid = (this.els.find((x) => x.el === e.group) || {}).id;
    this.first = new Map(this.els.map((e) => [e.id, this.box(e)]));
    this.base = this.blocks(true);
  }
  /** 页面坐标（磅） */
  box(e) {
    let r;
    if (e.el.nodeName === 'p:sp') r = L.rectOf(this.ctx, e.el);
    else { const x = xfrmOf(e.el); const o = x && kids(x, 'a:off')[0], s = x && kids(x, 'a:ext')[0]; r = s && { x: num(o, 'x', 0), y: num(o, 'y', 0), w: num(s, 'cx', 0), h: num(s, 'cy', 0) }; }
    if (!r) return null;
    const p = L.toPage(e.el, r);
    return { x: p.x / EMU, y: p.y / EMU, w: p.w / EMU, h: p.h / EMU };
  }
  /** 排版估算用的文字块，按对象编号；asBase = 只留原稿的占用 */
  blocks(asBase = false) {
    const out = new Map();
    for (const b of L.blocksOf(this.doc, this.ctx, this.size, 'slide')) {
      const node = b.sp || (() => { let f = all(this.doc, 'a:tbl')[Number(b.key.slice(1))]; while (f && f.nodeName !== 'p:graphicFrame') f = f.parentNode; return f; })();
      const e = this.els.find((x) => x.el === node); if (e) out.set(e.id, asBase ? L.baseOf(b) : b);
    }
    return out;
  }
  kind(e) { return PH_NAME[e.ph] || (e.tbl ? '表格' : e.el.nodeName === 'p:graphicFrame' ? '图表 / SmartArt' : e.el.nodeName === 'p:sp' ? (e.tb && !drawn(e.el) ? '文本框' : '形状') : KIND[e.el.nodeName]); }
  paras(e, b) {
    if (!b || b.rows) return [];
    return b.paras.map((p, i) => ({ p, i })).filter((x) => x.p.text).map(({ p, i }) => {
      const run = [...kids(p.p, 'a:r'), ...kids(p.p, 'a:fld')].filter((r) => ((kids(r, 'a:t')[0] || {}).textContent || '').trim()).sort((a, c) => (kids(c, 'a:t')[0].textContent.length) - (kids(a, 'a:t')[0].textContent.length))[0];
      const pr = run && kids(run, 'a:rPr')[0]; const face = (t) => { const f = pr && kids(pr, t)[0]; const v = f && f.getAttribute('typeface'); return v && !v.startsWith('+') ? v : ''; };
      const pPr = kids(p.p, 'a:pPr')[0];
      return { i, text: p.text, size: r1(mainOf(p)), bold: p.segs.some((s) => s.b), ea: face('a:ea'), latin: face('a:latin'), align: (pPr && pPr.getAttribute('algn')) || '', line: Math.round(p.pct * 100) };
    });
  }

  // ---------- 程序能量出来的问题 ----------
  problems() {
    const out = []; const bl = this.blocks(); const W = this.size.w / EMU, H = this.size.h / EMU;
    const add = (id, kind, what) => out.push({ id, kind, what });
    for (const [id, b] of bl) { const c = L.check(b, {}); if (c) add(id, '放不下', c.need && c.have ? `${c.why}（需要约 ${Math.round(c.need)} 磅，只有 ${Math.round(c.have)} 磅）` : c.why); }
    const top = this.els.filter((e) => !e.group).map((e) => ({ e, r: this.box(e) })).filter((x) => x.r && x.r.w && x.r.h);
    for (const { e, r } of top) if (e.tb || e.tbl) { const over = Math.max(-r.x, -r.y, r.x + r.w - W, r.y + r.h - H); if (over > 1) add(e.id, '超出页面', `超出页面边缘 ${Math.round(over)} 磅`); }
    const txt = top.filter((x) => x.e.tb || x.e.tbl);
    for (let i = 0; i < txt.length; i++) for (let j = i + 1; j < txt.length; j++) { const o = overlap(this.used(txt[i], bl), this.used(txt[j], bl)); if (o > 0.12 && !contains(txt[i].r, txt[j].r) && !contains(txt[j].r, txt[i].r)) add(txt[j].e.id, '重叠', `与 ${txt[i].e.id} 的文字重叠`); }
    // 差一点没对齐：左边 / 上边只差 1.5～9 磅
    for (const [k, len, what] of [['x', 'h', '左边'], ['y', 'w', '上边']]) for (let i = 0; i < top.length; i++) for (let j = 0; j < i; j++) { const a = top[i].r, b = top[j].r, d = Math.abs(a[k] - b[k]); if (d >= 1.5 && d <= 9 && Math.abs(a[len] - b[len]) < Math.max(a[len], b[len]) * 0.35 && !contains(a, b) && !contains(b, a)) { add(top[i].e.id, '没对齐', `${what}与 ${top[j].e.id} 差 ${r1(d)} 磅`); break; } }
    const faces = new Map(), sizes = new Map();
    for (const e of this.els) for (const p of this.paras(e, bl.get(e.id))) { if (p.ea || p.latin) { const f = p.ea || p.latin; faces.set(f, (faces.get(f) || 0) + 1); } if (!TITLE_PH.has(e.ph)) sizes.set(p.size, (sizes.get(p.size) || 0) + 1); if (p.size < 9) add(e.id, '字太小', `${p.size} 磅`); }
    if (faces.size > 1) add('', '字体不统一', `本页指定了 ${faces.size} 种字体：${[...faces.keys()].join('、')}`);
    if (sizes.size > 4) add('', '字号太多', `除标题外有 ${sizes.size} 种字号：${[...sizes.keys()].sort((a, b) => b - a).join('、')}`);
    const seen = new Set();
    return out.filter((x) => { const k = `${x.id}|${x.kind}`; if (seen.has(k)) return false; seen.add(k); return true; });
  }
  /** 文字实际占用的区域（比文本框小时按文字算，避免把大空框当成重叠） */
  used({ e, r }, bl) {
    const b = bl.get(e.id); if (!b || b.rows || !e.tb || drawn(e.el)) return r;
    const m = L.total(b.paras, b.wrap === false ? 1e6 : b.w); const h = Math.min(r.h, m.h + 7.2); const pr = kids(e.tb, 'a:bodyPr')[0]; const an = (pr && pr.getAttribute('anchor')) || 't';
    return { x: r.x, w: r.w, h, y: an === 'ctr' ? r.y + (r.h - h) / 2 : an === 'b' ? r.y + r.h - h : r.y };
  }

  /** 给大模型的清单 */
  describe() {
    const bl = this.blocks();
    return { width: r1(this.size.w / EMU), height: r1(this.size.h / EMU), problems: this.problems(),
      items: this.els.map((e) => {
        const r = this.box(e), b = bl.get(e.id);
        const o = { id: e.id, type: this.kind(e), box: r ? [r1(r.x), r1(r.y), r1(r.w), r1(r.h)] : null, ...(e.lock ? { fixed: true } : {}), ...(e.gid ? { group: e.gid } : {}) };
        if (e.tb && b) { const pr = b.bps.find((x) => x.hasAttribute('anchor')); o.anchor = (pr && pr.getAttribute('anchor')) || 't'; o.need = Math.round(L.total(b.paras, b.wrap === false ? 1e6 : b.w).h); o.paras = this.paras(e, b).map((p) => ({ p: p.i, text: p.text.length > 200 ? `${p.text.slice(0, 200)}…（共 ${p.text.length} 字）` : p.text, size: p.size, ...(p.bold ? { bold: true } : {}), ...(p.ea || p.latin ? { font: [p.ea, p.latin].filter(Boolean).join(' / ') } : {}), ...(p.align ? { align: p.align } : {}), ...(p.line !== 100 ? { line: p.line } : {}) })); }
        if (e.tbl && b) { o.size = r1(sizeOfTable(b)); o.rows = b.rows.slice(0, 12).map((x) => x.cells.map((c) => c.paras.map((p) => p.text).join(' ').slice(0, 40))); }
        return o;
      }) };
  }

  // ---------- 写回 ----------
  setBox(e, n) {
    const cur = this.box(e); if (!cur) return;
    if (e.el.nodeName === 'p:pic') { const k = Math.min(n.w / cur.w, n.h / cur.h); n = { x: n.x + (n.w - cur.w * k) / 2, y: n.y + (n.h - cur.h * k) / 2, w: cur.w * k, h: cur.h * k }; } // 图片不变形
    let x = xfrmOf(e.el);
    if (!x) { const pr = spPrOf(e.el); x = this.doc.createElementNS(NS_A, 'a:xfrm'); x.appendChild(this.doc.createElementNS(NS_A, 'a:off')); x.appendChild(this.doc.createElementNS(NS_A, 'a:ext')); pr.insertBefore(x, pr.firstChild); }
    const o = kids(x, 'a:off')[0], s = kids(x, 'a:ext')[0]; const set = (el, a, v) => el.setAttribute(a, String(Math.round(v * EMU)));
    if (e.tbl) { // 表格的大小由列宽、行高决定
      const kw = n.w / cur.w, kh = n.h / cur.h;
      for (const c of all(e.tbl, 'a:gridCol')) c.setAttribute('w', String(Math.round(num(c, 'w', 0) * kw))); for (const t of kids(e.tbl, 'a:tr')) t.setAttribute('h', String(Math.round(num(t, 'h', 0) * kh)));
    }
    set(o, 'x', n.x); set(o, 'y', n.y); set(s, 'cx', n.w); set(s, 'cy', n.h);
  }
  /** spec = { size, ea, latin, bold, align, line, before } */
  setPara(p, spec) {
    const doc = this.doc;
    const runs = [...kids(p.p, 'a:r'), ...kids(p.p, 'a:fld')]; const k = spec.size ? spec.size / mainOf(p) : 1;
    const each = (pr, i) => {
      if (spec.size) { const old = i == null ? p.sz : p.segs[i] ? p.segs[i].sz : p.sz; pr.setAttribute('sz', String(Math.max(100, Math.round((old * k) * 2) * 50))); }
      if (spec.ea || spec.latin) applyRun(doc, pr, { ea: spec.ea, latin: spec.latin }, null);
      if (spec.bold != null) pr.setAttribute('b', spec.bold ? '1' : '0');
    };
    const segRuns = []; let si = 0; for (const c of kids(p.p)) { if (c.nodeName === 'a:br') { si++; continue; } if (c.nodeName !== 'a:r' && c.nodeName !== 'a:fld') continue; const t = (kids(c, 'a:t')[0] || {}).textContent || ''; segRuns.push([c, t ? si++ : null]); }
    if (runs.length && (spec.size || spec.ea || spec.latin || spec.bold != null)) {
      for (const [r, i] of segRuns) { let pr = kids(r, 'a:rPr')[0]; if (!pr) { pr = doc.createElementNS(NS_A, 'a:rPr'); r.insertBefore(pr, r.firstChild); } each(pr, i); }
      for (const b of kids(p.p, 'a:br')) { const pr = kids(b, 'a:rPr')[0]; if (pr) each(pr, null); }
      const end = kids(p.p, 'a:endParaRPr')[0]; if (end) each(end, null);
    }
    if (!spec.align && !spec.line && spec.before == null) return;
    let pPr = kids(p.p, 'a:pPr')[0]; if (!pPr) { pPr = doc.createElementNS(NS_A, 'a:pPr'); p.p.insertBefore(pPr, p.p.firstChild); }
    if (spec.align) pPr.setAttribute('algn', spec.align);
    const put = (tag, child, val, after) => { for (const x of kids(pPr, tag)) pPr.removeChild(x); const el = doc.createElementNS(NS_A, tag), c = doc.createElementNS(NS_A, child); c.setAttribute('val', String(val)); el.appendChild(c); const ref = kids(pPr).find((x) => !after.includes(x.nodeName)); if (ref) pPr.insertBefore(el, ref); else pPr.appendChild(el); };
    if (spec.line) put('a:lnSpc', 'a:spcPct', spec.line * 1000, []);
    if (spec.before != null) put('a:spcBef', 'a:spcPts', Math.round(spec.before * 100), ['a:lnSpc']);
  }
  /** 自动缩放的文本框：字号写成实际显示的大小，再去掉缩放比例，之后改字号才准 */
  freeze(e, b) {
    if (!b || b.rows || (b.fs === 1 && b.auto !== 'a:normAutofit')) return;
    if (b.fs !== 1) for (const p of b.paras) this.setPara(p, { size: mainOf(p) });
    let bp = kids(e.tb, 'a:bodyPr')[0]; if (!bp) return;
    let na = kids(bp, 'a:normAutofit')[0];
    if (!na) { if (b.fs === 1) return; na = this.doc.createElementNS(NS_A, 'a:normAutofit'); const ref = kids(bp).find((c) => !/^a:(prstTxWarp)$/.test(c.nodeName)); if (ref) bp.insertBefore(na, ref); else bp.appendChild(na); }
    na.removeAttribute('fontScale'); na.removeAttribute('lnSpcReduction');
  }

  /** 写入一批修改 → 实际做了什么 [{ id, what }]；scope = { font, layout } 只改允许的部分 */
  apply(edits, scope = { font: true, layout: true }) {
    const W = this.size.w / EMU, H = this.size.h / EMU; const before = this.snapshot(); const moved = new Map();
    for (const raw of Array.isArray(edits) ? edits : []) {
      const e = raw && this.els.find((x) => x.id === raw.id); if (!e) continue;
      const box = norm(raw.box); const cur = this.box(e);
      if (scope.layout !== false && box && cur && !e.lock) {
        let [x, y, w, h] = box; w = Math.min(Math.max(8, w), Math.max(W, cur.w)); h = Math.min(Math.max(6, h), Math.max(H, cur.h));
        x = Math.min(Math.max(Math.min(0, cur.x), x), Math.max(W - w, cur.x + cur.w - w)); y = Math.min(Math.max(Math.min(0, cur.y), y), Math.max(H - h, cur.y + cur.h - h));
        if (Math.max(Math.abs(x - cur.x), Math.abs(y - cur.y), Math.abs(w - cur.w), Math.abs(h - cur.h)) >= 0.5) { this.setBox(e, { x, y, w, h }); moved.set(e.id, cur); }
      }
      if (!e.tb && !e.tbl) continue;
      let b = this.blocks().get(e.id); if (!b) continue;
      const whole = spec(raw, scope); const per = new Map((Array.isArray(raw.paras) ? raw.paras : []).filter((p) => p && Number.isInteger(Number(p.p))).map((p) => [Number(p.p), spec(p, scope)]));
      if ((whole.size || [...per.values()].some((s) => s.size)) && !e.tbl) { this.freeze(e, b); b = this.blocks().get(e.id); }
      if (e.tbl) { const main = sizeOfTable(b); for (const r of b.rows) for (const c of r.cells) for (const p of c.paras) this.setPara(p, { ...whole, ...(whole.size ? { size: mainOf(p) * (whole.size / main) } : {}) }); } else b.paras.forEach((p, i) => { const s = { ...whole, ...(per.get(i) || {}) }; if (Object.keys(s).length) this.setPara(p, s); });
      if (scope.layout !== false && e.tb && ['t', 'ctr', 'b'].includes(raw.anchor)) { const bp = kids(e.tb, 'a:bodyPr')[0]; if (bp) bp.setAttribute('anchor', raw.anchor); }
    }
    this.settle(moved);
    if (textOf(this.doc) !== this.text) throw new Error('修改后文字内容变了，已放弃这一页的修改');
    return this.diff(before);
  }
  /** 核对：新压住别的对象的退回原位；文字放不下的缩小字号（只管改过之后变差的） */
  settle(moved) {
    const all0 = this.els.filter((e) => !e.group);
    const hit = (id, other) => overlap(other.a, other.b) > overlap(this.first.get(id), this.first.get(other.id)) + 0.03;
    for (let round = 0; round < 4 && moved.size; round++) {
      const bad = [];
      for (const id of moved.keys()) { const e = this.els.find((x) => x.id === id), a = this.box(e); for (const o of all0) { if (o.id === id) continue; const b = this.box(o); if (!b || (contains(this.first.get(o.id), this.first.get(id)) && contains(b, a, 2)) || (contains(this.first.get(id), this.first.get(o.id)) && contains(a, b, 2))) continue; if (hit(id, { id: o.id, a, b })) { bad.push(id); break; } } }
      if (!bad.length) break;
      for (const id of bad) { const e = this.els.find((x) => x.id === id); const r = moved.get(id); this.setBox(e, r); moved.delete(id); }
    }
    for (const [id, b] of this.blocks()) {
      const base = this.base.get(id) || {}; if (!L.check(b, base)) continue;
      const e = this.els.find((x) => x.id === id); this.freeze(e, b);
      const now = this.blocks().get(id); const fl = L.floorOf(now); L.applyScale(now, L.fitScale(now, base, fl) || fl);
    }
  }
  snapshot() { const bl = this.blocks(); return new Map(this.els.map((e) => [e.id, { box: this.box(e), paras: this.paras(e, bl.get(e.id)), anchor: anchorOf(e), size: e.tbl && bl.get(e.id) ? sizeOfTable(bl.get(e.id)) : 0, xml: e.tbl ? xs.serializeToString(e.tbl) : '' }])); }
  diff(before) {
    const out = [];
    for (const [id, b] of this.snapshot()) {
      const a = before.get(id); const what = []; const e = this.els.find((x) => x.id === id);
      if (a.box && b.box) {
        const mv = Math.hypot(b.box.x - a.box.x, b.box.y - a.box.y), rs = Math.max(Math.abs(b.box.w - a.box.w), Math.abs(b.box.h - a.box.h));
        if (mv >= 0.5) what.push(`移动 ${r1(mv)} 磅`); if (rs >= 0.5) what.push(`大小 ${Math.round(a.box.w)}×${Math.round(a.box.h)} → ${Math.round(b.box.w)}×${Math.round(b.box.h)}`);
      }
      const uniq = (f) => { const s = new Set(); a.paras.forEach((p, i) => { const q = b.paras[i]; const t = q && f(p, q); if (t) s.add(t); }); return [...s]; };
      what.push(...uniq((p, q) => (p.size !== q.size ? `字号 ${p.size} → ${q.size}` : '')).slice(0, 4));
      what.push(...uniq((p, q) => ((p.ea || p.latin) !== (q.ea || q.latin) ? `字体 ${p.ea || p.latin || '主题字体'} → ${q.ea || q.latin}` : '')).slice(0, 3));
      what.push(...uniq((p, q) => (p.bold !== q.bold ? (q.bold ? '加粗' : '取消加粗') : '')), ...uniq((p, q) => (p.align !== q.align ? `对齐改为${ALIGN[q.align] || q.align}` : '')), ...uniq((p, q) => (p.line !== q.line ? `行距 ${p.line}% → ${q.line}%` : '')));
      if (a.anchor !== b.anchor) what.push(`垂直对齐改为${{ t: '顶端', ctr: '居中', b: '底端' }[b.anchor]}`);
      if (a.size && a.size !== b.size) what.push(`字号 ${r1(a.size)} → ${r1(b.size)}`); else if (a.xml !== b.xml && !what.length) what.push('表格文字格式');
      if (what.length) out.push({ id, name: `${this.kind(e)}${a.paras[0] ? `「${tidy(a.paras[0].text).slice(0, 16)}」` : ''}`, what: what.join('，') });
    }
    return out;
  }
  xml() { return xs.serializeToString(this.doc); }
}
const xs = new XMLSerializer();
const ALIGN = { l: '左对齐', ctr: '居中', r: '右对齐', just: '两端对齐' };
const anchorOf = (e) => { const b = e.tb && kids(e.tb, 'a:bodyPr')[0]; return (b && b.getAttribute('anchor')) || 't'; };
const mainOf = (p) => { const m = new Map(); for (const s of p.segs) if (s.t.trim()) m.set(s.sz, (m.get(s.sz) || 0) + s.t.length); return ([...m].sort((a, b) => b[1] - a[1])[0] || [p.sz])[0]; };
const sizeOfTable = (b) => { const m = new Map(); for (const r of b.rows) for (const c of r.cells) for (const p of c.paras) if (p.text) m.set(mainOf(p), (m.get(mainOf(p)) || 0) + p.text.length); return ([...m].sort((x, y) => y[1] - x[1])[0] || [18])[0]; };
const norm = (b) => { const a = Array.isArray(b) ? b : b && typeof b === 'object' ? [b.x, b.y, b.w, b.h] : null; const n = a && a.map(Number); return n && n.length === 4 && n.every(Number.isFinite) && n[2] > 0 && n[3] > 0 ? n : null; };
const FACE = (v) => (typeof v === 'string' && /^[\p{L}\p{N} ._\-()（）]{1,40}$/u.test(v.trim()) ? v.trim() : '');
/** 大模型给的格式 → 只留认识的、范围合理的 */
function spec(x, scope) {
  const o = {}; const n = (v) => (v === '' || v == null ? NaN : Number(v));
  if (scope.font !== false) {
    if (n(x.size) >= 6 && n(x.size) <= 96) o.size = Math.round(n(x.size) * 2) / 2;
    const f = typeof x.font === 'string' ? { ea: x.font, latin: x.latin } : x.font || {}; if (FACE(f.ea)) o.ea = FACE(f.ea); if (FACE(f.latin)) o.latin = FACE(f.latin);
    if (typeof x.bold === 'boolean') o.bold = x.bold;
  }
  if (scope.layout !== false) {
    if (ALIGN[x.align]) o.align = x.align;
    if (n(x.line) >= 80 && n(x.line) <= 200) o.line = Math.round(n(x.line));
    if (n(x.before) >= 0 && n(x.before) <= 40) o.before = n(x.before);
  }
  return o;
}
/** 重叠面积占较小一个的比例 */
const overlap = (a, b) => { if (!a || !b) return 0; const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y); return w > 0 && h > 0 ? (w * h) / Math.max(1, Math.min(a.w * a.h, b.w * b.h)) : 0; };
const contains = (a, b, t = 1.5) => !!a && !!b && a.x <= b.x + t && a.y <= b.y + t && a.x + a.w >= b.x + b.w - t && a.y + a.h >= b.y + b.h - t;

module.exports = { Page };
