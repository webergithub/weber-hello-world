/* D01 开场: Mochi on her cloud, a way to play on each side of her. */
import * as THREE from 'three';
import { island, blob, blend, ball, egg, pill, box, soften, Spring } from './props.js';
import { plush, felt } from './fur.js';
import { UI } from './ui.js';
import { Sound } from './sound.js';
import { Voice } from './voice.js';

const T = window.TenUp;
export class Opening {
  constructor(W) {
    this.W = W; this.isOpening = true; this.code = ['D01', '开场', 'Opening']; const g = this.group = new THREE.Group(); W.scene.add(g);
    this.f = 0; this.row = 0; this.opt = { camera: true, voice: true };
    this.isle = island(0, '#f2b8c6'); this.isle.scale.set(0.62, 0.7, 0.62); this.isle.position.set(0, 0, 0); g.add(this.isle);
    /* interactive: a plush hand on a puff · watch: a plush sofa on a puff */
    const hand = plush(blob('hand', blend(0.1, egg(0, 0.1, 0, 0.36, 0.38, 0.17), pill(-0.26, 0.3, 0, -0.36, 0.72, 0, 0.1), pill(-0.09, 0.4, 0, -0.12, 0.88, 0, 0.105), pill(0.09, 0.4, 0, 0.12, 0.88, 0, 0.105), pill(0.25, 0.3, 0, 0.35, 0.7, 0, 0.1), pill(-0.3, 0.02, 0, -0.56, 0.24, 0, 0.1)), [-0.8, -0.4, -0.3, 0.6, 1.1, 0.3], 0.05), { color: '#f3cf86', len: 0.06 });
    const sofa = new THREE.Group(), blue = '#a9c9dd', s1 = plush(blob('sofa', blend(0.12, box(0, 0.2, 0, 0.72, 0.2, 0.34, 0.12), box(0, 0.55, -0.26, 0.74, 0.4, 0.16, 0.13), box(-0.74, 0.36, 0, 0.17, 0.3, 0.38, 0.14), box(0.74, 0.36, 0, 0.17, 0.3, 0.38, 0.14)), [-1.1, -0.1, -0.6, 1.1, 1.1, 0.6], 0.06), { color: blue, len: 0.06 });
    const c = new THREE.Mesh(soften(0.22, 0.2, 0.09, 0.09), felt('#f2b8c6')); c.position.set(-0.32, 0.6, 0.06); c.rotation.set(-0.3, 0.2, 0.3); c.castShadow = true; sofa.add(s1, c);
    this.things = [hand, sofa].map((m, i) => { const h = new THREE.Group(), base = island(i + 1, ['#f3d9a0', '#b9d3e4'][i]); base.scale.setScalar(0.27); h.add(base); m.position.y = i ? 0.06 : 0.42; h.add(m); h.toy = m; h.s = new Spring(0, 130, 9); h.position.set(i ? 3.15 : -3.15, 0.2, 0.6); g.add(h); return h; });
    hand.skin.userData.mode = 0; s1.skin.userData.mode = 1; this.hots = [hand.skin, s1.skin];
  }
  words0() { const n = this.W.name; UI.say(n.zh + '，十岁生日快乐！', 'Happy 10th Birthday, ' + n.en + '!', { hero: true }); }
  enter() {
    const W = this.W, m = W.mochi; W.dad.root.visible = W.mom.root.visible = false; m.root.visible = true; m.root.position.set(0, 0.02, 0.4); m.root.rotation.set(0, 0, 0); m.root.scale.setScalar(1.08); m.busy = false; m.hugS.to = 0; m.dance = 0;
    this.words0(); this.draw(); this.look(); m.hi(2.2); this.t0 = W.t;
  }
  look() { const W = this.W, p = new THREE.Vector3(0, 1.7, 9.2), l = new THREE.Vector3(0, 1.35, 0); if (W.ready) W.fly(p, l, 2.6, 4); else W.view(p, l); }
  draw() {
    const o = this.opt, r = this.row, tog = (k, i, ico, zh, en) => `<button type="button" class="tog${o[k] ? ' yes' : ''}${r === i ? ' on' : ''}" data-act="tog" data-v="${k}" aria-pressed="${o[k]}">${ico}<span>${UI.bi(zh + (o[k] ? '：开' : '：关'), en + (o[k] ? ': on' : ': off'))}</span></button>`;
    UI.stage(`<div class="modes"><button type="button" class="mode${r === 0 && this.f === 0 ? ' on' : ''}" data-act="mode" data-v="0">${UI.bi('一起玩', 'Play')}</button><button type="button" class="mode${r === 0 && this.f === 1 ? ' on' : ''}" data-act="mode" data-v="1">${UI.bi('靠着看', 'Just watch')}</button></div>
      <div class="togs">${tog('camera', 1, T.icon('camera'), '摄像头', 'Camera')}${Voice.canMic() ? tog('voice', 2, UI.mic, '开口说', 'Voice') : ''}</div>
      ${window.TENUP3D_DEMO ? "" : `<a class="mgr" href="manage.html">${UI.bi('整理照片', 'Photos')}</a>`}<div class="fine"><div class="note">${UI.bi('画面只在这台设备上看，不上传。' + (Voice.canWords() && (window.TENUP_3D || {}).voice === 'auto' ? '听懂字词可能用到浏览器的联网语音服务。' : ''), 'Camera stays on this device.' + (Voice.canWords() && (window.TENUP_3D || {}).voice === 'auto' ? ' Words may use the browser’s online speech service.' : ''))}</div></div>`);
  }
  hints() { return []; }
  start(i) { this.f = i; Sound.wake(); Sound.chord(60); this.things[i].s.kick(7); this.W.mochi.happy(0.8); this.draw(); this.W.startGame(i ? 'watch' : 'interactive', this.opt); }
  act(a, v) {
    const rows = Voice.canMic() ? 3 : 2;
    if (a === 'mode') { this.start(+v); return true; }
    if (a === 'tog') { this.opt[v] = !this.opt[v]; Sound.boop(); this.draw(); return true; }
    if (a === 'left' || a === 'right') { this.row = 0; this.f = a === 'right' ? 1 : 0; this.things[this.f].s.kick(5); Sound.pluck(this.f * 2 + 2); }
    else if (a === 'down') { this.row = (this.row + 1) % rows; Sound.pluck(1); } else if (a === 'up') { this.row = (this.row + rows - 1) % rows; Sound.pluck(3); }
    else if (a === 'ok') { if (this.row === 0) { this.start(this.f); return true; } const k = this.row === 1 ? 'camera' : 'voice'; this.opt[k] = !this.opt[k]; Sound.boop(); }
    this.draw(); return true;
  }
  hot() { return this.hots; }
  tap(h) { if (h && h.object.userData.mode != null) this.start(h.object.userData.mode); }
  drag() { return true; }
  step(dt, t) {
    const m = this.W.mochi; this.things.forEach((h, i) => { const on = this.row === 0 && i === this.f; h.s.to = on ? 0.35 : 0; const v = h.s.step(dt); h.position.y = 0.2 + v + Math.sin(t * 1.3 + i * 2) * 0.05; h.toy.rotation.y = Math.sin(t * 1.2 + i) * 0.18 + (on ? Math.sin(t * 3) * 0.16 : 0); h.scale.setScalar(1 + v * 0.35); });
    if (this.W.handOn <= 0) { m.busy = true; const q = this.things[this.f].position; m.look.set(q.x * 0.7, 1.8, 5); } else m.busy = false;
    if (t - this.t0 > 9) { this.t0 = t; m.hi(1.6); Sound.squeak(); }
  }
  leave() { this.W.mochi.busy = false; }
}
