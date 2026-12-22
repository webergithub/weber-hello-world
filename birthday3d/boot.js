/* 选播放端：有 WebGL 2 用 3D 世界，没有就用简单版。 The 3D world when the screen can draw it, the simple player when it cannot. */
(function () {
  'use strict';
  var base = window.TENUP3D_DIST || '../birthday3d/dist/', gone = false;
  function load(f, bad) { var s = document.createElement('script'); s.src = base + f; s.onerror = bad || null; document.body.appendChild(s); }
  function lite() { if (gone) return; gone = true; load('lite.js'); }
  window.TENUP3D_LITE = lite;
  var ok = false;
  try { var c = document.createElement('canvas'); ok = !/[?&]lite\b/.test(location.search) && !!c.getContext('webgl2'); } catch (e) {}
  if (ok) load('world.js', lite); else lite();
})();
