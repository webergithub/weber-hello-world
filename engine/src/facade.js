// 程序化立面材质：一套材质画出全部建筑。aF = (开间坐标 u, 离地高度 v, 总高 H, 样式+种子)
import * as THREE from 'three';
import { bindTerrain } from './terrain.js';
import { NOISE } from './glsl.js';

export const ST = { HOUSE: 0, STONE: 1, GLASS: 2, BAZAAR: 3, PALACE: 4, MOSQUE: 5, PLAIN: 6, TILE: 7, LEAD: 8, FLAT: 9, METAL: 10, DECK: 11, GOLD: 12, LAMP: 13, TOWER: 14, WINDOW: 15 };

const VERT = `
attribute vec4 aF; varying vec4 vF; varying vec3 vC; varying vec3 vPw;
#ifdef CT_BACK
attribute vec4 aI;
#else
attribute vec3 aC;
#endif
`;
const FRAG = `
varying vec4 vF; varying vec3 vC; varying vec3 vPw; uniform float ctNight, ctWet, ctTime; float fR=.9, fM=0.; vec3 fE=vec3(0.);
${NOISE}
float box2(vec2 p, vec2 h, vec2 px){ vec2 d=abs(p)-h; vec2 s=1.-smoothstep(-px*.5-1e-4,px*.5+1e-4,d); return s.x*s.y; }
vec3 lin(vec3 c){ return pow(c,vec3(2.2)); }
vec3 facade(){
  float st=floor(vF.w+.0005), sd=floor((vF.w-st)*256.+.5); vec2 uv=vF.xy; float H=vF.z; vec3 base=lin(vC);
  vec2 px=fwidth(uv)+1e-5; float far=smoothstep(.25,1.1,max(px.x*2.2,px.y*.6));
  float grime=fbm(vec2(uv.x*1.7,uv.y*.35)+sd), fine=vn(uv*vec2(26.,11.)+sd);
  if (st>12.5 && st<13.5){ fE=base*(.15+3.2*ctNight); fR=.4; return base; }
  if (st>11.5 && st<12.5){ fM=1.; fR=.28; return vec3(.95,.66,.24); }
  if (st>9.5 && st<10.5){ fR=.42; return base; }
  if (st>14.5){ fR=.08; fE=vec3(1.,.72,.38)*ctNight*step(.45,h12(floor(uv)+sd))*.9; return vec3(.03,.045,.055); }
  if (st>10.5 && st<11.5){ // 桥面 u=横向米 v=纵向米 H=半宽
    float e=abs(uv.x); vec3 a=vec3(.070,.071,.074)*(.85+.3*fbm(uv*.12)); 
    float lane=max(aaline(e-H*.36,.09,px.x)*step(fract(uv.y/7.),.45), aaline(e-H*.66,.10,px.x)); a=mix(a,vec3(.55),lane*.75);
    float rail=max(aaline(e-1.0,.05,px.x),aaline(e-2.45,.05,px.x)); a=mix(a,vec3(.33),rail); a=mix(a,vec3(.17,.165,.155),step(e,3.1)*(1.-rail));
    vec2 q=fract(uv/vec2(.9,.6)); float j=max(1.-smoothstep(.02,.04,q.x),1.-smoothstep(.02,.05,q.y)); a=mix(a,vec3(.33,.31,.285)*(1.-.25*j)*(.9+.2*fine),smoothstep(H*.70,H*.70+.1,e)); fR=mix(.85,.3,ctWet); return a*(1.-.35*ctWet); }
  if (st>6.5 && st<7.5){ // 陶瓦
    vec2 t=uv/vec2(.30,.42); float r=.5+.5*cos(fract(t.x)*6.283); float row=fract(t.y); float id=h12(floor(t)+sd);
    vec3 c=mix(base,vec3(.30,.17,.115),.25+.45*fract(sd*.0713))*(.62+.42*id)*(.72+.40*fbm(uv*.3+sd)); float n=1.-smoothstep(.10,.75,px.x*3.); c*=mix(1.,(.52+.60*r)*(1.-.45*smoothstep(.82,1.,row)),n); c=mix(c,vec3(.13,.13,.085),smoothstep(.60,.86,fbm(uv*.7+sd*3.))*.4); fR=mix(.86,.35,ctWet); return c*(1.-.3*ctWet); }
  if (st>7.5 && st<8.5){ // 铅皮穹顶
    float r=abs(fract(uv.x)-.5); float seam=smoothstep(.44,.5,r)*(1.-far); vec3 c=base*(.82+.30*fbm(uv*vec2(2.,.6)+sd)); c=mix(c,c*vec3(.86,1.02,.96),smoothstep(.5,.8,fbm(uv*vec2(5.,.3)))); fR=.50; fM=.25; return c*(1.-.28*seam); }
  if (st>8.5 && st<9.5){ vec3 c=base*(.52+.42*fbm(uv*.35+sd))*(.92+.16*fine); vec2 q=abs(fract(uv/3.1+.5)-.5)*3.1; c*=1.-.14*(1.-smoothstep(.02,.06+px.x,min(q.x,q.y))); fR=mix(.95,.25,ctWet); return c*(1.-.35*ctWet); }
  if (st>5.5 && st<6.5){ fR=.9; return base*(.62+.30*grime)*(.95+.1*fine); }
  // ---- 墙面 ----
  vec3 wall=base*(.60+.34*grime)*(.96+.08*fine);
  float fh=st<.5?3.15:st<1.5?3.5:st<2.5?3.45:st<3.5?8.:st<4.5?4.6:st<5.5?5.2:6.5;
  float gf=(st<2.5&&H>6.)?3.7:0.; float v=uv.y-gf; float fl=floor(v/fh); vec2 c=vec2(fract(uv.x)-.5, mod(v,fh)-fh*.5); vec2 id=vec2(floor(uv.x),fl); float r1=h12(id+sd*7.3), r2=h12(id*1.7+sd*3.1+9.);
  float top=step(uv.y,H-.55)*step(0.,v)*step(v,floor((H-.5-gf)/fh)*fh+.001);
  bool masonry=(st>.5&&st<1.5)||st>2.5&&st<3.5||st>4.5;
  if (masonry){ vec2 b=uv*vec2(2.6,1.)/vec2(.82,.40); b.x+=.5*mod(floor(b.y),2.); vec2 q=fract(b); float j=max(1.-smoothstep(.0,.035+px.x*3.,min(q.x,1.-q.x)),1.-smoothstep(.0,.07+px.y*2.,min(q.y,1.-q.y))); float bn=1.-smoothstep(.12,.5,px.y);
    wall*=mix(1.,(.88+.24*h12(floor(b)+sd))*(1.-.30*j),bn); if (st>.5&&st<1.5&&sd>150.) wall=mix(wall,lin(vec3(.60,.38,.30)),step(.5,fract(uv.y/1.35))*.55); }
  float ww,wh,arch=0.,sill=0.; 
  if (st<.5){ ww=.23; wh=.86; } else if (st<1.5){ ww=.21; wh=1.02; arch=sd>90.?1.:0.; } else if (st<2.5){ ww=.47; wh=1.42; } else if (st<3.5){ ww=.18; wh=1.6; arch=1.; c.y+=.6; } else if (st<4.5){ ww=.20; wh=1.45; arch=1.; } else if (st<5.5){ ww=.155; wh=1.25; arch=1.; } else { ww=.09; wh=.85; arch=1.; }
  float asp=2.6; vec2 hw=vec2(ww,wh); vec2 q=c; 
  float win; if (arch>.5){ float ar=ww*asp; vec2 d=vec2(q.x*asp,q.y-(wh-ar)); float body=box2(vec2(q.x,q.y+ar*.5),vec2(ww,wh-ar*.5),px); float cap=(1.-smoothstep(ar-px.y,ar+px.y,length(d)))*step(0.,d.y); win=max(body,cap); } else win=box2(q,hw,px);
  float skip=st<1.5?step(.93,r2):0.; win*=top*(1.-skip);
  float frame=(arch>.5? box2(vec2(q.x,q.y),hw+vec2(.055,.16),px) : box2(q,hw+vec2(.05,.13),px))*top*(1.-skip)*(1.-win);
  if (st<2.5||st>3.5) wall=mix(wall, st>4.5? wall*1.16 : (st<.5? mix(wall,vec3(.60,.57,.52),.62) : wall*1.22), frame*(st>1.5&&st<2.5?.3:1.));
  if (st<.5||(st>3.5&&st<4.5)){ float band=1.-smoothstep(.09,.13+px.y,abs(mod(v,fh)-.06)); wall=mix(wall,wall*1.18+.02,band*step(.5,v)*.8); }
  // 窗玻璃：窗棂、窗帘、内景明暗
  vec2 w=q/hw; float mull=(st>1.5&&st<2.5)? max(aaline(abs(w.x)-.98,.05,px.x/ww),aaline(w.y+.35,.03,px.y/wh)) : max(aaline(w.x,.055,px.x/ww),aaline(w.y-.30,.04,px.y/wh)); mull*=1.-far;
  float cur=step(.60,r1)*step(.25,abs(w.x))*(1.-far);
  vec3 glass=mix(vec3(.022,.032,.040),vec3(.085,.080,.070),clamp(w.y*.3+.25,0.,1.)*r2); glass=mix(glass,vec3(.36,.33,.29),cur*.55); if (st>1.5&&st<2.5) glass=mix(vec3(.030,.055,.070),vec3(.05,.085,.10),r1)*(.7+.6*step(.5,fract(sd*.37)));
  float shade=smoothstep(.55,1.05,w.y)*.65+smoothstep(.75,1.05,-w.x)*.25; glass*=1.-shade*(1.-far);
  vec3 col=mix(wall,mix(glass,vec3(st>1.5&&st<2.5?.10:.46),mull*.9),win); float gl=win*(1.-mull)*(1.-cur*.6);
  float lit=step(r1*.999, st>4.5?.35:(st>1.5&&st<2.5?.42:.38)); vec3 warm=mix(vec3(1.,.60,.26),vec3(1.,.80,.55),r2); fE+=warm*win*(1.-mull)*lit*ctNight*(.55+.8*r2)*(1.-.35*abs(w.x));
  // 底商
  if (gf>0.&&uv.y<gf){ float shop=step(fract(sd*.173),.62); vec2 g=vec2(fract(uv.x*.5)-.5,uv.y-1.45); float gid=floor(uv.x*.5); float sw=box2(g,vec2(.43,1.32),px*vec2(.5,1.)); float gm=max(aaline(abs(g.x)-.14,.008,px.x*.5),aaline(g.y-.75,.04,px.y)); float h=h12(vec2(gid,sd)); 
    vec3 sign_=.5+.5*cos(6.283*(h+vec3(0.,.33,.67))); sign_=lin(mix(sign_,vec3(.72,.68,.60),step(.42,fract(h*7.)))*.55+.06); float sb=box2(vec2(g.x,uv.y-3.12),vec2(.46,.30),px*vec2(.5,1.));
    vec2 gs=vec2(uv.x*3.2+sd,uv.y*2.2); float goods=h12(floor(gs)); vec2 gf_=fract(gs)-.5; float it=(1.-smoothstep(.30,.42,abs(gf_.x)))*step(gf_.y,-.05+.4*goods)*step(uv.y,2.1); vec3 gc=.5+.5*cos(6.283*(goods*3.+vec3(0.,.25,.55))); vec3 in_=vec3(.040,.034,.028)+.05*smoothstep(1.2,2.7,uv.y); in_=mix(in_,gc*vec3(.20,.16,.12)+.02,it*(1.-far)); in_=mix(in_,vec3(.16,.13,.10),(1.-smoothstep(.02,.06,abs(fract(gs.y)-.02)))*step(uv.y,2.2)*(1.-far)); vec3 s=mix(wall*.80,in_,sw); s=mix(s,vec3(.09),sw*gm); s=mix(s,sign_,sb);
    vec3 door=mix(wall*.92,lin(vec3(.30,.19,.12)),box2(vec2(fract(uv.x*.5)-.5,uv.y-1.15),vec2(.13,1.15),px)); 
    col=mix(door,s,shop); gl=mix(0.,sw*(1.-gm),shop); fE=shop*(vec3(1.,.72,.42)*sw*(1.-gm)*ctNight*(.7+.9*h)+sign_*sb*ctNight*1.6);
    col*=1.-.3*smoothstep(3.42,3.7,uv.y); }
  col*=mix(1.,.72+.28*smoothstep(0.,2.6,uv.y),st>4.5?.5:1.);                              // 墙脚污渍/接触阴影
  col=mix(col,wall*1.12,(1.-smoothstep(.0,px.y+.02,abs(uv.y-(H-.22))-.20))*.7);         // 檐口
  col*=1.-.35*(1.-smoothstep(0.,.35,abs(uv.y-(H-.62))))*step(uv.y,H-.45);
  fR=mix(.88,.07,gl); return col;
}`;

export function facadeMaterial(baked = true, back = false) {
  const m = new THREE.MeshStandardMaterial({ roughness: .9, metalness: 0, envMapIntensity: 1 }); if (baked) m.defines = { ...m.defines, CT_BAKED: '' }; if (back) m.defines.CT_BACK = '';
  m.onBeforeCompile = (s) => {
    bindTerrain(s);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>' + VERT).replace('#include <begin_vertex>', `#include <begin_vertex>
      vF=aF;
      #ifdef CT_BACK
        vec3 iS=vec3(length(instanceMatrix[0].xyz),length(instanceMatrix[1].xyz),length(instanceMatrix[2].xyz)); vC=aI.rgb;
        if (aF.w<.5){ vF.x=aF.x*max(1.,floor((abs(normal.x)>.5?iS.z:iS.x)/2.7)); vF.y=position.y*iS.y; vF.z=iS.y; vF.w=aI.w; } else { vF=vec4(aF.xy*vec2(aF.z>.5?iS.z:iS.x,max(iS.x,iS.z)*.5),0.,aF.w+fract(aI.w)); }
      #else
        vC=aC;
      #endif`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>' + FRAG)
      .replace('#include <color_fragment>', 'diffuseColor.rgb=facade();')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor=fR;').replace('#include <metalnessmap_fragment>', 'float metalnessFactor=fM;')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance+=fE;');
  };
  m.customProgramCacheKey = () => 'ct-facade'; return m;
}
export function bakedDepth() { const d = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }); d.defines = { ...d.defines, CT_BAKED: '' }; return d; }
