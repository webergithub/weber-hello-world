/* Small sounds, made on the spot. Nothing plays before her first key press, tap or click. */
let ac = null, out = null;
export const Sound = { muted: false };
Sound.wake = () => {
  const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
  try { if (!ac) { ac = new AC(); out = ac.createGain(); out.gain.value = 0.5; const c = ac.createDynamicsCompressor(); out.connect(c); c.connect(ac.destination); } if (ac.state === 'suspended') ac.resume(); } catch (e) {}
};
const ready = () => ac && !Sound.muted && ac.state === 'running';
const hz = n => 440 * Math.pow(2, (n - 69) / 12);
const SCALE = [0, 2, 4, 7, 9];                                      /* five notes: any order sounds nice */
Sound.note = i => 60 + 12 * Math.floor(i / 5) + SCALE[((i % 5) + 5) % 5];
function tone(f, o) {
  if (!ready()) return;
  const t = ac.currentTime + (o.at || 0), s = ac.createOscillator(), g = ac.createGain();
  s.type = o.type || 'sine'; s.frequency.setValueAtTime(f, t); if (o.to) s.frequency.exponentialRampToValueAtTime(o.to, t + (o.bend || o.len));
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(o.vol || 0.3, t + (o.attack || 0.006)); g.gain.exponentialRampToValueAtTime(0.0001, t + o.len);
  s.connect(g); g.connect(out); s.start(t); s.stop(t + o.len + 0.05);
}
function hiss(o) {
  if (!ready()) return;
  const n = Math.floor(ac.sampleRate * o.len), b = ac.createBuffer(1, n, ac.sampleRate), d = b.getChannelData(0); for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  const t = ac.currentTime + (o.at || 0), s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(); s.buffer = b; f.type = 'bandpass'; f.Q.value = o.q || 0.8;
  f.frequency.setValueAtTime(o.f, t); f.frequency.exponentialRampToValueAtTime(o.to || o.f, t + o.len);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(o.vol || 0.2, t + o.len * 0.3); g.gain.exponentialRampToValueAtTime(0.0001, t + o.len);
  s.connect(f); f.connect(g); g.connect(out); s.start(t);
}
Sound.bell = (midi, vol = 0.3, at = 0) => { tone(hz(midi), { len: 1.4, vol, at }); tone(hz(midi + 12), { len: 0.8, vol: vol * 0.3, at }); tone(hz(midi + 24), { len: 0.4, vol: vol * 0.12, at }); };
Sound.pluck = (i, vol = 0.25) => tone(hz(Sound.note(i)), { type: 'triangle', len: 0.55, vol });
Sound.boop = () => { tone(230, { to: 420, bend: 0.09, len: 0.2, vol: 0.35 }); };
Sound.squeak = () => { tone(620, { to: 980, bend: 0.08, len: 0.16, vol: 0.16 }); tone(980, { to: 700, bend: 0.1, len: 0.16, vol: 0.1, at: 0.1 }); };
Sound.hop = () => tone(300, { to: 560, bend: 0.12, len: 0.2, vol: 0.18 });
Sound.fly = () => hiss({ f: 350, to: 1100, len: 0.9, vol: 0.1 });
Sound.puff = () => hiss({ f: 1500, to: 400, len: 0.35, vol: 0.28 });
Sound.rip = v => hiss({ f: 1800 + v * 900, to: 2600 + v * 900, len: 0.12, vol: 0.08, q: 3 });
Sound.chord = (root = 60, set = [0, 4, 7, 12, 16]) => set.forEach((s, i) => Sound.bell(root + s, 0.2, i * 0.07));
Sound.warm = () => { [48, 55, 60, 64, 67].forEach((n, i) => tone(hz(n), { type: 'triangle', len: 3.2, vol: 0.13, attack: 0.35, at: i * 0.05 })); };
Sound.pop = () => { hiss({ f: 900, to: 2200, len: 0.25, vol: 0.16 }); [0, 1, 2, 3].forEach(i => Sound.bell(Sound.note(8 + Math.floor(Math.random() * 6)), 0.07, 0.05 + i * 0.05)); };
