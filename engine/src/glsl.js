/** 实拍材质采样：返回相对平均色的倍率（0.3~2.2），并累积切线空间法线 */
export const SURF = `
uniform highp sampler2DArray ctTC, ctTN; uniform vec3 ctTM[8]; uniform float ctTK; vec3 gN = vec3(0.);
vec3 surf(int l, vec2 uv, float w){ if (ctTK < .5 || w <= 0.) return vec3(1.); vec3 n = texture(ctTN, vec3(uv, float(l))).rgb; gN += vec3(n.xy*2.-1.004, (n.z-.75)) * w; return mix(vec3(1.), clamp(texture(ctTC, vec3(uv, float(l))).rgb / ctTM[l], 0., 2.6), w); }
`;
export const NOISE = `
float h12(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
vec2 h22(vec2 p){ vec3 q=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973)); q+=dot(q,q.yzx+33.33); return fract((q.xx+q.yz)*q.zy); }
float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h12(i),h12(i+vec2(1,0)),f.x),mix(h12(i+vec2(0,1)),h12(i+vec2(1,1)),f.x),f.y); }
float fbm(vec2 p){ float a=.5,s=0.; for(int i=0;i<4;i++){ s+=a*vn(p); p=p*2.03+17.1; a*=.5; } return s; }
float aaline(float d,float w,float px){ return 1.-smoothstep(w-px*.5,w+px*.5+1e-4,abs(d)); }
`;
