// node portraits.js <缓存目录>：用引擎里的真人模型拍 15 张头像（自定义形象用）→ <目录>/out/portraits.json
const { chromium } = require('playwright'), fs = require('fs'), path = require('path'), root = path.resolve(__dirname, '../..');
(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--allow-file-access-from-files'] }), p = await b.newPage(); p.on('pageerror', (e) => console.log(String(e).slice(0, 300)));
  const f = process.argv[2] + '/out/_portraits.html'; fs.writeFileSync(f, ['lib/ct-engine.js', 'assets/models/people.js', 'assets/models/people2.js'].map((s) => `<script src="file://${root}/${s}"></script>`).join('')); await p.goto('file://' + f);
  const o = await p.evaluate(async () => {
    const A = { ...CT_ASSETS }; delete A.portraits; await CTEngine.loadAssets(A); const r = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); r.setSize(160, 160); r.toneMapping = THREE.AgXToneMapping; r.toneMappingExposure = 1.15; const out = {};
    for (const id of Object.keys(CTEngine.assets.people).sort()) {
      const s = new THREE.Scene(); s.background = new THREE.Color(0x3a4653); const h = CTEngine.makePerson(id); s.add(h.obj, new THREE.HemisphereLight(0xdfe8f5, 0x8a7a68, 2.4)); const k = new THREE.DirectionalLight(0xfff0dc, 3.2); k.position.set(1.5, 2.6, 3); s.add(k); for (let i = 0; i < 20; i++) CTEngine.animatePerson(h, .05, 0, null, null); h.obj.updateMatrixWorld(true);
      let hd = null; h.obj.traverse((n) => { if (n.isBone && /head$/i.test(n.name)) hd = hd || n; }); const v = new THREE.Vector3(); hd.getWorldPosition(v); const c = new THREE.PerspectiveCamera(22, 1, .1, 20); c.position.set(v.x + .35, v.y + .06, v.z + 1.45); c.lookAt(v.x, v.y - .02, v.z); r.render(s, c); out[id] = r.domElement.toDataURL('image/webp', .86);
    } return out;
  });
  fs.writeFileSync(process.argv[2] + '/out/portraits.json', JSON.stringify(o)); fs.unlinkSync(f); console.log(Object.keys(o).length, JSON.stringify(o).length);
  await p.setContent('<body style="margin:0">' + Object.values(o).map((u) => `<img src="${u}">`).join('')); await p.setViewportSize({ width: 800, height: 480 }); if (process.argv[3]) await p.screenshot({ path: process.argv[3] }); await b.close();
})();
