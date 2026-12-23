'use strict';
// Observe the real queue tickets. Barriers delay only the simulated providers.
// They never grant a turn, modify a ticket or unblock a production lock.
const fs=require('node:fs'),p=require('node:path'),assert=require('node:assert/strict');
const {X,sides,commonUp,commonWeb,commonMuse,cold,rootLock}=require('./b2-fixture.cjs');
const {service}=require('./b2-cloud.cjs');
const parallel=['batch','split','reverse','same-request'];
const gated=['gate-exit','gate-timeout','gate-late','gate-reject','gate-conflict'];
function coordinator(dir,config,api){
 const {mode,def}=config,events=[],faults=[],alive=new Set(),start=performance.now(),openedAt=X.stamp();
 const seen=(side,kind)=>events.find(x=>x.side===side&&x.kind===kind);
 const has=(side,kind)=>!!seen(side,kind);
 function mark(actor,kind,info={}){
   const ms=+(performance.now()-start).toFixed(3);
   events.push({seq:events.length+1,ms,...actor,kind,...info});
 }
 const until=async (predicate,ms=7000)=>{
   const limit=performance.now()+ms;
   while(!predicate()){
     if(performance.now()>limit)return false;
     await X.delay(5);
   }
   return true;
 };
 async function requireState(fn,label){
   if(!await until(fn)){faults.push(label);throw Error('rendezvous not reached: '+label)}
 }
 const jobDir=p.join(dir,'TeamStudioLocal','jobs');
 function queue(key){
   const path=p.join(jobDir,'queue-'+key);
   if(!fs.existsSync(path))return [];
   return fs.readdirSync(path).flatMap(f=>{
     const m=/^(\d{12})-(\d+)-[0-9a-f-]+$/.exec(f);
     return m&&alive.has(+m[2])?[{ticket:+m[1],pid:+m[2]}]:[];
   });
 }
 async function two(actor,key){
   await requireState(()=>queue(key).length>=2,key+' two tickets');
   mark(actor,'contended',{queue:key,tickets:queue(key)});
 }
 async function cancelA(actor,reason,wait=true){
   const launch=events.flatMap(e=>e.kind==='launched'?e.launched:[]).find(j=>j.side==='A');
   assert(launch?.id);
   const job=api.ok(await api.call('team_status',{id:launch.id}));
   const a=api.ok(await api.call('cancel_team_run',{id:launch.id}));
   mark(actor,'cancel-requested',{target:launch.id,reason,accepted:a.cancelRequested===true,
     before:job.stages.map(s=>s.roles[0].status),intakes:job.stages.map(s=>!!s.roles[0].intake)});
   if(wait)await requireState(()=>has('A','terminal'),'A observes cancellation');
 }
 async function onWindow(actor){
   if(events.filter(e=>e.kind==='window').length!==1)return;
   if(parallel.includes(mode)||mode==='cancel-window')await two(actor,'ego_surface');
   if(commonWeb(mode))await two(actor,'gemini_web2');
   if(mode==='cancel-window'){assert.equal(actor.side,'B');await cancelA(actor,'ego_surface')}
 }
 async function onRoot(actor){
   // Wait for an observable race, including the old uncoordinated double
   // create. The simulator never acquires a directory ticket itself.
   await until(()=>queue(rootLock).length>=2||(has('A','create-root')&&has('B','create-root')),2000);
   if(queue(rootLock).length>=2){
     await two(actor,rootLock);
     if(mode==='cancel-folder'||mode==='cancel-wakeup'){
       assert.equal(actor.side,'B');
       await cancelA(actor,rootLock,mode==='cancel-folder');
     }
   }
 }
 const shared=service({dir,mode,def,mark,has,until,requireState,onWindow,onRoot,cancelA});
 async function onEvent(actor,data){
   const {side,worker}=actor,{kind,...detail}=data;
   mark(actor,kind,detail);
   if(worker.startsWith('R')){
     if(mode==='pending-late'&&side==='A'&&kind==='waiting')shared.publish('A');
     return;
   }
   if(kind==='up'){
     if(commonUp(mode)){
       if(side==='B'){
         await two(actor,'codebuddy');
         if(mode==='cancel-up')await cancelA(actor,'codebuddy');
       }
     }else if(mode!=='startup'){
       await requireState(()=>sides.every(s=>has(s,'up')),'parallel entry');
       mark(actor,'up-rendezvous');
     }
   }
   if(kind==='dispatch'){
     if(mode==='cancel-window'&&side==='A')await requireState(()=>has('B','window'),'B owns the window');
     if(mode==='wrong-login'&&side==='A')await requireState(()=>has('B','web-receipt'),'B completed web');
   }
   if(kind==='muse'){
     if(parallel.includes(mode)||cold(mode)||mode==='slow-setup'){
       await requireState(()=>sides.every(s=>has(s,'muse')),'both independent Muse slots');
       mark(actor,'muse-rendezvous');
     }
     if(mode==='slow-setup'&&side==='B')await requireState(()=>has('A','slot-provision'),'A provisioning another slot');
     if(commonMuse(mode)&&events.filter(e=>e.kind==='muse').length===1)await two(actor,'muse_web1');
     if(side==='B'&&['exit-queue','exit-accepted','pending-late'].includes(mode))
       await requireState(()=>has('A','host-exit'),'A process gone while B active');
     if(side==='B'&&gated.includes(mode))await requireState(()=>has('A','gate'),'A at gate');
     if(side==='B'&&['late-live','cancel-receipt'].includes(mode))
       await requireState(()=>has('A','waiting'),'A still waiting for Drive');
     if(side==='A'&&mode==='cancel-gate')await requireState(()=>has('B','gate'),'B at gate');
   }
   if(kind==='waiting'&&side==='A'){
     if(mode==='late-live'){
       await requireState(()=>has('B','terminal'),'B completes before A receives');
       shared.publish('A');
     }else if(mode==='cancel-receipt'){
       const result=api.ok(await api.call('cancel_team_run',{id:actor.id}));
       mark(actor,'cancel-requested',{target:actor.id,reason:'pending',accepted:result.cancelRequested===true});
       await X.delay(320);
     }
   }
   if(kind==='gate'){
     if(parallel.includes(mode)&&events.filter(e=>e.kind==='gate').length===1)await two(actor,'doubao');
     if(gated.includes(mode)&&side==='A')await two(actor,'doubao');
     if(mode==='cancel-gate'&&side==='B'){
       await two(actor,'doubao');
       await cancelA(actor,'doubao');
     }
   }
 }
 async function handle(base,m){
   const {op,data}=m;
   if(['submit','refused','launched','terminal'].includes(op)){mark(base,op,data);return {}}
   const {side,id,...body}=data;
   assert(sides.includes(side)&&id);
   const actor={...base,side,id};
   if(op==='event'){await onEvent(actor,body);return {}}
   return shared.ask(actor,op,body);
 }
 return {mode,dir,config,api,events,alive,started:openedAt,mark,has,handle,shared,faults,jobDir,requireState};
}
module.exports={coordinator,parallel,gated};
