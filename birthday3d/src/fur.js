/* The plush look: real fur made of shells (the same skin drawn several times, a little further out each time,
   with only the hairs kept), plus a soft rim of light. Every plush part can be poked: it dents and springs back. */
import * as THREE from 'three';

export const Q = { level: 'high', shells: 16, soft: 7, shadow: 2048, grid: 1, dpr: 1.75, photo: 1600 };
const TIERS = {
  high: { shells: 16, soft: 7, shadow: 2048, dpr: 1.75, photo: 1600, grid: 1 },
  mid: { shells: 9, soft: 4, shadow: 1024, dpr: 1.25, photo: 1280, grid: 1.2 },
  low: { shells: 4, soft: 2, shadow: 0, dpr: 0.8, photo: 1024, grid: 1.5 }
};
const furs = new Set();
export function setQuality(level) {
  Object.assign(Q, TIERS[level], { level });
  furs.forEach(m => { m.geometry.instanceCount = m.userData.soft ? Math.min(Q.soft, m.userData.max) : Math.min(Q.shells, m.userData.max); m.visible = m.geometry.instanceCount > 0; m.material.userData.u.uN.value = Math.max(1, m.geometry.instanceCount); });
}
export const wind = { value: new THREE.Vector3() }, clock = { value: 0 };

const HEAD = `
uniform vec3 uPoke; uniform float uDent; uniform float uDentR; varying vec3 vP;
#ifdef FUR
attribute float aShell; uniform float uLen; uniform float uN; uniform vec3 uWind; uniform float uTime; varying float vH;
#endif
`;
const VERT = `
vP = position;
#ifdef FUR
vH = (aShell + 1.) / uN;
transformed += normal * uLen * vH;
transformed += (uWind + vec3(sin(uTime * 1.3 + position.y * 3.), -.55, cos(uTime * 1.1 + position.x * 3.)) * vec3(.12, 1., .12)) * uLen * vH * vH * .5;
#endif
{ vec3 pd = position - uPoke; float dn = exp(-dot(pd, pd) / (uDentR * uDentR)); transformed -= normal * uDent * dn; }
`;
const FRAG_HEAD = `
varying vec3 vP; uniform vec3 uRim; uniform float uRimAmt; uniform float uGlow;
#ifdef FUR
uniform float uDensity; varying float vH;
float h13(vec3 p){ p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
#endif
`;
const FRAG_CUT = `
#ifdef FUR
{ vec3 q = mat3(.80, .36, -.48, -.60, .48, -.64, 0., .80, .60) * vP * uDensity * 1.75; q += sin(q.yzx * .37) * .45; vec3 c = floor(q), l = fract(q) - .5; float r = h13(c);
  l += (vec3(h13(c + 7.), h13(c + 13.), h13(c + 29.)) - .5) * .7;
  float tall = .45 + .55 * r;
  if (vH > tall || length(l) > .68 * (1. - vH / tall * .8)) discard;
  diffuseColor.rgb *= mix(.90, 1.10, vH) * (.94 + .12 * r); }
#endif
`;
const FRAG_RIM = `
{ float f = 1. - clamp(dot(normalize(vViewPosition), normal), 0., 1.); outgoingLight += uRim * diffuseColor.rgb * uRimAmt * f * f; outgoingLight += diffuseColor.rgb * uGlow; }
#include <opaque_fragment>
`;
export function plushMaterial(o = {}) {
  const m = new THREE.MeshLambertMaterial({ color: o.color || 0xffffff, vertexColors: !!o.vertexColors });
  const u = m.userData.u = {
    uPoke: { value: new THREE.Vector3(0, 99, 0) }, uDent: { value: 0 }, uDentR: { value: o.dentR || 0.34 },
    uRim: { value: new THREE.Color(o.rim || 0xfff4e6) }, uRimAmt: { value: o.rimAmt == null ? 0.42 : o.rimAmt }, uGlow: { value: o.glow || 0 },
    uLen: { value: o.len || 0.09 }, uN: { value: Q.shells }, uDensity: { value: o.density || 26 }, uWind: wind, uTime: clock
  };
  if (o.fur) m.defines = { FUR: 1 };
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, u);
    s.vertexShader = HEAD + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n' + VERT);
    s.fragmentShader = FRAG_HEAD + s.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n' + FRAG_CUT).replace('#include <opaque_fragment>', FRAG_RIM);
  };
  m.customProgramCacheKey = () => 'plush' + (o.fur ? 'F' : '');
  return m;
}
/* skin + fur as one object. o: color, vertexColors, len, density, soft (cotton: fewer layers), noFur */
export function plush(geo, o = {}) {
  const g = new THREE.Group(), skin = new THREE.Mesh(geo, plushMaterial(o));
  skin.castShadow = o.cast !== false; skin.receiveShadow = true; g.add(skin); g.skin = skin; g.mats = [skin.material];
  if (!o.noFur) {
    const max = o.soft ? TIERS.high.soft : TIERS.high.shells, ig = new THREE.InstancedBufferGeometry();
    ig.index = geo.index; Object.keys(geo.attributes).forEach(k => ig.setAttribute(k, geo.attributes[k]));
    ig.setAttribute('aShell', new THREE.InstancedBufferAttribute(new Float32Array(max).map((_, i) => i), 1));
    ig.boundingSphere = geo.boundingSphere;
    const fur = new THREE.Mesh(ig, plushMaterial(Object.assign({}, o, { fur: true })));
    fur.receiveShadow = true; fur.userData.soft = !!o.soft; fur.userData.max = max; fur.raycast = () => {};
    furs.add(fur); g.add(fur); g.fur = fur; g.mats.push(fur.material);
    ig.instanceCount = o.soft ? Q.soft : Q.shells; fur.visible = ig.instanceCount > 0; fur.material.userData.u.uN.value = Math.max(1, ig.instanceCount);
  }
  g.dent = (p, a) => g.mats.forEach(m => { if (p) m.userData.u.uPoke.value.copy(p); m.userData.u.uDent.value = a; });
  g.glow = v => g.mats.forEach(m => { m.userData.u.uGlow.value = v; });
  return g;
}
export const felt = (color, o = {}) => plushMaterial(Object.assign({ color, rimAmt: 0.3 }, o));
export function forget(root) { root.traverse(n => { if (furs.has(n)) furs.delete(n); }); }
