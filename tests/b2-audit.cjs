'use strict';
// Observe evidence after the engine hosts have exited. No test assigns a
// status, creates a ticket, or manufactures a local receipt or a verdict.
const fs=require('node:fs'),p=require('node:path'),assert=require('node:assert/strict');
const {X,sides,guid,preflight,recoverable}=require('./b2-fixture.cjs');
function measure(events,end){
 const intervals=[],active=[],peaks={};
 const finish=(x,e,reason)=>{
   x.end=e.ms;x.duration=+(e.ms-x.start).toFixed(3);x.reason=reason;
   active.splice(active.indexOf(x),1);
 };
 for(const ev of events){
   if(ev.kind==='host-exit'){
     for(const x of [...active])if(x.worker===ev.worker)finish(x,ev,x.resource==='ego_surface'?'window-held':'host-exit');
     continue;
   }
   if(!ev.resource)continue;
   if(ev.kind==='release'){
     const start=active.find(x=>x.worker===ev.worker&&x.resource===ev.resource&&x.id===ev.id&&x.kind===ev.kindOf);
     assert(start,'release without matching provider entry');
     finish(start,ev,'returned');
   }else{
     const x={side:ev.side,id:ev.id,worker:ev.worker,kind:ev.kind,resource:ev.resource,start:ev.ms};
     intervals.push(x);active.push(x);
     peaks[x.resource]=Math.max(peaks[x.resource]||0,active.filter(a=>a.resource===x.resource).length);
     if(x.kind==='window'){
       x.channel='gemini_web'+ev.slot;
       peaks[x.channel]=Math.max(peaks[x.channel]||0,active.filter(a=>a.channel===x.channel).length);
     }
     peaks.all=Math.max(peaks.all||0,active.length);
   }
 }
 assert(!active.length);
 const overlap={};
 for(const kind of ['up','dispatch','window','muse','gate']){
   const pairs=sides.map(side=>intervals.find(x=>x.side===side&&x.kind===kind));
   overlap[kind]=pairs.every(Boolean)?+Math.max(0,Math.min(...pairs.map(x=>x.end))-Math.max(...pairs.map(x=>x.start))).toFixed(3):0;
 }
 const counts={};
 const names=['up','dispatch','window','web','web-read','web-receipt','muse','enqueue','fixed','upload','enqueued',
   'reconcile','poll','verified','receive','gate','write'];
 for(const side of sides){
   const rows=events.filter(ev=>ev.side===side);
   counts[side]=Object.fromEntries(names.map(k=>[k,rows.filter(e=>e.kind===k).length]));
   counts[side].approved=rows.filter(e=>e.kind==='terminal'&&e.verdict==='approve').length;
 }
 return {peaks,overlap,intervals,counts,durationMs:+end.toFixed(3)};
}
async function inspect(t,plan,execution){
 const {api,mode,jobDir,dir,events,def}= {...t,...t.config};
 const {call,ok}=api;
 const local=p.join(dir,'TeamStudioLocal');
 const files=fs.readdirSync(local).filter(n=>/^relay-request-.*\.json$/.test(n)).sort();
 const issued=files.map(name=>{
   const request=name.slice(14,-5),saved=X.read(p.join(local,name));
   const original=plan.requests.find(r=>r.request===request);
   return {request,valid:!!original&&X.equal(saved.routes,original.routes)};
 });
 const ids=()=>fs.existsSync(jobDir)?fs.readdirSync(jobDir).filter(id=>guid.test(id)).sort():[];
 const before=ids(),jobs=[];
 for(const id of before){
   const folder=p.join(jobDir,id),job=ok(await call('team_status',{id}));
   const trace=ok(await call('team_trace',{id}));
   const file=p.join(folder,'status.json'),raw=X.read(file);
   const side=sides.find(k=>def[k].team.id===job.teamId);
   assert(side&&raw.job.id===id);
   const roles=job.stages.map(s=>s.roles[0]),m=roles[2],gate=roles[3];
   const seat=p.join(folder,'stage-2-role-0');
   let physical;
   if(m.artifact){
     const bytes=X.plain(p.join(seat,def[side].slot+'.artifact.bin'));
     const info=X.read(p.join(seat,'muse-receipt.json'));
     physical={bytes:bytes.length,sha:X.sha(bytes),matches:bytes.toString()===def[side].tsv,remote:info.remoteFileId,
       order:info.orderId,ref:info.ref,slot:info.slot,digest:X.sha(info.text)===info.sha256};
   }
   const a=m.artifact,receipt=m.cloudReceipt;
   jobs.push({id,side,team:job.teamId,parent:job.parent?.id,owner:raw.owner,status:job.status,stored:raw.job.status,
     ownerExited:!!job.ownerExited,statusHash:X.sha(X.plain(file)),gateTaken:fs.existsSync(p.join(folder,'take-3-0.json')),
     gateReply:fs.existsSync(p.join(folder,'delivery-3-0.json')),verdict:gate.verdict,webReceipt:roles[1].webReceipt,
     roles:roles.map(r=>({node:r.node,model:r.model,dispatch:r.dispatchNode,gate:r.gate===true,status:r.status,
       carried:r.carried?.source,attempted:!!r.intake,started:!!r.startedAt,order:r.taskOrder,reason:r.reason})),
     spec:m.artifactSpec,physical,
     receipt:receipt&&{order:receipt.orderId,ref:receipt.ref,slot:receipt.slot,transport:receipt.transport,recovered:receipt.recovered,remote:receipt.remoteFileId},
     artifact:a&&{order:a.job,slot:a.slot,ref:a.ref,sha:a.sha256,bytes:a.bytes,verified:a.verified,file:a.filename,tsv:a.tsv},
     trace:{verified:trace.verified,accepted:trace.accepted,missing:trace.missing,
       reconciliation:trace.reconciliation.map(({stage,state,hold})=>({stage,state,hold})),
       sequence:trace.rows.map(x=>[x.kind??x.type,x.stage,x.index])}});
 }
 const audit={...execution.audit,issued,replays:[],recoveries:[],checkpoints:[]};
 if(!preflight.includes(mode)){
   for(const req of plan.requests){
     const repeat=await call('run_relay_teams',req);
     audit.replays.push({request:req.request,refused:!!repeat.isError,reason:repeat.content?.[0]?.text?.slice(0,90)});
   }
   for(const job of jobs){
     if(job.status==='cancelled'||job.gateTaken||(job.id===execution.original&&recoverable.includes(mode))){
       const denied=await call('recover_relay',{id:job.id,stage:2,index:0});
       audit.recoveries.push({id:job.id,refused:!!denied.isError});
     }
     if(job.gateTaken){
       const preview=await call('checkpoint',{id:job.id,stage:3,index:0,action:'preview',key:'',note:''});
       audit.checkpoints.push({id:job.id,refused:!!preview.isError});
     }
   }
 }
 audit.noNewJobs=X.equal(ids(),before);
 const list=ok(await call('list_team_runs',{}));
 audit.readable=list.unreadable===0&&X.equal(list.jobs.map(j=>j.id).sort(),before);
 const queue=[];
 if(fs.existsSync(jobDir)){
   for(const name of fs.readdirSync(jobDir).filter(k=>k.startsWith('queue-'))){
     for(const f of fs.readdirSync(p.join(jobDir,name))){
       const match=/^(?:new|\d{12})-(\d+)-/.exec(f);
       if(!match){queue.push({queue:name,unknown:true});continue}
       const pid=+match[1];let live=true;
       try{process.kill(pid,0)}catch(e){live=e.code!=='ESRCH'}
       queue.push({queue:name.slice(6),pid,live});
     }
   }
 }
 audit.tickets=queue;
 audit.untouched=jobs.every(j=>X.sha(X.plain(p.join(jobDir,j.id,'status.json')))===j.statusHash);
 const metric=measure(events,events.at(-1)?.ms||0);
 return {jobs,audit,...metric};
}
module.exports={inspect,measure};
