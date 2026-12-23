'use strict';
// One command tests the four real stages, isolated failures and OS process races.
const p=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const X=require('./b-next-base.cjs');
const workerFile=p.join(__dirname,'b-next-worker.cjs');
const {assess,scenarios}=require('./b-next-expect.cjs');
function start(dir,phase,key){
 X.safeRoot(p.dirname(dir));X.folder(dir);
 assert.equal(fs.realpathSync.native(workerFile),workerFile);
 assert(['start','recover','audit'].includes(phase)&&[0,1,2,3,4].includes(key));
 const child=spawn(process.execPath,['--max-old-space-size=96',workerFile,dir,phase,String(key)],{
   cwd:dir,env:X.env(dir),stdio:['ignore','pipe','pipe','ipc'],windowsHide:true,shell:false});
 let ready=false,release,output='',result,error;
 const opening=new Promise(resolve=>{release=resolve});
 const guard=setTimeout(()=>{if(child.exitCode===null)child.kill()},90000);
 for(const stream of [child.stdout,child.stderr])stream.on('data',s=>{output=(output+s).slice(0,620)});
 child.on('message',m=>{
   if(m.ready){ready=true;release(true)}
   if(m.result)result=m.result;
 });
 child.once('error',e=>{error=e;release(false)});
 const close=new Promise(resolve=>child.once('close',code=>{
   clearTimeout(guard);if(!ready)release(false);resolve({code,output,result,error});
 }));
 return {opening,go:msg=>child.send({go:true,...msg}),close};
}
async function step(dir,phase,keys,msg={},crash){
 const group=keys.map(key=>start(dir,phase,key));
 const ready=await Promise.all(group.map(w=>w.opening));
 for(const [i,w] of group.entries())if(ready[i])w.go(msg);
 const values=await Promise.all(group.map(w=>w.close));
 return values.map((v,i)=>{
   if(v.error||v.output||!ready[i]||v.code!==(crash||0)){
     throw Error([phase,keys[i],'exit',v.code,v.error?.message,v.output].join(' ').replaceAll(dir,'<test>'));
   }
   const res=crash?X.read(p.join(dir,'interruption-'+keys[i]+'.json')):v.result;
   assert(res&&res.phase===phase&&+res.worker===keys[i]);
   assert.equal(res.counts.external,0);return {...res,code:v.code};
 });
}
async function runCase(root,f,mode){
 const dir=p.join(root,'case-'+mode);fs.mkdirSync(dir);
 X.put(p.join(dir,'case.json'),{mode,spec:f.spec,panel:f.panel});
 fs.writeFileSync(p.join(dir,'timeline.tsv'),f.bytes,{flag:'wx'});
 const crash={'web-chain':41,'web-exit':41,'web-stale-id':41,'exit-queue':42,'exit-done-only':42,'race-timeout':42,'exit-upload':43,
   'exit-state':44,'exit-after-file':45,'gate-exit':46}[mode];
 const [first]=await step(dir,'start',[0],{},crash);
 const phases=[first];
 const witness={};
 if(crash||mode==='unknown'||mode==='pending-late'){
   const id=first.id||first.job.id,stage=mode.startsWith('web-')?1:2;
   const folder=p.join(dir,'TeamStudioLocal','jobs',id);
   const seal=()=>X.sha(X.plain(p.join(folder,'status.json')));
   const queue=p.join(dir,'queue.snapshot.json');
   const state=fs.existsSync(queue)&&X.sha(X.plain(queue));
   if(mode==='web-stale-id'){
     const s=p.join(folder,'status.json'),saved=X.read(s),role=saved.job.stages[1].roles[0];
     assert.match(role.taskOrder,/^TSX-/);
     role.taskOrder='TSX-01010101-0202-4303-8404-050505050505';
     fs.writeFileSync(s,JSON.stringify(saved));witness.staleWebOrder=true;
   }
   const before=seal();
   if(mode==='web-chain'||mode==='pending-late'){
     // A fresh OS process attempts the first recovery. The web recovery
     // crashes at Drive confirmation. A pending recovery sees no receipt.
     const chain=mode==='web-chain';
     const [bridge]=await step(dir,'recover',[4],{id,stage},chain?42:undefined);
     phases.push(bridge);
     const next=chain?{id:bridge.id,stage:2,ancestor:id}:{id,stage:2};
     const latest=p.join(dir,'TeamStudioLocal','jobs',next.id,'status.json');
     const middle=X.sha(X.plain(latest)),queued=X.sha(X.plain(queue));
     phases.push(...await step(dir,'recover',[1,2],next));
     phases.push(...await step(dir,'audit',[3],next));
     witness.middleUnchanged=X.sha(X.plain(latest))===middle;
     witness.queueUnchanged=X.sha(X.plain(queue))===queued;
   }else if(crash&&mode!=='gate-exit'){
     const jobs=await step(dir,'recover',[1,2],{id,stage});phases.push(...jobs);
   }else if(mode==='unknown'){
     phases.push(...await step(dir,'recover',[1],{id,stage}));
   }
   if(!['unknown','web-chain','pending-late'].includes(mode))phases.push(...await step(dir,'audit',[3],{id,stage}));
   witness.parentUnchanged=before===seal();
   if(state)witness.queueUnchanged=state===X.sha(X.plain(queue));
 }
 return {mode,phases,witness,...assess(mode,phases,witness,f)};
}
async function main(){
 const opts=X.flags(process.argv.slice(2),['spec','timeline','record','only','team','request']);
 const f=X.fixture(opts,require('./b-next-panel.cjs').capture(opts)),modes=opts.only?opts.only.split(','):scenarios;
 assert(modes.every(m=>scenarios.includes(m))&&new Set(modes).size===modes.length);
 const inputs=X.inputs(),root=X.allocate(),rows=[];
 let external=0;
 X.isolate(root,()=>{external++;throw Error('unexpected external operation')});
 const started=X.stamp();
 try{
   for(const mode of modes){
     const row=await runCase(root,f,mode);rows.push(row);
     if(!row.pass)console.log('FAIL',mode,row.failed.join(','));
   }
   assert.deepEqual(X.inputs(),inputs);
 }finally{X.cleanup(root)}
 const failures=rows.filter(x=>!x.pass).map(x=>x.mode);
 const report={scope:'Local TeamStudio + simulated text, web task spaces and Drive. No external services.',started,finished:X.stamp(),
   ...inputs,host:process.platform,node:process.version,input:f.info,
   plan:X.hash(rows.map(x=>[x.mode,x.expected])),rows,total:rows.length,passed:rows.length-failures.length,
   assertions:rows.reduce((n,x)=>n+Object.keys(x.expected).length,0),failures,skipped:[],
   removed:!fs.existsSync(root),external:external+rows.reduce((n,x)=>n+x.counts.external,0),exit:+!!failures.length};
 assert.equal(report.external,0);X.report(opts.record,report);
 console.log('four-stage',report.passed+'/'+report.total,'checks',report.assertions,'external',report.external,'plan',report.plan);
 for(const item of rows.filter(x=>['ok','exit-queue','race-timeout'].includes(x.mode)))
   console.log(item.mode,JSON.stringify(item.counts),item.phases.filter(x=>x.phase==='recover').map(x=>x.outcome).join('/'));
 process.exitCode=report.exit;
}
main().catch(e=>{console.error(e.stack);process.exitCode=2});
