/* Photos in the world: loaded when she comes near, released when she has gone on; a video plays only while it is in front. */
import * as THREE from 'three';
import { ringGeo, cardGeo } from './props.js';
import { plush, Q } from './fur.js';
import { Spring } from './sdf.js';

const T = () => window.TenUp;
const SHAPES = [[1.5, 0.95], [1.78, 0.88], [1.33, 1], [1, 1.02], [0.75, 1.08], [0.6, 1.12]];
let hold; /* the photo mount shown while loading or when there is no photo yet */
export function mount(age, zh) {
  const c = document.createElement('canvas'); c.width = 640; c.height = 480; const x = c.getContext('2d'), g = x.createLinearGradient(0, 0, 0, 480);
  g.addColorStop(0, '#fdf4ea'); g.addColorStop(1, '#f3dfd0'); x.fillStyle = g; x.fillRect(0, 0, 640, 480);
  x.fillStyle = 'rgba(255,255,255,.75)'; [[150, 330, 90], [250, 300, 120], [380, 310, 110], [490, 335, 85]].forEach(b => { x.beginPath(); x.arc(b[0], b[1], b[2], 0, 7); x.fill(); }); x.fillRect(100, 335, 450, 90);
  x.textAlign = 'center'; x.fillStyle = '#a5806f'; x.font = '64px "ZCOOL KuaiLe","PingFang SC","Microsoft YaHei",sans-serif'; x.fillText(age + ' 岁的照片', 320, 210); x.fillStyle = '#b79a8b'; x.font = '600 30px Fredoka,Nunito,sans-serif'; x.fillText('A photo from age ' + age, 320, 258);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.userData = { mount: true }; return t;
}
export function loadTexture(src, max = Q.photo) {
  return new Promise((res, rej) => {
    const img = new Image(); if (/^https?:/.test(src)) img.crossOrigin = 'anonymous';
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)); let s = img;
      if (k < 1) { s = document.createElement('canvas'); s.width = Math.round(img.naturalWidth * k); s.height = Math.round(img.naturalHeight * k); s.getContext('2d').drawImage(img, 0, 0, s.width, s.height); }
      const t = new THREE.Texture(s); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; t.needsUpdate = true; res({ t, a: img.naturalWidth / img.naturalHeight });
    };
    img.onerror = rej; img.src = src;
  });
}
function cover(t, a, want) { const r = a / want; if (r > 1) { t.repeat.set(1 / r, 1); t.offset.set((1 - 1 / r) / 2, 0); } else { t.repeat.set(1, r); t.offset.set(0, (1 - r) / 2); } }

export class Frame {
  constructor(p, h, color) {
    this.p = p; this.h = h; this.root = new THREE.Group(); this.color = color; this.want = false; this.swing = new Spring(0, 46, 3.2); this.pop = new Spring(1, 150, 12);
    this.mat = new THREE.MeshBasicMaterial({ toneMapped: false, fog: true }); this.shape(4 / 3); this.idle();
  }
  shape(a) {
    const s = SHAPES.reduce((b, q) => Math.abs(q[0] - a) < Math.abs(b[0] - a) ? q : b), h = this.h * s[1], w = h * s[0]; this.a = s[0]; this.w = w; this.hh = h;
    if (this.border) this.root.remove(this.border, this.card, this.back);
    this.border = plush(ringGeo(w + 0.12, h + 0.12), { color: this.color, len: 0.08, density: 24 }); this.card = new THREE.Mesh(cardGeo(w, h), this.mat); this.card.position.z = 0.03; this.back = new THREE.Mesh(cardGeo(w + 0.1, h + 0.1), new THREE.MeshLambertMaterial({ color: '#f1ddca', side: THREE.BackSide })); this.back.position.z = -0.02; this.back.castShadow = true;
    this.card.userData.frame = this.border.skin.userData.frame = this; this.root.add(this.border, this.card, this.back); this.hot = [this.card, this.border.skin];
  }
  idle() { if (!this.ph) this.ph = mount(this.p.age, this.p.zh); this.mat.map = this.ph; this.mat.needsUpdate = true; }
  show(max) {
    if (this.want) return; this.want = true; if (!this.p.src) return;
    loadTexture(this.p.src, max || Q.photo).then(r => { if (!this.want) { r.t.dispose(); return; } this.tex = r.t; this.shape(r.a); cover(r.t, r.a, this.a); if (!this.video) { this.mat.map = r.t; this.mat.needsUpdate = true; } }).catch(() => {});
  }
  hide() { this.stop(); this.want = false; if (this.tex) { this.tex.dispose(); this.tex = null; this.idle(); } }
  free() { this.hide(); if (this.ph) this.ph.dispose(); this.mat.dispose(); }
  /* play the video of this photo on the frame itself. cb: { end, fail, quiet } */
  play(cb = {}) {
    if (!this.p.video || this.video) return !!this.video;
    const v = document.createElement('video'), M = T().music; v.playsInline = true; v.setAttribute('playsinline', ''); v.setAttribute('webkit-playsinline', ''); v.preload = 'auto'; if (/^https?:/.test(this.p.video)) v.crossOrigin = 'anonymous';
    this.video = v; v.src = this.p.video;
    v.onplaying = () => { if (this.video !== v || this.vt) return; const a = v.videoWidth / v.videoHeight || 4 / 3; this.vt = new THREE.VideoTexture(v); this.vt.colorSpace = THREE.SRGBColorSpace; this.shape(a); cover(this.vt, a, this.a); this.mat.map = this.vt; this.mat.needsUpdate = true; M.duck(!v.muted); };
    v.onvolumechange = () => { if (this.video === v) M.duck(!v.muted && !v.paused); };
    v.onended = () => { this.stop(); cb.end && cb.end(); };
    v.onerror = () => { if (this.video !== v) return; this.stop(); cb.fail && cb.fail(); };
    const s = v.play(); if (s && s.catch) s.catch(() => { if (this.video !== v) return; v.muted = true; v.play().then(() => { if (this.video === v && cb.quiet) cb.quiet(() => { v.muted = false; }); }, () => { if (this.video === v) { this.stop(); cb.fail && cb.fail(); } }); });
    return true;
  }
  stop() {
    const v = this.video; if (!v) return; this.video = null; v.onplaying = v.onended = v.onerror = v.onvolumechange = null;
    try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) {}
    if (this.vt) { this.vt.dispose(); this.vt = null; } T().music.duck(false);
    if (this.tex) { this.shape(this.tex.image.width / this.tex.image.height); cover(this.tex, this.tex.image.width / this.tex.image.height, this.a); this.mat.map = this.tex; this.mat.needsUpdate = true; } else this.idle();
  }
  poke(x = 1) { this.swing.kick(x * 1.6); this.pop.kick(0.9); }
  step(dt) { this.root.rotation.z = this.swing.step(dt) * 0.12; this.root.scale.setScalar(this.pop.step(dt)); }
}

/* the note that goes with a photo: a paper with her family's words, the handwriting drawn stroke by stroke */
export class Note {
  constructor(n) {
    this.n = n; const c = this.c = document.createElement('canvas'); c.width = 720; c.height = 720; this.t = 0; this.done = false;
    this.tex = new THREE.CanvasTexture(c); this.tex.colorSpace = THREE.SRGBColorSpace; const W = 1.75;
    this.root = new THREE.Mesh(cardGeo(W, W, 0.12), new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, toneMapped: false })); this.root.castShadow = false;
    if (n.image) loadTexture(n.image, 512).then(r => { this.img = r.t.image; this.t = Math.min(this.t, 0.01); this.done = false; }).catch(() => {});
    this.len = (n.strokes || []).reduce((a, s) => a + s.length / 2, 0); this.draw(0);
  }
  draw(k) {
    const x = this.c.getContext('2d'), n = this.n, strokes = n.strokes && n.strokes.length; x.clearRect(0, 0, 720, 720); x.fillStyle = '#fbe7b8'; x.fillRect(0, 0, 720, 720); x.fillStyle = 'rgba(226,166,96,.16)'; for (let y = 90; y < 720; y += 78) x.fillRect(40, y, 640, 4);
    let y = 60; x.fillStyle = '#4a3b33'; x.textBaseline = 'top';
    if (n.text) { const s = n.text.length > 16 ? 56 : 68; x.font = s + 'px "ZCOOL KuaiLe","PingFang SC","Microsoft YaHei",sans-serif'; let l = ''; const L = []; for (const ch of n.text) { if (x.measureText(l + ch).width > 620) { L.push(l); l = ''; } l += ch; } L.push(l); L.forEach(q => { x.fillText(q, 50, y); y += s * 1.32; }); y += 14; }
    if (strokes) { const w = 620, h = Math.min(310, 690 - y - (this.img ? 190 : 0)), f = Math.min(w / 1000, h / 500); x.save(); x.translate(50, y); x.scale(f, f); x.lineWidth = 13; x.lineCap = x.lineJoin = 'round'; x.strokeStyle = '#4a3b33'; let left = k * this.len; for (const s of n.strokes) { if (left <= 0) break; x.beginPath(); for (let i = 0; i + 1 < s.length && left > 0; i += 2, left--) i ? x.lineTo(s[i], s[i + 1]) : x.moveTo(s[i], s[i + 1]); if (s.length === 2) x.lineTo(s[0] + 0.1, s[1]); x.stroke(); } x.restore(); y += h + 10; }
    if (this.img) { const room = 690 - y, f = Math.min(560 / this.img.width, Math.max(150, room) / this.img.height), w = this.img.width * f, h = this.img.height * f; x.save(); x.translate(360, Math.min(y, 700 - h) + h / 2); x.rotate(-0.03); x.fillStyle = '#fff'; x.fillRect(-w / 2 - 10, -h / 2 - 10, w + 20, h + 20); x.drawImage(this.img, -w / 2, -h / 2, w, h); x.restore(); }
    this.tex.needsUpdate = true;
  }
  step(dt) { if (this.done) return; this.t += dt; const k = this.len ? Math.min(1, this.t / Math.max(1, Math.min(4, this.len / 40))) : 1; this.draw(k); if (k >= 1) this.done = true; }
  free() { this.tex.dispose(); this.root.material.dispose(); }
}
