'use strict';
// Invoked only by b-next-relay.cjs with a fresh fixture directory and an IPC barrier.
const fs=require('node:fs'),p=require('node:path'),assert=require('node:assert/strict');
const X=require('./b-next-base.cjs');
const ids=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function observed(trace){
 const pick=({stage,index,state,hold})=>({stage,index,state,hold});
 return {verified:trace.verified,accepted:trace.accepted,missing:trace.missing,
   reconciliation:trace.reconciliation.map(pick),
   sequence:trace.rows.map(({kind,type,stage,index})=>[kind??type,stage,index])};
}
const names=['work','dispatch','web','webRead','webReceipt','enqueue','fixed','writes','upload','reconcile',
 'poll','verifiedCopy','receive','gate','approved','unexpected','external'];
async function main(){
 const [dir,phase,worker]=process.argv.slice(2);
 assert(process.connected&&process.cwd()===dir&&['start','recover','audit'].includes(phase)&&/^[0-9]$/.test(worker));
 X.safeRoot(p.dirname(dir));X.folder(dir);
 assert(/^case-[a-z0-9-]+$/.test(p.basename(dir)));
 for(const k of ['HOME','USERPROFILE','TEMP','TMP','LOCALAPPDATA','APPDATA','STUDIO_STORAGE_ROOT'])assert.equal(process.env[k],dir);
 const counts=Object.fromEntries(names.map(k=>[k,0])),events=[];
 const event=(action,detail={})=>events.push({seq:events.length+1,action,...detail});
 const hit=(name,extra)=>{assert(Object.hasOwn(counts,name));counts[name]++;event(name,extra)};
 const deny=()=>{hit('external');throw Error('blocked external attempt')};
 X.isolate(dir,deny);
 const {mode,spec,panel}=X.read(p.join(dir,'case.json'));
 const bytes=X.plain(p.join(dir,'timeline.tsv'));
 const local=p.join(dir,'TeamStudioLocal'),jobs=p.join(local,'jobs');
 const list=()=>fs.existsSync(jobs)?fs.readdirSync(jobs).filter(id=>ids.test(id)):[];
 let sourceId;
 const r={dir,local,phase,worker,mode,hit,event,deny,bytes,spec,task:panel?.args.task??X.task,crash(code){
   assert(phase==='start'||mode==='web-chain'&&phase==='recover'&&worker==='4'&&code===42);
   assert.equal(counts.external,0);
   const other=list().filter(x=>x!==sourceId);
   const [id]=other;assert(id&&other.length===1);
   const saved=X.read(p.join(jobs,id,'status.json')).job;
   event('process-exit',{code,stage:saved.stages.findIndex(s=>s.status==='running')});
   X.put(p.join(dir,'interruption-'+worker+'.json'),{phase,worker,id,counts,events,code,mode,order:saved.stages[2].roles[0].taskOrder});
   process.exit(code);
 }};
 require('./b-next-provider.cjs').attach(r);
 require('./b-next-drive.cjs').attach(r);
 const handoff=require(X.server('handoffs')),seal=handoff.seal;
 handoff.seal=(ctx,i)=>{
   const result=seal(ctx,i);
   const saved=handoff.verify(ctx.dir,ctx.job,i);
   event('sealed',{stage:i,digest:saved.digest,carried:!!ctx.job.stages[i].roles[0].carried});
   if(i===2){
     const seat=p.join(ctx.dir,'stage-2-role-0');
     if(mode==='changed-before-review')fs.appendFileSync(p.join(seat,'1.artifact.bin'),'drift');
     if(mode==='missing-before-review')fs.unlinkSync(p.join(seat,'1.artifact.bin'));
     if(mode==='receipt-before-review'){
       const f=p.join(seat,'muse-receipt.json'),a=X.read(f);
       a.ref+='-wrong';fs.writeFileSync(f,JSON.stringify(a));
     }
   }
   return result;
 };
 const api=X.client(),{call,ok,terminal}=api;
 const wait=new Promise(resolve=>process.once('message',resolve));
 process.send({ready:true});
 const msg=await wait;assert.equal(msg.go,true);
 let result={phase,worker,events,counts};
 const requestFile=p.join(dir,'request.json');
 async function inspect(id){
   const job=ok(await call('team_status',{id}));
   const trace=observed(ok(await call('team_trace',{id})));
   const roles=job.stages.map(s=>s.roles[0]);
   const a=roles[2].artifact,cr=roles[2].cloudReceipt;
   return {id,status:job.status,ownerExited:!!job.ownerExited,parent:job.parent?.id,trace,
     roles:roles.map(x=>({node:x.node,model:x.model,gate:x.gate===true,dispatchNode:x.dispatchNode,status:x.status,verdict:x.verdict,
       reason:x.reason,carried:x.carried?.source,order:x.taskOrder,attempted:!!x.intake})),
     orderSpec:roles[2].artifactSpec,web:roles[1].webReceipt,receipt:cr,
     artifact:a&&{job:a.job,slot:a.slot,ref:a.ref,bytes:a.bytes,sha256:a.sha256,filename:a.filename,tsv:a.tsv,
       verified:a.verified,source:a.source,format:a.format},
     gateTaken:fs.existsSync(p.join(jobs,id,'take-3-0.json')),gateReply:fs.existsSync(p.join(jobs,id,'delivery-3-0.json'))};
 }
 const summary=async id=>{
   const job=await terminal(id);
   const g=job.stages[3].roles[0];
   if(g.verdict==='approve')hit('approved');
   const observed=await inspect(id);
   event('terminal',{status:observed.status,verdict:g.verdict});
   return observed;
 };
 if(phase==='start'){
   const order=panel?.team??X.team(spec);
   const generated=await api.save(order,panel?.args.revision);
   const args=panel?.args??generated;
   if(panel){
     const saved=ok(await call('load_studio',{}));
     assert.deepEqual(saved.data.teams,[panel.team]);
     assert.equal(saved.revision,args.revision);
     event('captured-input',{proof:{revision:saved.revision,routes:args.routes,teamHash:X.hash(saved.data.teams[0]),argsHash:X.hash(args)}});
   }
   X.put(requestFile,args);
   event('saved-and-loaded',{revision:args.revision,routes:args.routes,spec});
   const out=await call('run_relay_teams',args);
   if(out.isError){
     result.outcome='refused';result.reason=out.content[0].text;
   }else{
     const id=ok(out).jobs[0].id;
     assert(ids.test(id),'job startup failed');
     event('started',{id});
     result.job=await summary(id);result.outcome=result.job.status;
     const replay=await call('run_relay_teams',args);
     result.duplicateRefused=!!replay.isError;
     assert(result.duplicateRefused,'replay was accepted');
     if(result.job.gateTaken){
       const check=await call('recover_relay',{id,stage:2,index:0});
       assert(check.isError,'recovery after review was accepted');
       result.againRefused=true;
       const preview=await call('checkpoint',{id,stage:3,index:0,action:'preview',key:'',note:''});
       assert(preview.isError);result.checkpointRefused=true;
     }
   }
 }else{
   const {id,stage,ancestor}=msg;
   sourceId=id;
   assert(ids.test(id)&&[1,2].includes(stage));
   const req={id,stage,index:0};
   if(phase==='recover'){
     const out=await call('recover_relay',req);
     if(out.isError){event('claim-denied');result.outcome='refused'}
     else{
       const child=ok(out);
       event('claim-won',{id:child.id,attempt:child.attempt});
       result.job=await summary(child.id);
       result.outcome=result.job.status;
     }
   }else{
     const original=await inspect(id);result.job=original;
     const before=list().sort();
     const children=before.filter(k=>k!==id&&k!==ancestor);
     result.children=children;
     const replay=await call('run_relay_teams',X.read(requestFile));
     result.duplicateRefused=!!replay.isError;assert(result.duplicateRefused,'duplicate request launched');
     const checks=[req,...children.map(k=>({...req,id:k}))];
     for(const q of checks){
       const check=await call('recover_relay',q);
       assert(check.isError,'repeat recovery started a new order');
     }
     result.refused=checks.length;
     if(ancestor){
       const earlier=await call('recover_relay',{id:ancestor,stage:1,index:0});
       const first=X.read(p.join(jobs,ancestor,'recovery-1-0.json'));
       assert(earlier.isError&&first.id===id);
       result.ancestorHeld=true;
     }
     if(children.length){
       const claim=X.read(p.join(jobs,id,'recovery-'+stage+'-0.json'));
       assert(children.includes(claim.id));assert.equal(claim.stage,stage);
       result.previousAttempts=(claim.attempts||[]).map(x=>x.id);
       result.claim=claim.id;
       const preview=await call('checkpoint',{id:claim.id,stage:3,index:0,action:'preview',key:'',note:''});
       assert(preview.isError);result.checkpointRefused=true;
     }
     assert.deepEqual(list().sort(),before);result.outcome='held';
     event('replay-denied',{calls:checks.length+1});
   }
 }
 result.totalJobs=list().length;
 assert.equal(counts.external,0);
 process.send({result},()=>process.exit(0));
}
main().catch(e=>{console.error(e.stack);process.exitCode=2;if(process.connected)process.disconnect()});
