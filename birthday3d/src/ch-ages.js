/* D05 一样大: three stacks of cushions. Every touch slips one more under all three — Mom had one before anyone started. */
import * as THREE from 'three';
import { island, garden, soften, digits, PAL, Spring } from './props.js';
import { plush } from './fur.js';
import { clamp } from './sdf.js';
import { UI } from './ui.js';
import { Sound } from './sound.js';

const AT = new THREE.Vector3(8, 27, -236), H = 0.32, V = (x, y, z) => new THREE.Vector3(x, y, z), CN = ['零', '一', '两', '三', '四', '五', '六', '七', '八', '九', '十', '十一'];
export class Ages {
  constructor(W) {
    this.W = W; this.code = ['D05', '一样大', 'The same age']; const g = this.group = new THREE.Group(); g.position.copy(AT); W.scene.add(g); this.isle = island(2, '#d5c7e8'); this.isle.scale.set(1.25, 1, 1); g.add(this.isle, garden(3, 4.5));
    const geo = soften(0.98, 0.17, 0.78, 0.15); this.cols = [-3.1, 0, 3.1].map((x, k) => ({ x, k, on: 0, s: new Spring(0, 120, 11), c: Array.from({ length: k === 2 ? 11 : 10 }, (_, i) => {
      const m = plush(geo, { color: k === 2 && i === 0 ? '#f5a3b6' : PAL[(i + (k === 2 ? 4 : 0)) % 5], len: 0.045, density: 16 }), l = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.3), new THREE.MeshBasicMaterial({ map: num(k === 2 && i === 0 ? '♥' : k === 2 ? i + 1 : i + 1), transparent: true })); l.position.z = 0.84; m.add(l); m.visible = false; m.z = new Spring(0, 160, 10); g.add(m); return m; }) }));
    this.tops = [10, 10, 11].map((n, i) => { const d = digits(n, ['#a9c4de', '#f29fb5', '#f3cf9a'][i], 1.35); d.z = new Spring(0, 90, 7); d.visible = false; g.add(d); return d; }); this.hots = [].concat(...this.cols.map(c => c.c.map(m => m.skin)));
  }
  enter(back) {
    const W = this.W; this.n = back ? 10 : 0; this.more = 0; W.family.forEach(b => { b.root.visible = true; b.busy = false; b.root.rotation.set(0, 0, 0); b.hugS.to = 0; }); W.dad.root.scale.setScalar(1.12); W.mom.root.scale.setScalar(1.05); W.mochi.root.scale.setScalar(1.0);
    this.cols.forEach(c => { c.on = c.k === 2 ? this.n + 1 : this.n; c.c.forEach((m, i) => { m.visible = i < c.on; m.z.set(i < c.on ? 1 : 0); }); c.s.set(c.on * H); }); this.tops.forEach(d => { d.visible = false; d.z.set(0); }); if (back) this.done(); this.text(); const [p, l] = this.pose(); W.fly(p, l, 2.8, 3); this.step(0, W.t);
  }
  pose() { const h = this.n * H, d = 10.6 + h * 1.35; return [AT.clone().add(V(0, 2.2 + h * 0.72, d)), AT.clone().add(V(0, 1.85 + h * 0.86, 0))]; }
  text() {
    const n = this.n; if (n === 0) UI.say('你还没来的时候……', 'Before you came…', { sub: ['妈妈的肚子里，已经有你了', 'you were already in Mom’s tummy'] }); else if (n === 1) UI.say('你一岁，爸爸也刚当了一岁的爸爸', 'You are one — and Dad has been a dad for one year');
    else if (n < 10) UI.say(`你${CN[n]}岁，爸爸${CN[n]}岁，妈妈${CN[n + 1]}岁`, `You are ${n}, Dad is ${n}, Mom is ${n + 1}`); else UI.say('你十岁，爸爸也十岁，妈妈十一岁', 'You are 10. Dad is 10 too. Mom is 11.', { sub: ['因为你先在妈妈肚子里，住了十个月', 'because first you lived in Mom’s tummy for ten months'] });
  }
  grow() {
    if (this.n >= 10) { this.W.family.forEach(b => b.happy(0.6)); this.tops.forEach(d => d.z.kick(3)); Sound.chord(65); return; } this.n++; this.cols.forEach(c => { const m = c.c[c.on++]; m.visible = true; m.z.set(0.05); m.z.to = 1; c.s.to = c.on * H; c.s.kick(1.4); }); const n = this.n; [0, 4, 7].forEach((k, i) => Sound.bell(55 + n * 1 + k + (n > 5 ? 5 : 0), 0.18, i * 0.03)); Sound.boop(); this.W.family.forEach(b => { b.sq.kick(2.4); b.earS.kick(-3); });
    if (n === 10) this.done(); this.text(); const [p, l] = this.pose(); this.W.view(p, l, 2.6);
  }
  done() { const W = this.W; setTimeout(() => { if (W.ch !== this) return; this.tops.forEach((d, i) => { d.visible = true; d.z.to = 1; W.party.burst('star', AT.clone().add(V(this.cols[i].x, 6.4, 0.4)), 12); }); W.family.forEach(b => b.happy(1.5)); Sound.chord(64, [0, 4, 7, 12, 16]); }, 500); }
  hints() { return this.n < 10 ? [['left', '←', '回去', 'Back'], ['ok', 'OK', '长一岁', 'One year more', 1]] : [['left', '←', '回去', 'Back'], ['ok', 'OK', '跳一跳', 'Jump'], ['right', '→', '往前走', 'Go on', 1]]; }
  cues() { return this.n < 10 ? [['arms', '举高手', 'Arms up'], ['smile', '笑一笑', 'Smile']] : [['swipe', '向左挥手', 'Swipe left'], ['heart', '比个心', 'Heart hands']]; }
  words() { return this.n < 10 ? [['长大！', 'Grow!', /长|大|岁|grow|up/i, () => this.grow()]] : []; }
  gesture(id) { if (this.n < 10 && (id === 'arms' || id === 'smile' || id === 'swipe')) { this.more = id === 'swipe' ? 1 : 4; return true; } return false; }
  act(a) { if (a === 'ok' || a === 'up' || (a === 'right' && this.n < 10)) { this.grow(); return true; } return a === 'down'; }
  hot() { return this.hots; } tap(h, p) { if (h || (p && p.bunny)) this.grow(); }
  drag(dx, dy, ph, p) { if (this.n >= 10 && Math.abs(dx) > Math.abs(dy)) return false; if (ph === 'move') { const k = Math.floor(-dy * 9); if (k > (p.k || 0)) { p.k = k; this.grow(); this.W.refresh(); } } return true; }
  auto(ask) { if (ask) return this.n === 0 ? 3.4 : this.n < 10 ? 0.95 : 6.5; if (this.n < 10) this.grow(); else this.W.next(); }
  step(dt, t) {
    const W = this.W; if (this.more > 0 && (this.mt = (this.mt || 0) + dt) > 0.4) { this.mt = 0; this.more--; this.grow(); W.refresh(); }
    [W.dad, W.mochi, W.mom].forEach((b, i) => { const c = this.cols[i], y = c.s.step(dt); b.root.position.set(AT.x + c.x, AT.y + y, AT.z); c.c.forEach((m, j) => { if (!m.visible) return; const z = m.z.step(dt), y2 = c.on - 1 - j; m.position.set(c.x + Math.sin(j * 2.4) * 0.05, Math.max(0.17, y - (y2 + 0.5) * H), 0); m.scale.set(0.6 + z * 0.4, clamp(z, 0.05, 1.3), 0.6 + z * 0.4); m.children[m.children.length - 1].visible = true; }); const d = this.tops[i]; if (d.visible) { d.scale.setScalar(Math.max(0.01, 1.35 * d.z.step(dt))); d.position.set(c.x, y + [2.95, 2.6, 2.8][i] + Math.sin(t * 1.6 + i) * 0.06, -0.3); } });
    const a = this.n === 0; W.arrowAt = a ? (this.ap = this.ap || V()).copy(AT).add(TMP.set(0, 2.55, 0.5)) : null;
  }
  leave() { this.more = 0; }
}
const TMP = new THREE.Vector3(), nums = {};
function num(n) { if (nums[n]) return nums[n]; const c = document.createElement('canvas'); c.width = 128; c.height = 92; const x = c.getContext('2d'); x.font = '600 84px Fredoka,sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = '#6b4c40'; x.fillText(n, 64, 50); return nums[n] = new THREE.CanvasTexture(c); }
