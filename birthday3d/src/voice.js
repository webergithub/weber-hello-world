/* Listening. Two layers:
   1. loudness and breath, measured on this device — a shout, a song, a puff of air; no network, works everywhere there is a microphone;
   2. words, with the browser's own speech recognition. If the browser can do it on the device we ask for that; otherwise the browser
      sends the sound to its maker's speech service, which is why the opening says so and it can be switched off.
   Being heard is always enough: a word that was not understood never blocks the game. */
export const Voice = { on: false, words: false, local: false, level: 0, heard: '' };
let stream = null, ac = null, an = null, buf = null, freq = null, floor = 0.012, rec = null, cb = {}, want = false, loudFor = 0, airFor = 0, coolT = 0, quietT = 0, fails = 0;
const SR = () => window.SpeechRecognition || window.webkitSpeechRecognition;
Voice.canMic = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && (window.AudioContext || window.webkitAudioContext));
Voice.canWords = () => !!SR();
/* handlers: { word(text), shout(level), blow(dt), state() } ; mode: 'auto' words when possible · 'local' words only when done on this device · 'off' loudness only */
Voice.start = (handlers, mode = 'auto') => {
  cb = handlers; want = true; if (!Voice.canMic()) return Promise.reject(new Error('no-mic'));
  return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false } }).then(s => {
    if (!want) { s.getTracks().forEach(t => t.stop()); return; }
    stream = s; ac = new (window.AudioContext || window.webkitAudioContext)(); an = ac.createAnalyser(); an.fftSize = 1024; an.smoothingTimeConstant = 0.3; ac.createMediaStreamSource(s).connect(an); buf = new Float32Array(1024); freq = new Uint8Array(512);
    Voice.on = true; if (mode !== 'off') listen(mode); cb.state && cb.state();
  });
};
function listen(mode) {
  const R = SR(); if (!R) return;
  const go = local => {
    if (!want) return; rec = new R(); rec.lang = 'zh-CN'; rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = 3; if (local) rec.processLocally = true; Voice.local = local;
    let last = '';
    rec.onstart = () => { Voice.words = true; fails = 0; };
    rec.onresult = e => { for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i], all = Array.from(r).map(a => a.transcript).join('|'); if (all && all !== last) { last = all; Voice.heard = r[0].transcript; cb.word && cb.word(all, r.isFinal); } } };
    rec.onerror = e => { if (/not-allowed|service|language/.test(e.error)) { Voice.words = false; fails = 9; } else if (e.error !== 'no-speech') fails++; };
    rec.onend = () => { last = ''; if (want && fails < 4) setTimeout(() => { try { if (want) rec.start(); } catch (e) {} }, 250 + fails * 800); else { Voice.words = false; cb.state && cb.state(); } };
    try { rec.start(); } catch (e) {}
  };
  /* only desktop Chrome can do this on the device; asking elsewhere is useless, and a browser without the service may crash on the question */
  if (R.available && !/Android|Headless|TV|Web0S|Tizen/i.test(navigator.userAgent)) R.available({ langs: ['zh-CN'], processLocally: true }).then(a => { if (a === 'available') go(true); else if (mode !== 'local') go(false); }, () => { if (mode !== 'local') go(false); });
  else if (mode !== 'local') go(false);
}
Voice.stop = () => { want = false; Voice.on = Voice.words = false; Voice.level = 0; try { rec && rec.abort(); } catch (e) {} rec = null; if (stream) stream.getTracks().forEach(t => t.stop()); stream = null; if (ac) try { ac.close(); } catch (e) {} ac = an = null; };
/* what one slice of sound is: pure so it can be tested. bins: 0–255 spectrum of 512 bins */
Voice.judge = (rms, base, bins) => {
  const loud = rms > Math.max(0.035, base * 3.2); let low = 0, mid = 0, high = 0; for (let i = 1; i < 6; i++) low += bins[i]; for (let i = 6; i < 60; i++) mid += bins[i]; for (let i = 60; i < 220; i++) high += bins[i]; low /= 5; mid /= 54; high /= 160;
  let peak = 0; for (let i = 3; i < 60; i++) if (bins[i] > peak) peak = bins[i];
  const flat = peak ? mid / peak : 0;       /* breath is noise: its spectrum has no tall peaks; a voice has */
  return { loud, air: loud && flat > 0.68, voice: loud && flat <= 0.68 };
};
Voice.step = dt => {
  if (!an) return; an.getFloatTimeDomainData(buf); let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i]; const rms = Math.sqrt(s / buf.length); an.getByteFrequencyData(freq);
  Voice.level += (Math.min(1, rms * 7) - Voice.level) * Math.min(1, dt * 14);
  const j = Voice.judge(rms, floor, freq); if (!j.loud) floor += (rms - floor) * Math.min(1, dt * 0.6);
  coolT -= dt; airFor = j.air ? airFor + dt : Math.max(0, airFor - dt * 2); loudFor = j.voice ? loudFor + dt : Math.max(0, loudFor - dt * 2);
  if (airFor > 0.18) cb.blow && cb.blow(dt);
  if (loudFor > 0.22 && coolT <= 0) { coolT = 0.9; cb.shout && cb.shout(Voice.level); }
};
