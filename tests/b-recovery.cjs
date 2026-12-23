'use strict';
const fs=require('node:fs'),p=require('node:path'),assert=require('node:assert/strict');
const L=require('./b-lab.cjs');
module.exports=async function recovery(h,root,variant,check){
 const seed=await L.interrupt(root,variant);
 const {id,packet}=seed;
 const issue=(name,want,got,more={})=>check('recovery',name,want,got,more);
 const init=(mode='ok')=>{
   const c=h.fresh();fs.cpSync(seed.dir,c.dir,{recursive:true});
   const parent=p.join(c.runs,id),claim=p.join(parent,'recovery-1-1.json');
   const job=h.jobs.jobStatus({id});
   assert.equal(job.status,'blocked');assert.equal(job.stages[1].roles[1].taskOrder,packet.job);
   c.remote.seed(packet,mode);
   return {c,parent,claim,origin:p.join(parent,'stage-1-role-1'),before:L.sum(L.raw(p.join(parent,'status.json')))};
 };
 const restart=()=>h.restore(id,1,1);
 const witness=(ctx,j,prev=1)=>{
   const {c,parent,before}=ctx;
   const post=j&&j.stages[1].roles[1];
   return {...c.log,status:j?.status||'refused',newChildren:L.children(c.runs).length-prev,
       unchanged:L.sum(L.raw(p.join(parent,'status.json')))===before,
       carried:!!j?.stages[0].roles[0].carried,artifact:!!post?.artifact,receipt:!!post?.cloudReceipt,
       peerTake:!!j&&fs.existsSync(p.join(c.runs,j.id,'take-1-0.json')),downTake:!!j&&fs.existsSync(p.join(c.runs,j.id,'take-2-0.json'))};
 };
 const pass={status:'succeeded',newChildren:1,up:0,peer:1,down:1,upload:0,remoteWrite:0,unchanged:true,
   carried:true,artifact:true,receipt:true,peerTake:true,downTake:true};
 const denied={status:'refused',newChildren:0,up:0,peer:0,down:0,upload:0,remoteWrite:0,unchanged:true};
 const stopped={up:0,peer:0,down:0,upload:0,remoteWrite:0,unchanged:true,peerTake:false,downTake:false,artifact:false,receipt:false};
 issue('parent-exit-after-upload',{exit:42,up:1,peer:0,down:0,upload:1,remoteWrite:4},{...seed.counts,exit:42});
 for(const mode of ['ok','done-only','pending-only','wrong-ref','pending-body','pending-spec','done-bad-ref','missing','cut','none']){
   const ctx=init(mode),j=await restart(),got=witness(ctx,j);
   const accept=['ok','done-only'].includes(mode);
   issue('resume-'+mode,accept?pass:{...stopped,stopped:true},{...got,stopped:got.status!=='succeeded'},got);
 }
 for(const kind of ['empty','draft','two-links']){
   const ctx=init(),file=ctx.claim,tmp=file+'.'+L.uuid()+'.draft';
   fs.writeFileSync(file,kind==='empty'?'':'{"id":',{flag:'wx'});
   if(kind==='draft')fs.writeFileSync(tmp,'partial',{flag:'wx'});
   if(kind==='two-links')fs.linkSync(file,tmp);
   const j=await restart();
   issue('recover-'+kind,{...pass,draft:false,linked:true},{...witness(ctx,j),draft:fs.existsSync(tmp),linked:!!j&&L.read(file).id===j.id});
 }
 {
   const ctx=init('pending-only'),a=await restart();
   assert.equal(a?.status,'failed');
   const {c}=ctx;c.remote.seed(packet);Object.assign(c.log,L.count());
   const j=await restart(),record=L.read(ctx.claim);
   issue('retry-only-unfinished-target',{...pass,tracked:true},{...witness(ctx,j,2),tracked:record.attempts?.[0]?.id===a.id});
 }
 for(const kind of ['original-peer-take','original-down-delivery','cancelled','origin-receipt','local-intent-task','local-queued-ref','intent-no-role','origin-route']){
   const ctx=init();
   const target=p.join(ctx.origin,'1.drive-enqueue.intent.json'),intent=p.join(ctx.origin,'muse-drive-intent.json');
   const edit=(file,fn)=>{const v=L.read(file);fn(v);fs.writeFileSync(file,JSON.stringify(v))};
   if(kind==='original-peer-take')L.write(p.join(ctx.parent,'take-1-0.json'),{seen:true});
   if(kind==='original-down-delivery')L.write(p.join(ctx.parent,'delivery-2-0.json'),{seen:true});
   if(kind==='cancelled')L.write(p.join(ctx.parent,'cancel'),{});
   if(kind==='origin-receipt')L.write(p.join(ctx.origin,'muse-receipt.json'),{orderId:'different'});
   if(kind==='local-intent-task')edit(intent,x=>{x.order.task+=' amended'});
   if(kind==='local-queued-ref')edit(p.join(ctx.origin,'1.drive-enqueued.json'),x=>{x.ref+='z'});
   if(kind==='intent-no-role')edit(target,x=>{delete x.role;x.order.task+='x'});
   if(kind==='origin-route')edit(intent,x=>{x.driveSlot=3});
   const j=await restart(),got=witness(ctx,j);
   const reject=['original-peer-take','original-down-delivery','cancelled','origin-receipt','local-intent-task'].includes(kind);
   issue(kind,reject?denied:{...stopped,stopped:true},{...got,stopped:got.status!=='succeeded'},got);
 }
 for(const kind of ['unchanged','truncated','gone','stale-pointer','older-unfinished','stale-parent-status','child-no-status','child-bad-status','child-io-proof','prior-downstream','prior-peer','nested']){
   const ctx=init(['older-unfinished','child-io-proof','nested'].includes(kind)?'pending-only':'ok'),{c,claim}=ctx;
   if(kind==='prior-peer')c.inject='peer-fail';
   if(kind==='prior-downstream')c.inject='down-fail';
   const a=await restart(),previous=L.read(claim);
   assert(a&&['failed','succeeded'].includes(a.status));
   let counted=2,predecessor=a;
   const childDir=p.join(c.runs,a.id);
   if(kind==='nested'){
     c.remote.seed(packet);
     Object.assign(c.log,L.count());
     const throughChild=await h.restore(a.id,1,1),throughParent=await restart();
     const attempts=[throughChild,throughParent],winner=attempts.find(j=>j?.status==='succeeded');
     const got={...witness(ctx,winner,counted),succeeded:attempts.filter(j=>j?.status==='succeeded').length,
       refused:attempts.filter(j=>!j).length};
     issue('old-child-nested',{...pass,succeeded:1,refused:1},got,{attempts:attempts.map(j=>j?.status||'refused'),after:got});
     continue;
   }
   if(kind==='older-unfinished'){
     c.remote.seed(packet);
     predecessor=await restart();
     assert.equal(predecessor?.status,'succeeded');counted++;
   }
   if(kind==='truncated')fs.writeFileSync(claim,'{"id"');
   if(kind==='gone')fs.unlinkSync(claim);
   if(kind==='stale-pointer')fs.writeFileSync(claim,JSON.stringify({...previous,id:L.uuid()}));
   if(kind==='older-unfinished')fs.writeFileSync(claim,JSON.stringify(previous));
   if(kind==='stale-parent-status'){
     const v=L.read(p.join(ctx.parent,'status.json'));
     v.job.status='blocked';v.job.endedAt='2025-01-01T00:00:00.000Z';
     fs.writeFileSync(p.join(ctx.parent,'status.json'),JSON.stringify(v));
     ctx.before=L.sum(L.raw(p.join(ctx.parent,'status.json')));
     fs.writeFileSync(claim,'');
   }
   if(kind==='child-no-status'||kind==='child-bad-status'){
     const status=p.join(childDir,'status.json');
     if(kind==='child-no-status')fs.unlinkSync(status);else fs.writeFileSync(status,'{');
     fs.writeFileSync(claim,'');
   }
   if(kind==='child-io-proof'){
     L.write(p.join(childDir,'take-1-0.json'),{seen:true});
     c.remote.seed(packet);
   }
   c.inject='';Object.assign(c.log,L.count());
   const j=await restart(),got=witness(ctx,j,counted);
   issue('old-child-'+kind,denied,got,{prior:a.status,latest:predecessor?.status,priorPeer:!!a.stages[1].roles[0].startedAt,
     priorDown:!!a.stages[2].roles[0].startedAt,after:got});
 }
 const race=async(name,actions,dir,arg,pre,web)=>{
   const results=await L.pair(root,variant,dir,actions,arg),counts=L.combine(results);
   const jobs=p.join(dir,'TeamStudioLocal/jobs');
   const outcomes=results.map(v=>v.result.outcome);
   const ids=results.map(v=>v.result.child).filter(Boolean);
   issue(name,{succeeded:1,refused:1,newChildren:1,distinct:1,up:0,peer:web?0:1,down:1,upload:0,remoteWrite:0,webRead:web?1:0,webStart:0},
     {...counts,succeeded:outcomes.filter(s=>s==='succeeded').length,refused:outcomes.filter(s=>s==='refused').length,
       newChildren:L.children(jobs).length-pre,distinct:new Set(ids).size},
     {processes:results.map((r,i)=>({worker:i+1,action:actions[i],exit:r.code,outcome:r.result.outcome,log:r.result.log}))});
 };
 for(const type of ['fresh','truncated','orphan']){
   const {c,claim}=init();
   if(type==='truncated')fs.writeFileSync(claim,'{');
   if(type==='orphan')fs.writeFileSync(claim+'.'+L.uuid()+'.draft','{');
   await race('two-process-'+type,['recover','recover'],c.dir,{id,stage:1,index:1,packet},1,false);
 }
 for(const mode of ['repeat-ego','ego-then-relay','relay-then-ego','same-relay','corrupt-ego','race-ego-relay']){
   const c=h.fresh(),webId=await h.runTeam(L.webTeam()),j=await h.done(webId);
   const order=j.stages[0].roles[0].taskOrder;
   assert.equal(j.status,'failed');assert(order&&c.log.webStart===1);
   if(mode==='race-ego-relay'){
     await race('two-process-web-both-apis',['ego','relay'],c.dir,{id:webId,stage:0,index:0,order},1,true);continue;
   }
   Object.assign(c.log,L.count());
   const first=await h.restore(webId,0,0,['relay-then-ego','same-relay'].includes(mode)?undefined:order);
   assert(first?.status==='succeeded'&&c.log.webRead===1&&c.log.down===1&&!c.log.webStart);
   if(mode==='corrupt-ego')fs.writeFileSync(p.join(c.runs,webId,'recovery.json'),'{');
   Object.assign(c.log,L.count());
   const replay=await h.restore(webId,0,0,['ego-then-relay','same-relay'].includes(mode)?undefined:order);
   issue('web-'+mode,{status:'refused',newChildren:0,webStart:0,webRead:0,down:0},
     {...c.log,status:replay?.status||'refused',newChildren:L.children(c.runs).length-2});
 }
};
