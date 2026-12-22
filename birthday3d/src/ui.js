/* Words and buttons on top of the world. Few of them: the picture does the talking. */
const T = () => window.TenUp;
const $ = s => document.querySelector(s);
const esc = s => T().esc(s);
const bi = (zh, en) => `<span class="zh" lang="zh-Hans">${esc(zh).replace(/\n/g, '<br>')}</span><span class="en" lang="en">${esc(en).replace(/\n/g, '<br>')}</span>`;
const FL = '<svg viewBox="0 0 24 32"><path d="M12 1c1 6 9 10 9 19a9 9 0 0 1-18 0c0-6 3-7 4-12 2 2 3 3 3 5 2-3 3-7 2-12z"/></svg>';
export const UI = { act: () => {} };
UI.init = act => {
  UI.act = act;
  $('#ui').innerHTML = `<div class="tag" id="tag" hidden></div><div class="lights" id="lights" hidden>${Array.from({ length: 10 }, (_, i) => `<span data-l="${i + 1}">${FL}</span>`).join('')}</div>
  <div class="say" id="say" aria-live="polite"></div><div class="level" id="level" aria-hidden="true"></div><div class="stage" id="stage"></div>
  <div class="talk" id="talk" hidden><span class="mic">${T().icon ? MIC : ''}<i id="lvl"></i></span><span id="talkt"></span></div>
  <div class="cues" id="cues"></div><div class="hints" id="hints"></div><div class="toast" id="toast" aria-live="polite"></div><button class="sound" id="sound" hidden data-act="sound">${bi('点一下听声音', 'Tap for sound')}</button>`;
  $('#ui').addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b) { e.stopPropagation(); act(b.dataset.act, b.dataset.v); } });
  $('#ui').addEventListener('pointerdown', e => { if (e.target.closest('[data-act]')) e.stopPropagation(); });
};
const MIC = '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round"><rect x="17" y="5" width="14" height="24" rx="7"/><path d="M10 23c0 18 28 18 28 0M24 37v7"/></svg>';
UI.mic = MIC;
UI.size = () => {
  const w = innerWidth, h = innerHeight, u = Math.min(w / 1920, h / 1080), f = (n, min) => Math.max(n * u, min).toFixed(1) + 'px', s = document.documentElement.style, tall = h > w;
  s.setProperty('--u', u + 'px'); s.setProperty('--hero', f(104, tall ? 38 : 34)); s.setProperty('--title', f(62, tall ? 26 : 21)); s.setProperty('--body', f(34, 15)); s.setProperty('--en', f(30, 13)); s.setProperty('--small', f(26, 12)); s.setProperty('--pad', f(96, 16)); s.setProperty('--padv', f(56, 12)); /* TVs may cut the outer 5% of the picture: 96 × 54 of 1920 × 1080 */
};
let sayKey = '';
/* the line for this moment; o.hero makes it large, o.sub adds one quieter line */
UI.say = (zh, en, o = {}) => {
  const k = zh + '|' + (o.sub || ''); if (k === sayKey) return; sayKey = k; const el = $('#say');
  el.className = 'say' + (o.hero ? ' is-hero' : ''); el.innerHTML = zh ? `<div class="in"><p class="t">${bi(zh, en)}</p>${o.sub ? `<p class="s">${bi(o.sub[0], o.sub[1])}</p>` : ''}</div>` : '';
};
let hintKey = '', down = { a: '', t: 0 };
/* [action, key label, zh, en, main?, [done, needed]?] */
UI.hints = list => {
  const k = JSON.stringify(list); if (k === hintKey) return; hintKey = k;
  $('#hints').innerHTML = list.map(h => `<button type="button" data-act="${h[0]}" class="hint${h[4] ? ' is-main' : ''}"><kbd>${h[1]}</kbd><span>${bi(h[2], h[3])}</span>${h[5] ? `<i class="pips" aria-hidden="true">${Array.from({ length: h[5][1] }, (_, i) => `<b class="${i < h[5][0] ? 'on' : ''}"></b>`).join('')}</i>` : ''}</button>`).join('');
  if (Date.now() - down.t < 250) UI.press(down.a);
};
/* a key on the remote answers on screen too: the button it stands for goes down for a moment */
UI.press = a => { if (Date.now() - down.t > 250 || down.a !== a) down = { a, t: Date.now() }; const b = $(`.hint[data-act="${a}"]`); if (!b) return; b.classList.remove('down'); void b.offsetWidth; b.classList.add('down'); };
/* nobody has done anything for a while: the next button waves */
UI.nudge = on => $('#hints').classList.toggle('wake', !!on);
let cueKey = '';
UI.cues = list => {
  const k = JSON.stringify(list); if (k === cueKey) return; cueKey = k;
  $('#cues').innerHTML = list.map(c => `<button type="button" class="cue" data-act="cue" data-v="${c[0]}" data-cue="${c[0]}"><span class="ico">${T().icon(c[0])}</span><span>${bi(c[1], c[2])}</span></button>`).join('');
};
UI.cueProgress = (id, p) => { const b = $(`[data-cue="${id}"]`); if (b) b.style.setProperty('--p', Math.round(p)); };
UI.lights = (set, on) => { const l = $('#lights'); l.hidden = !on; l.querySelectorAll('span').forEach(s => s.classList.toggle('on', set.has(+s.dataset.l))); };
let lt; UI.level = (zh, en, sub) => { const l = $('#level'); clearTimeout(lt); l.innerHTML = `<div>${bi(zh, en)}${sub ? `<p>${bi(sub[0], sub[1])}</p>` : ''}</div>`; l.classList.remove('go'); void l.offsetWidth; l.classList.add('go'); lt = setTimeout(() => { l.innerHTML = ''; l.classList.remove('go'); }, 2300); };
let tt; UI.toast = (zh, en) => { const t = $('#toast'); clearTimeout(tt); t.innerHTML = bi(zh, en); t.classList.add('on'); tt = setTimeout(() => t.classList.remove('on'), 2200); };
UI.talk = p => { const t = $('#talk'); t.hidden = !p; if (p) { const h = bi(p[0], p[1]), e = $('#talkt'); if (e.innerHTML !== h) e.innerHTML = h; } };
UI.meter = v => { const l = $('#lvl'); if (l) l.style.transform = `scale(${(1 + v * 1.1).toFixed(2)})`; };
UI.stage = html => { const s = $('#stage'); if (s.innerHTML !== html) s.innerHTML = html; };
UI.tag = (code, zh, en) => { const t = $('#tag'); t.hidden = !T().labels; t.innerHTML = `<b>${code}</b>${bi(zh, en)}`; };
UI.sound = on => { $('#sound').hidden = !on; };
UI.bi = bi; UI.esc = esc; UI.$ = $;
