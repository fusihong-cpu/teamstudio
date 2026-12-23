'use strict';
// Run from B2/src: node tests/b2-dual.cjs --record=local
const fs=require('node:fs'),p=require('node:path'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {X,plans,original,stamps,fixture,prepare}=require('./b2-fixture.cjs');
const {coordinator}=require('./b2-control.cjs');
const {execute}=require('./b2-hosts.cjs');
const {inspect}=require('./b2-audit.cjs');
const {assess}=require('./b2-check.cjs');
function file(tag){
 assert(/^[a-z0-9-]{1,70}$/.test(tag));
 return p.join(X.folder(X.evidence),'b2-'+tag+'.json');
}
function save(tag,data){
 const text=JSON.stringify(data,null,2)+'\n';
 assert(!/(?:[a-z]:[\\/]|https?:\/\/|\S+@[^ ]+\.invalid|Profile \d+)/i.test(text),'report contains private fields');
 const out=file(tag);
 fs.writeFileSync(out,text,{flag:'wx',mode:0o600});
 const hash=X.sha(text);assert.equal(X.sha(X.plain(out,64*1024*1024)),hash);
 console.log(p.basename(out),hash);
 return hash;
}
async function run(root,api,f,mode){
 const dir=p.join(root,'b2-'+mode);fs.mkdirSync(dir);
 Object.assign(process.env,X.env(dir));
 const config=fixture(mode,f);
 const plan=await prepare(api,dir,config,f);
 const t=coordinator(dir,config,api);
 try{
   const execution=await execute(t,plan);
   const state=await inspect(t,plan,execution);
   const external=t.events.filter(e=>e.kind==='external').length;
   const row={mode,started:t.started,plan,hosts:execution.hosts,cloud:t.shared.summary(),external,faults:t.faults,
     ...state,events:t.events};
   const result={...row,...assess(row,config)};
   if(!result.pass)console.log('FAIL',mode,result.failed.join(','),t.faults.slice(0,2));
   return result;
 }catch(e){
   console.error('case aborted',mode,t.faults.slice(0,3));throw e;
 }
}
async function main(){
 assert.equal(process.cwd(),X.src);
 const opts=X.flags(process.argv.slice(2),['suite','only','rounds','record']);
 assert(!(opts.only&&opts.suite));
 const suite=opts.suite||'full',modes=opts.only?opts.only.split(','):plans[suite];
 assert(Array.isArray(modes)&&modes.length&&modes.every(m=>plans.full.includes(m))&&new Set(modes).size===modes.length);
 const rounds=Number(opts.rounds||1);
 assert(Number.isInteger(rounds)&&rounds>=1&&rounds<=50);
 const tag=opts.record||'run-'+randomUUID();
 const f=original(),pins=stamps(),reports=[];
 for(const s of [tag,...(rounds>1?Array.from({length:rounds},(_,i)=>tag+'-r'+(i+1)):[])])
   assert(!fs.existsSync(file(s)),'use a new record label');
 let blocked=0;
 const deny=()=>{blocked++;throw Error('coordinator external call blocked')};
 X.isolate(X.evidence,deny);
 const runners=require(X.server('runners'));
 runners.runNode=runners.codexDrive=deny;
 runners.subscribed=node=>node==='codex_main';
 const api=X.client();
 for(let round=1;round<=rounds;round++){
   const root=X.allocate(),rows=[],started=X.stamp();
   try{
     for(const mode of modes)rows.push(await run(root,api,f,mode));
     assert.deepEqual(stamps(),pins);
   }finally{X.cleanup(root)}
   const failures=rows.filter(x=>!x.pass).map(x=>x.mode);
   const summary={round,started,finished:X.stamp(),removed:!fs.existsSync(root),total:rows.length,
     passed:rows.length-failures.length,assertions:rows.reduce((n,r)=>n+Object.keys(r.expected).length,0),
     plan:X.hash(rows.map(r=>[r.mode,r.expected])),failures,external:blocked+rows.reduce((n,x)=>n+x.external,0)};
   const exit=+!!(failures.length||summary.external);
   const record=rounds===1?tag:tag+'-r'+round;
   const inputs=Object.fromEntries(['batch','same-up','same-web','same-muse','bad-gate'].map(k=>[k,fixture(k,f).def]));
   const hash=save(record,{scope:'TeamStudio dual local engines; synthetic model, browser and Drive only',node:process.version,
      ...summary,...pins,inputs,skipped:[],exit,rows});
   reports.push({...summary,record,hash,exit});
   console.log('dual',round,summary.passed+'/'+summary.total,'checks',summary.assertions,'external',summary.external,'plan',summary.plan);
   for(const r of rows.filter(r=>r.mode==='batch'||r.mode==='split'))console.log(r.mode,r.overlap,r.peaks);
 }
 if(rounds>1){
   assert(reports.every(r=>r.plan===reports[0].plan));
   save(tag,{suite,modes,rounds,reports,total:reports.reduce((v,r)=>v+r.total,0),passed:reports.reduce((v,r)=>v+r.passed,0),
     external:reports.reduce((v,r)=>v+r.external,0),exit:+reports.some(r=>r.exit)});
 }
 process.exitCode=+reports.some(r=>r.exit);
}
main().catch(e=>{console.error(e.stack);process.exitCode=2});
