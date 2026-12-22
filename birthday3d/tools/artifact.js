/* 做试玩页：把播放端、字体、示例相册收进 out/artifact/，页面可以单独打开。 用法: node tools/artifact.js */
const fs = require('fs'), path = require('path'), A = path.join(__dirname, '..'), B = path.join(A, '../birthday'), O = path.join(A, 'out/artifact');
fs.rmSync(O, { recursive: true, force: true }); const cp = (f, t) => { const d = path.join(O, t); fs.mkdirSync(path.dirname(d), { recursive: true }); fs.copyFileSync(f, d); };
['css/fonts.css', 'js/tenup.js', 'js/sense.js'].forEach(f => cp(path.join(B, f), f)); fs.readdirSync(path.join(B, 'fonts')).filter(f => /woff2$/.test(f)).forEach(f => cp(path.join(B, 'fonts', f), 'fonts/' + f));
[['css/world.css', 'css/world.css'], ['boot.js', 'boot.js'], ['config.js', 'config3d.js'], ['dist/world.js', 'dist/world.js'], ['dist/lite.js', 'dist/lite.js']].forEach(([a, b]) => cp(path.join(A, a), b)); fs.readdirSync(path.join(A, 'docs/samples')).filter(f => /jpg$|mp4$/.test(f)).forEach(f => cp(path.join(A, 'docs/samples', f), 'samples/' + f));
let cfg = fs.readFileSync(path.join(B, 'js/config.js'), 'utf8'), vendor = fs.existsSync(path.join(B, 'vendor/models/gesture_recognizer.task'));
if (vendor) { cfg = cfg.replace('local: false', 'local: true'); ['vision_bundle.mjs', 'wasm/vision_wasm_internal.js', 'wasm/vision_wasm_internal.wasm'].forEach(f => cp(path.join(B, 'vendor/tasks-vision', f), 'vendor/tasks-vision/' + f)); ['face_landmarker.task', 'gesture_recognizer.task'].forEach(f => cp(path.join(B, 'vendor/models', f), 'vendor/models/' + f)); }
fs.writeFileSync(path.join(O, 'js/config.js'), cfg + '\nwindow.TENUP_CONFIG.albumFolder = false;\nwindow.TENUP3D_DIST = "dist/";\nwindow.TENUP3D_DEMO = true;\n'); fs.writeFileSync(path.join(O, 'album.js'), 'window.TENUP_ALBUM = ' + JSON.stringify(require('./demo-album.js')('samples/')) + ';\n');
const app = /<!--app-->([\s\S]*?)<!--\/app-->/.exec(fs.readFileSync(path.join(A, 'index.html'), 'utf8'))[1];
fs.writeFileSync(path.join(O, 'index.html'), `<title>糖糖的云朵世界</title>
<meta name="claude:search" content="A 3D plush cloud world for a tenth birthday. A gift floats down and a toy rabbit jumps out, then you visit one island per year, play a small game on each and win ten candle flames. Play with a remote, keyboard, touch, mouse, voice or camera. Storybook game, interactive photo album.">
<meta name="claude:viewport-fit-sides" content="cover">
<style>:root{color-scheme:light;padding:0!important}</style>
<link rel="stylesheet" href="css/fonts.css"><link rel="stylesheet" href="css/world.css">
${app}
<script src="js/config.js"></script><script src="config3d.js"></script><script src="album.js"></script><script src="js/tenup.js"></script><script src="js/sense.js"></script><script src="boot.js"></script>
`);
const files = {}; (function walk(d) { fs.readdirSync(path.join(O, d)).forEach(f => { const r = path.posix.join(d, f); if (fs.statSync(path.join(O, r)).isDirectory()) walk(r); else if (r !== 'index.html') files[r] = /mjs$/.test(r) ? { from: r, contentType: 'text/javascript' } : r; }); })(''); fs.writeFileSync(path.join(A, 'out/files.json'), JSON.stringify(files)); console.log(JSON.stringify(files)); console.log(vendor ? 'with camera models' : 'no camera models');
