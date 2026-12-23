'use strict';
const fs=require('node:fs'),p=require('node:path'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {X,commonUp,combined,crash,recoverable,uncertain}=require('./b2-fixture.cjs');
const {SimulatedLoss}=require('./b2-cloud.cjs');
const target=p.join(__dirname,'b2-worker.cjs');
function spawnHost(t,worker){
 const {dir,mode}=t;
 assert(process.cwd()===X.src&&/^[LR][12]$/.test(worker));
 X.safeRoot(p.dirname(dir));X.folder(dir);X.plain(target);
 const child=spawn(process.execPath,['--max-old-space-size=128',target,dir,worker],{
   cwd:dir,env:X.env(dir),shell:false,windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
 const actor={worker,pid:child.pid};
 t.alive.add(child.pid);
 let output='',report,boot,ok,startError;
 const ready=new Promise(resolve=>{ok=resolve});
 const guard=setTimeout(()=>{if(child.exitCode===null)child.kill()},40000);
 for(const s of [child.stdout,child.stderr])s.on('data',chunk=>{output=(output+chunk).slice(0,720)});
 child.on('error',err=>{startError=err;ok(false)});
 function send(m){
   if(child.connected)child.send(m,e=>{if(e)t.faults.push(worker+' IPC closed')});
 }
 child.on('message',m=>{
   if(m.ready){boot=m;ok(true);t.mark(actor,'ready',{revision:m.revision});return}
   if(m.done){report=m;return}
   if(m.denied){t.mark(actor,'external');return}
   if(!Number.isInteger(m.key)){t.faults.push('unexpected process message');return}
   t.handle(actor,m).then(result=>send({reply:m.key,result}),err=>{
     if(!(err instanceof SimulatedLoss))t.faults.push([worker,m.op,err.message.slice(0,140)].join(' '));
     send({reply:m.key,error:err.message});
   });
 });
 const close=new Promise(resolve=>child.once('close',code=>{
   clearTimeout(guard);
   t.alive.delete(child.pid);ok(false);
   const side=t.events.find(x=>x.kind==='exit'&&x.worker===worker)?.side;
   t.mark(actor,'host-exit',{code,side});
   const injected=worker==='L1'&&crash[mode];
   if(code!==(injected||0)||startError||output||!boot||(!injected&&!report)){
     t.faults.push(worker+' unexpected exit '+code+' '+(output||startError?.message||'').replaceAll(dir,'<test>').replaceAll(X.src,'<src>').slice(0,470));
   }
   resolve({...actor,code,revision:boot?.revision,external:report?.external||0,...report?.result});
 }));
 return {worker,ready,close,run:args=>send({launch:args}),snapshot:()=>boot,stop:()=>{if(child.exitCode===null)child.kill()}};
}
async function batch(t,plan,work){
 const hosts=work.map(x=>spawnHost(t,x[0]));
 try{
   assert((await Promise.all(hosts.map(w=>w.ready))).every(Boolean),'host boot failed');
   for(const host of hosts){
     const data=host.snapshot();
     assert.equal(data.revision,plan.revision);
     assert.equal(data.teams,plan.loaded);
     assert.equal(data.listed,plan.listed);
   }
   t.mark({},'barrier',{workers:hosts.map(w=>w.worker)});
   if(work[0][0]==='L1'&&commonUp(t.mode)){
     hosts[1].run(work[1][1]);
     await t.requireState(()=>t.has('B','up'),'B begins shared upstream');
     hosts[0].run(work[0][1]);
   }else for(let i=0;i<hosts.length;i++)hosts[i].run(work[i][1]);
   return await Promise.all(hosts.map(x=>x.close));
 }finally{
   for(const w of hosts)w.stop();
   await Promise.all(hosts.map(x=>x.close));
 }
}
async function execute(t,plan){
 const {mode,events,api}=t;
 const tasks=[['L1',plan.requests[0]]];
 if(mode==='same-request')tasks.push(['L2',plan.requests[0]]);
 else if(!combined.includes(mode))tasks.push(['L2',plan.requests[1]]);
 const hosts=await batch(t,plan,tasks);
 const original=events.flatMap(x=>x.kind==='launched'?x.launched:[]).find(j=>j.side==='A')?.id;
 const audit={};
 if([...recoverable,...uncertain].includes(mode)&&original){
   const prior=p.join(t.jobDir,original,'status.json');
   const before=X.sha(X.plain(prior));
   audit.before=api.ok(await api.call('team_status',{id:original})).status;
   if(mode==='late-recover')t.shared.publish('A');
   const req={id:original,stage:2,index:0};
   const recovery=[['R1',req]];
   if(recoverable.includes(mode))recovery.push(['R2',req]);
   hosts.push(...await batch(t,plan,recovery));
   audit.unchanged=before===X.sha(X.plain(prior));
   const f=p.join(t.jobDir,original,'recovery-2-0.json');
   if(fs.existsSync(f))audit.claim=X.read(f).id;
 }
 return {hosts,audit,original};
}
module.exports={execute};
