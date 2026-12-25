import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { N8AOPass } from 'n8ao';
import { unpack } from './pack.js';
import { T, HeightField, makeFine, deckAt } from './terrain.js';
import { makeSplat, districtGround, farGround, makeWater } from './ground.js';
import { facadeMaterial, bakedDepth } from './facade.js';
import { Builder } from './builder.js';
import { decodeBuildings, addBuilding, backdrop, inside } from './buildings.js';
import { districtLandmarks, ground } from './landmarks.js';
import { decodeTrees, makeTrees, treeCards, furniture, ships } from './nature.js';
import { FacadeDetail, GrassField } from './detail.js';
import { M as ASSETS, plantTrees, setFrustum } from './models.js';

const C = THREE.ShaderChunk;                                        // 大气透视：指数雾 + 朝向太阳时偏暖
C.fog_fragment = `#ifdef USE_FOG
 #ifdef FOG_EXP2
 float fogFactor = 1. - exp( - pow( vFogDepth * fogDensity, 1.25 ) );
 #else
 float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
 #endif
 gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, clamp(fogFactor,0.,.97) );
#endif`;

const GRADE = { uniforms: { tDiffuse: { value: null }, sat: { value: 1.32 }, con: { value: 1.22 } }, vertexShader: 'varying vec2 u; void main(){ u=uv; gl_Position=vec4(position.xy,0.,1.); }',
  fragmentShader: `varying vec2 u; uniform sampler2D tDiffuse; uniform float sat,con; void main(){ vec3 c=texture2D(tDiffuse,u).rgb; float l=dot(c,vec3(.2126,.7152,.0722)); c=mix(vec3(l),c,sat); c=(c-.46)*con+.46; vec2 q=u-.5; c*=1.-dot(q,q)*.28; c+=(fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453)-.5)/255.; gl_FragColor=vec4(c,1.); }` };

export const QUALITY = { low: { px: 1, shadow: 1024, ao: false, bloom: false, smaa: false, direct: true }, medium: { px: 1.25, shadow: 2048, ao: false, bloom: true, smaa: true }, high: { px: 1.75, shadow: 4096, ao: true, bloom: true, smaa: true } };

export class MapWorld {
  constructor(renderer, scene, camera, q = 'high') {
    Object.assign(this, { renderer, scene, camera, q: QUALITY[q], qname: q }); this.root = new THREE.Group(); this.root.name = 'ct-map'; this.skyG = new THREE.Group(); scene.add(this.root, this.skyG); this.lods = []; this.scatters = []; this.districts = {}; this.base = 0; this.shadowExt = 130;
    renderer.toneMapping = THREE.AgXToneMapping; renderer.toneMappingExposure = 1; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
    this.mat = facadeMaterial(true); this.dyn = facadeMaterial(false); this.depth = bakedDepth(); makeTrees.trunkMat = this.mat; makeTrees.depth = this.depth;
  }
  async load(maps, which = ['istanbul', 'istanbul-umraniye'], onp, play = 'istanbul') {
    const main = this.pack = await unpack(maps.istanbul), hf = this.hf = new HeightField(main); onp && onp(.15);
    const bmp = await createImageBitmap(new Blob([main.get('sat')], { type: 'image/jpeg' })), sat = new THREE.Texture(bmp); sat.colorSpace = THREE.SRGBColorSpace; sat.flipY = false; sat.anisotropy = 8; sat.generateMipmaps = true; sat.minFilter = THREE.LinearMipmapLinearFilter; sat.needsUpdate = true; this.sat = sat;
    const packs = []; for (const k of which) if (maps[k]) packs.push([k, k === 'istanbul' ? main : await unpack(maps[k])]);
    const far = farGround(main, hf, sat, packs.map((p) => p[1].meta.bounds)); this.root.add(far.mesh, this.water = makeWater(main, far.coastTex)); backdrop(main, hf, facadeMaterial(true, true), this.root); onp && onp(.35);
    for (const [k, p] of packs) { this.addDistrict(k, p); onp && onp(k === 'istanbul' ? .8 : .95); await new Promise((r) => setTimeout(r)); }
    const d0 = this.play = this.districts[play]; this.seaAt = (x, z) => { const F = main.meta.full, a = far.coastTex.image, u = Math.floor((x - F.minX) / (F.maxX - F.minX) * a.width), v = Math.floor((z - F.minZ) / (F.maxZ - F.minZ) * a.height); return u < 0 || v < 0 || u >= a.width || v >= a.height || a.data[v * a.width + u] < 128; };
    this.ships = ships(this.root, this.mat, this.depth, (x, z) => { for (let i = 0; i < 8; i++) if (!this.seaAt(x + Math.cos(i * .785) * 38, z + Math.sin(i * .785) * 38)) return false; return true; }); hf.setFine(makeFine(hf, { meta: d0.meta, coast: d0.splat.coast })); this.sky(); return this;
  }
  addDistrict(name, pack) {
    const meta = pack.meta, hf = this.hf, d = this.districts[name] = { meta, pack, splat: makeSplat(pack), buildings: decodeBuildings(pack) }, g = d.group = new THREE.Group(); this.root.add(g); g.add(districtGround(d, hf, this.sat, this.pack.meta.full));
    const grid = new Map(), cs = 24; d.buildings.forEach((b) => { let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (const p of b.ring) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); } b.box = [x0, z0, x1, z1]; for (let i = Math.floor(x0 / cs); i <= Math.floor(x1 / cs); i++) for (let j = Math.floor(z0 / cs); j <= Math.floor(z1 / cs); j++) { const k = i + '|' + j; (grid.get(k) || grid.set(k, []).get(k)).push(b); } }); d.grid = grid; d.detail = new FacadeDetail(this, d, g); d.grass = new GrassField(d, hf, g);
    d.solidAt = (x, z) => (grid.get(Math.floor(x / cs) + '|' + Math.floor(z / cs)) || []).find((b) => x > b.box[0] && x < b.box[2] && z > b.box[1] && z < b.box[3] && inside(b.ring, x, z));
    const cells = new Map(); d.buildings.forEach((b) => { const k = Math.floor(b.x / 260) + '|' + Math.floor(b.z / 260); (cells.get(k) || cells.set(k, []).get(k)).push(b); });
    const add = (geo) => { const me = new THREE.Mesh(geo, this.mat); me.castShadow = me.receiveShadow = true; me.customDepthMaterial = this.depth; g.add(me); return me; }; cells.forEach((l) => { const B = new Builder(); l.forEach((b) => addBuilding(B, b, hf, true)); add(B.geometry()); });
    districtLandmarks(meta, hf, add); if (ASSETS.ready) plantTrees(this, g, decodeTrees(pack), hf, treeCards); else makeTrees(decodeTrees(pack), hf, g, this.lods); furniture(this, d, hf, this.mat, this.depth, g, this.lods, (x, z) => ground(x, z, hf, meta.bridges));
  }
  get night01() { return T.ctNight.value; }
  trees(d) { return decodeTrees(d.pack); }
  /** 游戏每次重开都会新建 Scene；地图是常驻资源，搬过去即可 */
  attach(scene) {
    this.scene = scene; scene.add(this.root, this.skyG); scene.background = null; scene.fog = this.fog; scene.environment = this.env ? this.env.texture : null; scene.environmentIntensity = this.envK || .52; this.composer = null; this.lastHour = null;
    const r = this.renderer; r.toneMapping = THREE.AgXToneMapping; r.shadowMap.type = THREE.PCFShadowMap;
  }
  setQuality(q) { this.q = QUALITY[q]; this.qname = q; this.composer = null; const s = this.sun.shadow; if (s.map) { s.map.dispose(); s.map = null; } s.mapSize.setScalar(this.q.shadow); }
  dispose() { this.root.removeFromParent(); this.skyG.removeFromParent(); this.root.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); for (const k in this.districts) this.districts[k].splat.tex.dispose(); if (this.env) this.env.dispose(); this.sat.dispose(); T.ctR.value.w = 0; T.ctB.value = 0; }
  /** 地表高度（含桥面） */
  heightAt(x, z) { for (const k in this.districts) { const m = this.districts[k].meta, B = m.bounds; if (x >= B.minX && x <= B.maxX && z >= B.minZ && z <= B.maxZ) { const y = deckAt(m.bridges, x, z, 0, this.hf); if (y != null) return y; } } return this.hf.base(x, z); }
  sky() {
    const s = this.skyMesh = new Sky(); s.scale.setScalar(80000); s.frustumCulled = false; s.material.fog = false; s.material.toneMapped = true; s.material.uniforms.ctSat = { value: .86 }; s.material.fragmentShader = 'uniform float ctSat;\n' + s.material.fragmentShader.replace('#include <tonemapping_fragment>', 'gl_FragColor.rgb = max(vec3(0.), mix(vec3(dot(gl_FragColor.rgb, vec3(.3,.59,.11))), gl_FragColor.rgb, ctSat)) * .30;\n#include <tonemapping_fragment>'); this.skyG.add(s); this.sun = new THREE.DirectionalLight(0xffffff, 3); this.sun.castShadow = true; this.sun.shadow.mapSize.setScalar(this.q.shadow); this.sun.shadow.bias = -.00035; this.sun.shadow.normalBias = .12; this.sun.shadow.radius = 2; this.skyG.add(this.sun, this.sun.target); this.hemi = new THREE.HemisphereLight(0xc8d4e2, 0xa08a6c, .35); this.skyG.add(this.hemi);
    this.pmrem = new THREE.PMREMGenerator(this.renderer); this.envScene = new THREE.Scene(); this.scene.fog = this.fog = new THREE.FogExp2(0xbfd0dd, .00011);
  }
  /** hour: 0~24；rain: 0~1 */
  setTime(hour, rain = 0) {
    const a = (hour - 6) / 12 * Math.PI, el = Math.sin(a) * 62, az = 95 + (hour - 6) / 12 * 170, ph = THREE.MathUtils.degToRad(90 - el), th = THREE.MathUtils.degToRad(180 - az), dir = new THREE.Vector3().setFromSphericalCoords(1, ph, th), u = this.skyMesh.material.uniforms; dir.z = -dir.z * -1; this.dir = dir;
    const day = THREE.MathUtils.smoothstep(el, -7, 14), low = 1 - THREE.MathUtils.smoothstep(el, 4, 32); this.day = day; T.ctNight.value = 1 - THREE.MathUtils.smoothstep(el, -4, 9); T.ctWet.value = rain;
    u.sunPosition.value.copy(dir); if (u.rayleigh) u.rayleigh.value = 1 + low * 1.1; u.mieCoefficient.value = .004 + rain * .02; u.cloudCoverage.value = .38 + rain * .5; u.cloudDensity.value = .42 + rain * .45; u.cloudElevation.value = .5; u.showSunDisc.value = 1; this.applySky(day, low, rain);
  }
  applySky(day, low, rain) {
    const u = this.skyMesh.material.uniforms, night = T.ctNight.value; this.night = this.night || new THREE.Mesh(new THREE.SphereGeometry(70000, 32, 16), new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, transparent: true, uniforms: { k: { value: 0 } }, vertexShader: 'varying vec3 d; void main(){ d=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }', fragmentShader: 'varying vec3 d; uniform float k; float h(vec3 p){ return fract(sin(dot(p,vec3(12.9898,78.233,37.719)))*43758.5453); } void main(){ vec3 n=normalize(d); vec3 c=mix(vec3(.030,.040,.070),vec3(.004,.008,.022),smoothstep(-.02,.5,n.y))+vec3(.05,.030,.014)*exp(-max(n.y,0.)*9.); vec3 g=floor(n*260.); float s=step(.9972,h(g))*smoothstep(.05,.3,n.y); c+=s*h(g+3.)*.8; gl_FragColor=vec4(c,k); }' })); if (!this.night.parent) { this.night.renderOrder = -1; this.skyG.add(this.night); } this.night.material.uniforms.k.value = night * .93; this.night.visible = night > .02;
    this.sun.color.setRGB(1, .90 - low * .28, .74 - low * .46); this.sun.intensity = (.12 + 5.4 * day) * (1 - rain * .82); if (day < .06) { this.sun.color.setRGB(.55, .68, 1); this.sun.intensity = .35; this.dir.set(.35, .8, -.4).normalize(); } this.hemi.intensity = .75 - .29 * day; this.hemi.color.setRGB(.60 + .18 * day, .66 + .17 * day, .86); this.hemi.groundColor.setRGB(.52, .40, .27); const f = this.scene.fog.color; f.setRGB(.50, .62, .75).lerp(new THREE.Color(.86, .58, .38), low * .75 * day).multiplyScalar(.02 + .98 * day).lerp(new THREE.Color(.42, .46, .50).multiplyScalar(.05 + .6 * day), rain * .8); f.r += .012 * night; f.g += .014 * night; f.b += .024 * night; this.scene.fog.density = .000085 + low * .00004 + rain * .0004;
    const disc = u.showSunDisc.value; u.showSunDisc.value = 0; u.ctSat.value = .55; const p = this.skyMesh.parent; this.envScene.add(this.skyMesh); if (this.night.visible) this.envScene.add(this.night); const rt = this.pmrem.fromScene(this.envScene, 0, 1, 100000); p.add(this.skyMesh, this.night); u.showSunDisc.value = disc; u.ctSat.value = .86; if (this.env) this.env.dispose(); this.env = rt; this.scene.environment = rt.texture; this.scene.environmentIntensity = this.envK || .52;
  }
  setBase(y) { this.base = y; T.ctB.value = y; this.root.position.y = -y; }
  compose() {
    const r = this.renderer, sz = r.getSize(new THREE.Vector2()), c = this.composer = new EffectComposer(r, new THREE.WebGLRenderTarget(sz.x * r.getPixelRatio(), sz.y * r.getPixelRatio(), { type: THREE.HalfFloatType, samples: 0 }));
    const ao = this.ao = new N8AOPass(this.scene, this.camera, sz.x, sz.y); ao.configuration.gammaCorrection = false; ao.configuration.aoRadius = 5; ao.configuration.distanceFalloff = 1.2; ao.configuration.intensity = this.q.ao ? 3.2 : 0; ao.configuration.halfRes = false; ao.setQualityMode(this.q.ao ? 'Medium' : 'Performance'); ao.configuration.transparencyAware = false; c.addPass(ao);
    if (this.q.bloom) c.addPass(this.bloom = new UnrealBloomPass(new THREE.Vector2(sz.x / 2, sz.y / 2), .10, .5, 1.6)); c.addPass(new OutputPass()); c.addPass(this.grade = new ShaderPass(GRADE)); if (this.q.smaa) c.addPass(new SMAAPass()); return c;
  }
  update(dt, focus) {
    T.ctTime.value += dt; const cp = this.camera.position; if (this.skyMesh) { this.skyMesh.position.set(cp.x, 0, cp.z); this.night.position.copy(this.skyMesh.position); this.skyMesh.material.uniforms.time.value = T.ctTime.value; this.water.position.set(0, 0, 0); }
    for (const l of this.lods) { const d = Math.hypot(l.x - cp.x, l.z - cp.z, cp.y * .8); const h = d < l.d; for (const m of l.hi) m.visible = h; for (const m of l.lo) m.visible = !h && d < l.max; }
    setFrustum(this.camera); const lk = { low: .55, medium: .8, high: 1 }[this.qname]; for (const s of this.scatters) s.update(cp, lk, this.base); if (this.play && ASSETS.ready) { this.play.detail.update(cp, { low: 0, medium: 60, high: 95 }[this.qname]); this.play.grass.update(cp, { low: 0, medium: 16, high: 26 }[this.qname]); }
    for (const s of this.ships || []) { s.me.position.y = Math.sin(T.ctTime.value * .8 + s.ph) * .12; s.me.rotation.z = Math.sin(T.ctTime.value * .6 + s.ph) * .012; }
    const f = focus || cp, e = this.shadowExt, cam = this.sun.shadow.camera, tx = e * 2 / this.q.shadow; if (cam.right !== e) { cam.left = cam.bottom = -e; cam.right = cam.top = e; cam.near = 1; cam.far = e * 4 + 900; cam.updateProjectionMatrix(); } const D = e * 2 + 400; this.sun.target.position.set(Math.round(f.x / tx) * tx, f.y || 0, Math.round(f.z / tx) * tx); this.sun.position.copy(this.sun.target.position).addScaledVector(this.dir, D);
    if (this.bloom) this.bloom.strength = .025 + T.ctNight.value * .15, this.bloom.threshold = 1.6 - T.ctNight.value * .75;
  }
  /** 昼夜推进：环境贴图较贵，时间变化够大才重算 */
  tickTime(hour, rain) { if (this.lastHour == null || Math.abs(hour - this.lastHour) > .07 || rain !== this.lastRain) { this.lastHour = hour; this.lastRain = rain; this.setTime(hour, rain); } }
  resize() { this.composer = null; }
  render() { if (this.q.direct) { this.renderer.render(this.scene, this.camera); return; } if (!this.composer) this.compose(); this.composer.render(); }
}
