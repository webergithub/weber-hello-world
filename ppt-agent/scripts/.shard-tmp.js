// 单元测试分片：node shard.js <i> <n>；按上次每项耗时（ut-times.json）分摊，让各片同时结束
const fs=require('fs'),path=require('path'),{spawnSync}=require('child_process');const [i,n]=process.argv.slice(2).map(Number);const TF=process.env.UT_TIMES;
const files=fs.readdirSync('tests').filter(f=>/\.test\.js$/.test(f)).map(f=>'tests/'+f);
const names=files.flatMap(f=>[...fs.readFileSync(f,'utf8').matchAll(/^test\((['"`])(.*?)\1/gm)].map(m=>({f,n:m[2].replace(/\\(.)/g,'$1')})));
let T={};try{T=JSON.parse(fs.readFileSync(TF,'utf8'))}catch{}
const bins=Array.from({length:n},()=>({t:0,l:[]}));for(const x of [...names].sort((a,b)=>(T[b.n]??3000)-(T[a.n]??3000))){const b=bins.reduce((p,q)=>q.t<p.t?q:p);b.t+=T[x.n]??3000;b.l.push(x);}
const mine=bins[i].l;const env={...process.env,ELECTRON_RUN_AS_NODE:'1'};delete env.NODE_OPTIONS;
const pats=mine.map(x=>'--test-name-pattern=^'+x.n.replace(/[.*+?^${}()|[\]\\\/]/g,'\\$&')+'$');
const r=spawnSync(require('electron'),['--test','--test-reporter=spec','--test-timeout=180000',...pats,...new Set(mine.map(x=>x.f))],{env,encoding:'utf8',maxBuffer:1<<28});
const o=r.stdout+r.stderr;const times={};for(const m of o.matchAll(/^\s*[✔✖] (.*) \(([\d.]+)ms\)$/gm))times[m[1]]=Math.round(+m[2]);fs.writeFileSync(`${TF}.${i}`,JSON.stringify(times));
console.log(`shard ${i}: 应跑 ${mine.length}`,(o.match(/^ℹ (pass|fail|skipped|duration_ms).*$/gm)||[]).join(' '));if(r.status)console.log(o.slice(-3500));
