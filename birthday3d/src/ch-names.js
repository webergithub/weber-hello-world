/* D09 年岁的名字: twenty cloud steps winding upwards, one for each name (the words come unchanged from birthday/js/tenup.js).
   D10 整个世界: everything she walked through, seen from above. */
import * as THREE from 'three';
import { island, puffGeo, PAL, Spring } from './props.js';
import { plush, felt } from './fur.js';
import { smooth, clamp, lerp } from './sdf.js';
import { UI } from './ui.js';
import { Sound } from './sound.js';

const T = window.TenUp, V = (x, y, z) => new THREE.Vector3(x, y, z), AT = V(-48, 28, -335), R = 5.2, ST = 0.56, UP = 0.78;
const ang = i => i * ST, at = i => V(Math.sin(ang(i)) * R, i * UP, Math.cos(ang(i)) * R);
function icon(name, bg) {
  const c = document.createElement('canvas'); c.width = c.height = 256; const x = c.getContext('2d'), t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; x.fillStyle = bg; x.fillRect(0, 0, 256, 256); const img = new Image(); const s = T.icon(name).replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg" width="176" height="176"').replace(/currentColor/g, '#4a3b33');
  img.onload = () => { x.drawImage(img, 40, 40, 176, 176); t.needsUpdate = true; }; img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s); return t;
}
export class Names {
  constructor(W) {
    this.W = W; this.code = ['D09', '年岁的名字', 'Names of the ages']; const g = this.group = new THREE.Group(); g.position.copy(AT); W.scene.add(g); this.list = T.ageNames; this.steps = this.list.map((n, i) => {
      const h = new THREE.Group(); h.position.copy(at(i)); h.rotation.y = ang(i); g.add(h); const c = plush(puffGeo(i % 3), { color: new THREE.Color('#fffaf4').lerp(new THREE.Color(PAL[i % 5]), 0.35).multiplyScalar(0.92), soft: true, len: 0.17, density: 13 }); c.scale.set(0.72, 0.62, 0.72); c.position.y = -0.4; const s = new THREE.Group(), d = new THREE.Mesh(new THREE.CircleGeometry(0.62, 36), new THREE.MeshBasicMaterial({ toneMapped: false })), r = new THREE.Mesh(new THREE.TorusGeometry(0.64, 0.085, 10, 40), felt(PAL[(i + 2) % 5])), p = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.2, 10), felt('#d9a877')); d.material.color.set('#fff4e4'); p.position.y = -1.15; r.castShadow = true; s.add(d, r, p); s.position.set(-0.85, 1.75, -0.35); h.add(c, s); h.sign = s; h.disc = d; h.c = c; h.z = new Spring(1, 120, 8); c.skin.userData.i = d.userData.i = i; return h; });
    this.hots = [].concat(...this.steps.map(h => [h.c.skin, h.disc]));
  }
  icons(i) { [i - 1, i, i + 1, i + 2].forEach(k => { const h = this.steps[k]; if (h && !h.disc.material.map) { h.disc.material.map = icon(this.list[k].icon, ['#dcebf3', '#fbeac6', '#deecd8', '#e9e0f4', '#fadde4'][k % 5]); h.disc.material.color.set('#ffffff'); h.disc.material.needsUpdate = true; } }); }
  enter(back) { const W = this.W; W.dad.root.visible = W.mom.root.visible = false; W.mochi.root.visible = true; W.mochi.root.scale.setScalar(0.9); this.i = back ? this.list.length - 1 : 0; this.s = this.i; this.a0 = this.i; this.k = 1; this.back = false; UI.say('每个年岁，都有好听的名字', 'Every age has a beautiful name'); this.card(); const [p, l] = this.pose(this.i); W.fly(p, l, 2.8, 3); this.step(0, W.t); }
  /* the step stands on the left of the screen, the words on the right */
  pose(s) { const a = s * ST, y = s * UP, tall = this.W.tall > 0.4, off = tall ? 0 : 0.24; return [AT.clone().add(V(Math.sin(a + off * 0.3) * (R + 8.4), y + 1.7, Math.cos(a + off * 0.3) * (R + 8.4))), AT.clone().add(V(Math.sin(a) * R, y + (tall ? -0.6 : 0.95), Math.cos(a) * R).add(V(Math.cos(a), 0, -Math.sin(a)).multiplyScalar(tall ? -0.3 : 2.75)))]; }
  card() {
    const n = this.list[this.i], e = UI.esc, b = n.at || [n.age, '岁', 'yrs'], bi = UI.bi; this.icons(this.i);
    const front = `<h2 class="zh" lang="zh-Hans">${e(n.zh)}</h2><p class="py" style="margin:0">${e(n.py)} · ${e(n.en)}</p><p class="m">${bi(n.mz, n.me)}</p>`, rear = `<h2 class="zh" lang="zh-Hans" style="font-size:var(--title)">${e(n.zh)}</h2><p class="f">${bi(n.fz, n.fe)}</p>${n.boy ? `<p class="f">${bi('同样年纪的男孩叫：' + n.boy[0], 'Boys of this age: ' + n.boy[1])}</p>` : ''}`;
    UI.stage(`<div class="name" data-n="${this.i}${this.back ? 'b' : 'a'}"><div class="top"><span class="pill">${e(b[0])}${b[1] ? ' ' + e(b[1]) : ''}</span>${n.here ? `<span class="pill here">${bi('你在这里', 'You are here')}</span>` : ''}${n.who ? `<span class="pill" style="background:#e3d8f0">${bi(n.who[0], n.who[1])}</span>` : ''}</div>${this.back ? rear : front}</div>`);
  }
  to(i) { const W = this.W; if (i < 0) { W.prev(); return; } if (i >= this.list.length) { W.next(); return; } this.a0 = this.s; this.i = i; this.k = 0; this.back = false; UI.say(''); this.card(); Sound.pluck(i % 10 + 2, 0.3); W.mochi.sq.kick(2); this.steps[i].z.kick(2.4); if (this.list[i].here) setTimeout(() => { if (W.ch === this && this.i === i) { W.mochi.happy(1.6); W.party.burst('star', W.mochi.root.position.clone().add(V(0, 2, 0)), 24); Sound.chord(65); } }, 700); }
  flip() { this.back = !this.back; this.card(); Sound.rip(0.3); this.steps[this.i].z.kick(1.6); }
  hints() { return [['left', '←', '下一级', 'Down'], ['ok', 'OK', this.back ? '翻回来' : '从哪里来', this.back ? 'Turn back' : 'Where from?'], ['right', '→', this.i === this.list.length - 1 ? '看整个世界' : '上一级', this.i === this.list.length - 1 ? 'See it all' : 'Up', 1]]; }
  cues() { return [['swipe', '向左挥手', 'Swipe left'], ['heart', '比个心', 'Heart hands'], ['palms', '张开双手', 'Both palms']]; }
  words() { return [['往上走', 'Up!', /上|走|下一|up|next/i, () => this.to(this.i + 1), 'strict']]; }
  act(a) { if (a === 'ok' || a === 'down' || a === 'up') this.flip(); else if (a === 'right') this.to(this.i + 1); else this.to(this.i - 1); return true; }
  hot() { return this.hots; } tap(h, p) { if (!h || (p && p.bunny)) return; const i = h.object.userData.i; if (i === this.i) this.flip(); else if (i != null) this.to(i); }
  drag(dx, dy, ph) { if (ph === 'move') this.off = clamp(-dx * 1.6, -0.8, 0.8); else { const d = this.off || 0; this.s += d; this.off = 0; if (Math.abs(d) > 0.12) this.to(this.i + Math.sign(d)); else { this.a0 = this.s; this.k = 0; } } return true; }
  auto(ask) { if (ask) return this.back ? 3.4 : this.i === 0 ? 5 : 4; if (!this.back) this.flip(); else this.to(this.i + 1); }
  step(dt, t) {
    const W = this.W; this.k = Math.min(1, this.k + dt / 0.95); if (this.k < 1 || !this.off) this.s = lerp(this.a0, this.i, smooth(this.k)); const s = this.s + (this.off || 0); if (!W.flying()) { const [p, l] = this.pose(s); W.view(p, l, 9); } const m = W.mochi, f = Math.sin(this.k * Math.PI) * (Math.abs(this.i - this.a0) > 0.4 ? 1 : 0); m.root.position.copy(at(this.s)).add(AT); const a = ang(this.s); m.root.position.add(V(Math.cos(a) * 0.35, f * 1.1 + 0.02, -Math.sin(a) * 0.35)); m.root.rotation.y = a + 0.12; this.steps.forEach((h, i) => { const v = h.z.step(dt); h.sign.scale.setScalar(v * (i === this.i ? 1.12 : 0.9)); h.position.y = i * UP + Math.sin(t * 0.8 + i) * 0.04 * (i === this.i ? 0 : 1); h.visible = i - s < 5.5 && s - i < 7; h.sign.visible = i - s < 3.5 && s - i < 3.5; h.c.fur.visible = Math.abs(i - s) < 3 && h.c.fur.geometry.instanceCount > 0; });
  }
  leave() { this.W.mochi.root.rotation.set(0, 0, 0); this.steps.forEach(h => { if (h.disc.material.map) { h.disc.material.map.dispose(); h.disc.material.map = null; h.disc.material.needsUpdate = true; } }); }
}
export class Finale {
  constructor(W) { this.W = W; this.isFinale = true; this.party = true; this.code = ['D10', '整个世界', 'The whole world']; const g = this.group = new THREE.Group(); W.scene.add(g); this.at = V(47, 33, -92); this.c = island(0, '#f2b8c6'); this.c.scale.set(0.95, 0.7, 0.8); this.c.position.copy(this.at); g.add(this.c); this.q = new THREE.Quaternion(); }
  enter() {
    const W = this.W; W.family.forEach((b, i) => { b.root.visible = true; b.hugS.to = 0; b.busy = false; b.root.scale.setScalar([1.0, 1.25, 1.15][i]); }); const isl = W.chapter('Islands'); isl.group.visible = true; isl.panorama(true); this.isl = isl; const eye = V(66, 39.5, -78), l = V(38, 31.2, -99); this.dir = Math.atan2(eye.x - this.at.x, eye.z - this.at.z); W.fly(eye, l, 4, 12); W.scene.fog.far = 230; W.scene.fog.near = 60; UI.say('你的故事，才刚刚开始', 'Your story is only just beginning', { hero: true, sub: ['往后的每一座岛，我们都陪你去看', 'We will be there for every island to come'] }); Sound.warm(); this.t0 = W.t; W.family.forEach(b => b.hi(3)); this.step(0, W.t);
  }
  hints() { return [['left', '←', '回去', 'Back'], ['ok', 'OK', '再玩一遍', 'Play again', 1]]; }
  cues() { return [['heart', '比个心', 'Heart hands'], ['smile', '笑一笑', 'Smile']]; }
  words() { return [['再玩一遍', 'Play again', /再|again/i, () => this.W.restart(), 'strict']]; }
  act(a) { if (a === 'ok' || a === 'right') { this.W.restart(); return true; } if (a === 'up' || a === 'down') { this.W.family.forEach(b => b.happy(0.8)); Sound.chord(65); return true; } return false; }
  auto() { return 9999; }
  step(dt, t) { const a = this.dir, W = this.W; [[W.dad, -1.75], [W.mochi, 0], [W.mom, 1.7]].forEach(([b, x]) => { b.root.position.copy(this.at).add(V(Math.cos(a) * x, 0, -Math.sin(a) * x)); b.root.rotation.y = a; }); this.c.rotation.y = a; if (t - this.t0 > 5) { this.t0 = t; W.family[Math.floor(t) % 3].hi(1.8); W.party.burst('heart', this.at.clone().add(V(0, 3, 0)), 14, { power: 2 }); } this.isl.rest(dt, t); }
  leave() { const W = this.W; W.scene.fog.far = 105; W.scene.fog.near = 26; W.family.forEach(b => b.root.rotation.set(0, 0, 0)); this.isl.panorama(false); }
}
