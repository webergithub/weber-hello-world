import * as THREE from 'three';
import { bindTerrain, T } from './terrain.js';
import { NOISE, SURF } from './glsl.js';

export function makeSplat(pack) {
  const L = ['road', 'ped', 'green', 'coast'].map((k) => pack.grid(k)), { w, h } = L[0], d = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) { d[i * 4] = L[0].a[i]; d[i * 4 + 1] = L[1].a[i]; d[i * 4 + 2] = L[2].a[i]; d[i * 4 + 3] = L[3].a[i]; }
  const tex = new THREE.DataTexture(d, w, h); tex.magFilter = tex.minFilter = THREE.LinearFilter; tex.needsUpdate = true;
  const B = pack.meta.bounds, res = pack.meta.splatRes;
  const sample = (ch) => (x, z) => {
    const u = Math.min(w - 1.001, Math.max(0, (x - B.minX) / res - .5)), v = Math.min(h - 1.001, Math.max(0, (z - B.minZ) / res - .5)), i = u | 0, j = v | 0, f = u - i, g = v - j, o = (j * w + i) * 4 + ch;
    return ((d[o] * (1 - f) + d[o + 4] * f) * (1 - g) + (d[o + w * 4] * (1 - f) + d[o + w * 4 + 4] * f) * g - 128) / 10;
  };
  return { tex, w, h, B, res, road: sample(0), ped: sample(1), green: sample(2), coast: sample(3) };
}

/** 区块地面：道路/人行道/绿地/码头全部由有向距离场在着色器里画出，贴近看边缘依然锐利 */
export function districtGround(dist, hf, sat, full) {
  const { meta, splat } = dist, B = meta.bounds, step = 6, mat = new THREE.MeshStandardMaterial({ roughness: .92, metalness: 0 });
  mat.defines = { CT_BAKED: '' };
  mat.onBeforeCompile = (s) => {
    bindTerrain(s);
    Object.assign(s.uniforms, { tS: { value: splat.tex }, tSat: { value: sat }, uB: { value: new THREE.Vector4(B.minX, B.minZ, 1 / (splat.w * splat.res), 1 / (splat.h * splat.res)) },
      uF: { value: new THREE.Vector4(full.minX, full.minZ, 1 / (full.maxX - full.minX), 1 / (full.maxZ - full.minZ)) } });
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = position.xz;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      varying vec2 vW; uniform sampler2D tS,tSat; uniform vec4 uB,uF; uniform float ctWet,ctNight; float gRough=.92; ${NOISE}${SURF}
      vec2 tiles(vec2 p, vec2 sz, float px){ p/=sz; p.x+=.5*mod(floor(p.y),2.); vec2 f=abs(fract(p)-.5); vec2 e=(0.5-f)*sz; float g=1.-smoothstep(.012,.03+px,min(e.x,e.y)); return vec2(g, h12(floor(p))); }`)
      .replace('#include <color_fragment>', `
      vec4 sd = (texture2D(tS,(vW-uB.xy)*uB.zw)*255.-128.)/10.;
      if (sd.a < -.15) discard;
      float px = length(fwidth(vW)), nr = 1.-smoothstep(.02,.35,px), big = fbm(vW*.03), mid = vn(vW*.6), fin = vn(vW*7.);
      vec3 satc = texture2D(tSat,vec2((vW.x-uF.x)*uF.z,(vW.y-uF.y)*uF.w)).rgb; satc = pow(satc,vec3(1.05));
      vec2 tb = tiles(vW, vec2(.62,.42), px);
      vec3 stone = mix(vec3(.240,.218,.188), vec3(.185,.172,.156), big);
      float tk = ctTK*nr, pj = 1.-tk; mat2 rt = mat2(.966,.259,-.259,.966); float mixr = smoothstep(.42,.58,vn(vW*.13+4.));
      float wG0 = smoothstep(-.12,.25,sd.b+(fin-.5)*.5*nr+(mid-.5)*.7), wP0 = smoothstep(-.08,.08,sd.g), wR0 = smoothstep(-.05,.05,sd.r), wS0 = smoothstep(-2.5,-2.38,sd.r)*(1.-smoothstep(0.,.1,sd.r))*(1.-smoothstep(.2,.6,sd.b))*.92;
      vec3 c = mix(stone*(.86+.22*tb.y*nr*pj+.10*fin), satc*.55, .22) * (1.-.32*tb.x*nr*pj) * surf(6, vW/2.6, tk*(1.-wG0)*(1.-wP0)*(1.-wS0)*(1.-wR0));
      // 绿地
      float gE = sd.b + (fin-.5)*.5*nr + (mid-.5)*.7;
      vec3 grass = mix(vec3(.062,.098,.026), vec3(.135,.150,.052), clamp(big*1.3-.15+mid*.25,0.,1.)); grass = mix(grass, satc*.5, .25)*(.75+.5*fin*nr+.25*(1.-nr));
      { float w = tk*wG0*(1.-wP0)*(1.-wR0)*(1.-wS0); vec3 q = mix(surf(5, vW/3.4, w*(1.-mixr)), surf(5, vW*mat2(.6,.8,-.8,.6)/4.7, w*mixr), mixr); grass *= mix(vec3(dot(q,vec3(.33))), q, .45); }
      c = mix(c, grass, smoothstep(-.12,.25,gE));
      // 步行街与广场：花岗岩石板
      vec2 tp = tiles(vW*mat2(.966,.259,-.259,.966), vec2(.80,.40), px);
      vec3 pav = mix(vec3(.300,.272,.232), vec3(.232,.214,.190), tp.y)*(.88+.18*mid+.08*fin)*(1.-.30*tp.x*nr*pj); { vec3 q = surf(4, vW*rt/2.4, tk*wP0*(1.-wR0)); pav *= mix(vec3(dot(q,vec3(.33))), q, .5); }
      c = mix(c, pav, smoothstep(-.08,.08,sd.g));
      // 人行道（路缘外 2.4 m）与路缘石
      float side = smoothstep(-2.5,-2.38,sd.r)*(1.-smoothstep(0.,.1,sd.r))*(1.-smoothstep(.2,.6,sd.b));
      vec2 ts = tiles(vW, vec2(.4,.4), px);
      c = mix(c, vec3(.265,.250,.228)*(.84+.24*ts.y*nr*pj+.12*mid)*(1.-.25*ts.x*nr*pj)*mix(vec3(1.),surf(6, vW/1.9, tk*wS0*(1.-wP0)),.8), side*.92);
      c = mix(c, vec3(.42,.41,.39)*(.9+.15*fin), aaline(sd.r+.12,.13,px)*nr);
      // 沥青：骨料颗粒、修补块、轮迹
      float rd = smoothstep(-.05,.05,sd.r);
      float agg = h12(floor(vW*38.)), patch_ = smoothstep(.62,.66,vn(vW*.11+3.7))*.35;
      vec3 asph = vec3(.068,.069,.072)*(.86+.30*big+.22*mid) + (agg-.5)*.030*nr; asph *= 1.-patch_*.35; { vec3 q = mix(surf(3, vW/3.8, tk*wR0*(1.-mixr)), surf(3, vW*mat2(.8,-.6,.6,.8)/5.1, tk*wR0*mixr), mixr); asph *= mix(vec3(1.), q, .95) * 1.12; }
      asph = mix(asph, vec3(.045), (1.-smoothstep(.0,.03+px,abs(vn(vW*.45)-.5)*.6))*.5*nr);
      c = mix(c, asph, rd);
      // 码头压顶石
      c = mix(c, vec3(.44,.42,.385)*(.86+.2*fin), 1.-smoothstep(1.05,1.15,sd.a));
      c = mix(c, c*vec3(.55,.60,.52), (1.-smoothstep(.1,.9,sd.a))*.5);
      float pud = smoothstep(.56,.70,fbm(vW*.16+9.))*(.4+.6*rd);
      gRough = mix(mix(.93,.80,rd), mix(.42,.05,pud), ctWet); c *= mix(1., mix(.62,.40,pud), ctWet);
      diffuseColor.rgb = c;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(gRough + gN.z*.35*(1.-ctWet), .04, 1.);')
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n normal = normalize(normal + (viewMatrix * vec4(gN.x, 0., -gN.y, 0.)).xyz * .9);');
  };
  mat.customProgramCacheKey = () => 'ct-ground';
  const g = new THREE.Group(), nx = Math.ceil((B.maxX - B.minX) / step), nz = Math.ceil((B.maxZ - B.minZ) / step), CH = 72;
  for (let cz = 0; cz < nz; cz += CH) for (let cx = 0; cx < nx; cx += CH) {
    const w = Math.min(CH, nx - cx), h = Math.min(CH, nz - cz), pos = new Float32Array((w + 1) * (h + 1) * 3), nor = new Float32Array(pos.length), idx = []; let any = false;
    for (let j = 0, k = 0; j <= h; j++) for (let i = 0; i <= w; i++, k += 3) {
      const x = Math.min(B.maxX, B.minX + (cx + i) * step), z = Math.min(B.maxZ, B.minZ + (cz + j) * step), y = hf.base(x, z), e = 4;
      pos[k] = x; pos[k + 1] = y; pos[k + 2] = z;
      const a = hf.base(x - e, z) - hf.base(x + e, z), b = hf.base(x, z - e) - hf.base(x, z + e), l = Math.hypot(a, 2 * e, b); nor[k] = a / l; nor[k + 1] = 2 * e / l; nor[k + 2] = b / l;
      if (splat.coast(x, z) > -12.5) any = true;
    }
    if (!any) continue;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const x = B.minX + (cx + i + .5) * step, z = B.minZ + (cz + j + .5) * step; if (splat.coast(x, z) < -9) continue;
      const a = j * (w + 1) + i; idx.push(a, a + w + 1, a + 1, a + 1, a + w + 1, a + w + 2);
    }
    if (!idx.length) continue;
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); geo.setIndex(idx);
    const me = new THREE.Mesh(geo, mat); me.receiveShadow = true; g.add(me);
  }
  return g;
}

/** 远景地面：真实卫星影像 + 地形 */
export function farGround(pack, hf, sat, rects) {
  const m = pack.meta, F = m.full, st = 40, nx = Math.floor((F.maxX - F.minX) / st), nz = Math.floor((F.maxZ - F.minZ) / st), fc = pack.grid('fcoast');
  const ct = new THREE.DataTexture(fc.a, fc.w, fc.h, THREE.RedFormat); ct.minFilter = ct.magFilter = THREE.LinearFilter; ct.unpackAlignment = 1; ct.needsUpdate = true;
  const pos = [], nor = [], idx = [];
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
    const x = F.minX + i * st, z = F.minZ + j * st, e = 20; pos.push(x, hf.base(x, z), z);
    const a = hf.base(x - e, z) - hf.base(x + e, z), b = hf.base(x, z - e) - hf.base(x, z + e), l = Math.hypot(a, 2 * e, b); nor.push(a / l, 2 * e / l, b / l);
  }
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i; idx.push(a, a + nx + 1, a + 1, a + 1, a + nx + 1, a + nx + 2); }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); geo.setIndex(idx);
  const mat = new THREE.MeshStandardMaterial({ roughness: .96 }); mat.defines = { CT_BAKED: '' };
  const R = [0, 1].map((i) => { const r = rects[i]; return r ? new THREE.Vector4(r.minX + 1, r.minZ + 1, r.maxX - 1, r.maxZ - 1) : new THREE.Vector4(1, 1, 0, 0); });
  mat.onBeforeCompile = (s) => {
    bindTerrain(s); Object.assign(s.uniforms, { tSat: { value: sat }, tC: { value: ct }, uR: { value: R }, uF: { value: new THREE.Vector4(F.minX, F.minZ, 1 / (F.maxX - F.minX), 1 / (F.maxZ - F.minZ)) } });
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = position.xz;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec2 vW; uniform sampler2D tSat,tC; uniform vec4 uF,uR[2]; ${NOISE}`)
      .replace('#include <color_fragment>', `
      for(int i=0;i<2;i++) if (vW.x>uR[i].x&&vW.y>uR[i].y&&vW.x<uR[i].z&&vW.y<uR[i].w) discard;
      vec2 uv=(vW-uF.xy)*uF.zw; if (texture2D(tC,uv).r*255.<127.) discard;
      vec3 c=texture2D(tSat,uv).rgb; float n=fbm(vW*.05), n2=vn(vW*.45); c*= .62+.35*n+.22*n2; float green=smoothstep(.0,.05,c.g-max(c.r,c.b)*1.0);
      c=mix(c,vec3(.055,.085,.028)*(.6+.9*n2),green*.6); diffuseColor.rgb=c;`);
  };
  mat.customProgramCacheKey = () => 'ct-far';
  const me = new THREE.Mesh(geo, mat); me.receiveShadow = false; me.frustumCulled = false; return { mesh: me, coastTex: ct };
}

/** 海面 */
export function makeWater(pack, coastTex) {
  const F = pack.meta.full, N = 256, px = new Uint8Array(N * N * 4), hgt = new Float32Array(N * N);   // 可平铺波浪法线
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let k = 0; k < 46; k++) { const fx = Math.round((rnd() * 2 - 1) * 13), fz = Math.round((rnd() * 2 - 1) * 13), f = Math.hypot(fx, fz) || 1, a = 1 / Math.pow(f, 1.15), p = rnd() * 6.283; for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const q = Math.sin((fx * i + fz * j) / N * 6.28318 + p); hgt[j * N + i] += a * (1 - Math.abs(q)) * 1.2; } }
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const o = j * N + i, dx = hgt[j * N + (i + 1) % N] - hgt[j * N + (i + N - 1) % N], dz = hgt[((j + 1) % N) * N + i] - hgt[((j + N - 1) % N) * N + i]; px[o * 4] = 128 - dx * 150; px[o * 4 + 1] = 128 - dz * 150; px[o * 4 + 2] = Math.min(255, Math.max(0, hgt[o] * 26)); px[o * 4 + 3] = 255; }
  const nt = new THREE.DataTexture(px, N, N); nt.wrapS = nt.wrapT = THREE.RepeatWrapping; nt.minFilter = THREE.LinearMipmapLinearFilter; nt.magFilter = THREE.LinearFilter; nt.generateMipmaps = true; nt.anisotropy = 8; nt.needsUpdate = true;
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .1, metalness: 0, envMapIntensity: 1.25 }); mat.defines = { CT_BAKED: '' };
  mat.onBeforeCompile = (s) => {
    bindTerrain(s); Object.assign(s.uniforms, { tN: { value: nt }, tC: { value: coastTex }, uF: { value: new THREE.Vector4(F.minX, F.minZ, 1 / (F.maxX - F.minX), 1 / (F.maxZ - F.minZ)) } });
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWp;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvWp = (modelMatrix*vec4(position,1.)).xyz;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vWp; uniform sampler2D tN,tC; uniform vec4 uF; uniform float ctTime,ctNight,ctWet; vec3 wN; float wF,wD; ${NOISE}`)
      .replace('#include <color_fragment>', `
      vec2 p=vWp.xz; float t=ctTime; wD=length(vWp.xz-cameraPosition.xz);
      vec4 a=texture2D(tN,p*.0105+vec2(.9,.55)*t*.0040), b=texture2D(tN,p*.0271*mat2(.8,-.6,.6,.8)+vec2(-.6,.8)*t*.0090), d=texture2D(tN,p*.093*mat2(.5,.866,-.866,.5)+vec2(.8,.3)*t*.024), e=texture2D(tN,p*.0021+vec2(.2,-.1)*t*.0012);
      float k=1./(1.+wD*.0022); vec2 n=((a.xy-.5)*.9+(b.xy-.5)*.75+(d.xy-.5)*.55*k+(e.xy-.5)*.35)*(.34*k+.055)*(1.+ctWet*.5);
      wN=normalize(vec3(n.x,1.,n.y));
      vec2 uv=(p-uF.xy)*uF.zw; float sd=(uv.x<0.||uv.y<0.||uv.x>1.||uv.y>1.)?60.:-(texture2D(tC,uv).r*255.-128.)*.5;
      vec3 V=normalize(cameraPosition-vWp); float ndv=max(dot(wN,V),0.);
      vec3 deep=vec3(.006,.046,.066), shal=vec3(.030,.140,.145); vec3 c=mix(shal,deep,smoothstep(0.,48.,sd)); c+=vec3(.0,.035,.032)*pow(max(a.z+b.z-.7,0.),1.5)*k;
      float fo=a.z*.6+d.z*.7; wF=smoothstep(.82,1.02,fo+.34*(1.-smoothstep(0.,7.,sd)))*(1.-smoothstep(3.,16.,sd)) + smoothstep(1.08,1.2,fo+.18*vn(p*.02+t*.02))*.55*k;
      c=mix(c,vec3(.62,.68,.68),clamp(wF,0.,1.)*.8); diffuseColor.rgb=c;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(.085+.16*smoothstep(150.,3500.,wD), .75, clamp(wF,0.,1.));')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix*vec4(wN,0.)).xyz);');
  };
  mat.customProgramCacheKey = () => 'ct-water';
  const me = new THREE.Mesh(new THREE.PlaneGeometry(90000, 90000).rotateX(-Math.PI / 2), mat); me.receiveShadow = true; me.frustumCulled = false; return me;
}
