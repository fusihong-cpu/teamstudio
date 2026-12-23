'use strict';
const fs=require('node:fs'),p=require('node:path'),assert=require('node:assert/strict');
const L=require('./b-lab.cjs');
module.exports=async function drive(h,root,variant,check){
 const t=(name,want,got,details={})=>check('drive',name,want,got,details);
 const stopped={upload:0,remoteWrite:0,down:0,review:0};
 async function order(s=L.spec,extra={}){
   const c=h.fresh(),team=L.cloudTeam(s),revision=await h.setup(team);
   const id=L.uuid(),ret=await h.cloud('create',id,0,{revision,team:team.id,task:'生成离线切点表',...extra});
   const dir=p.join(c.cloud,id),exists=file=>fs.existsSync(p.join(dir,'1.'+file));
   return {c,id,ret,dir,exists};
 }
 // Separate first-write failures from each later read-only reconciliation.
 for(const mode of ['ok','body','spec','drop-spec','owner','shared','wrong-folder','wrong-name','duplicate']){
   const {c,id,ret,exists}=await order();h.ok(ret);c.remote.uploadMode=mode;
   const enq=await h.cloud('enqueueDrive',id,1);
   const accepted=mode==='ok';
   const facts={...c.log,ok:!enq.isError,sent:exists('sent'),intent:exists('drive-enqueue.intent.json'),queued:exists('drive-enqueued.json'),receipt:exists('receipt')};
   t('first-'+mode,{ok:accepted,sent:accepted,intent:true,queued:accepted,receipt:false,upload:1,remoteWrite:4,review:0},facts,facts);
   if(accepted){
     Object.assign(c.log,L.count());
     const repeat=await h.cloud('enqueueDrive',id,1);
     t('duplicate-upload-held',{...stopped,refused:true},{...c.log,refused:!!repeat.isError});
   }
 }
 for(const mode of ['ok','pending-only','done-only','doc-only','pending-body','pending-spec','done-bad-ref','done-wrong-job','done-empty','done-oversize',
      'done-placeholder','wrong-slot','none','duplicate-receipt','done-alias','pending-alias']){
   const {c,id,ret,exists,dir}=await order();h.ok(ret);
   c.remote.uploadMode='offline';
   const first=await h.cloud('enqueueDrive',id,1);
   assert(first.isError&&c.log.upload===1&&c.log.remoteWrite===4&&exists('drive-enqueue.intent.json')&&!exists('sent')&&!exists('drive-enqueued.json'));
   const firstLog={...c.log};
   const seal=L.sum(L.raw(p.join(dir,'1.drive-enqueue.intent.json')));
   c.remote.seed(c.remote.packet,mode);Object.assign(c.log,L.count());
   const res=await h.cloud('enqueueDrive',id,1);
   const accepted=['ok','pending-only','done-only','doc-only'].includes(mode);
   const got={...c.log,confirmed:!!res.structuredContent?.reconciled,sent:exists('sent'),receipt:exists('receipt'),same:L.sum(L.raw(p.join(dir,'1.drive-enqueue.intent.json')))===seal};
   t('intent-'+mode,{...stopped,confirmed:accepted,sent:accepted,receipt:false,same:true},got,{first:firstLog,recovery:{...c.log}});
 }
 for(const mode of ['ok','pending-body','pending-spec','pending-replaced','wrong-ref','done-bad-ref','done-only','none','pending-alias','done-alias']){
   const c=h.fresh();c.mode='pending-only';
   const id=await h.runTeam(L.driveTeam()),parent=await h.done(id);
   assert.equal(parent.status,'failed');
   const first={...c.log};
   assert(first.upload===1&&first.remoteWrite===4&&!first.down);
   const source=p.join(c.runs,id,'stage-1-role-0');
   assert(fs.existsSync(p.join(source,'muse-drive-state.json')));
   const before=L.sum(L.raw(p.join(source,'muse-drive-state.json')));
   c.remote.seed(c.remote.packet,mode);Object.assign(c.log,L.count());
   const j=await h.restore(id,1,0);
   const allow=['ok','done-only'].includes(mode);
   const facts={...c.log,accepted:j?.status==='succeeded',receipt:!!j?.stages[1].roles[0].cloudReceipt,
     same:L.sum(L.raw(p.join(source,'muse-drive-state.json')))===before};
   t('confirmed-'+mode,{...stopped,accepted:allow,receipt:allow,down:+allow,same:true},facts,{first,recovery:{...c.log}});
 }
 for(const kind of ['intent-body','intent-spec','intent-route','state-body','state-slot','confirmed-record','queued-id']){
   const c=h.fresh();c.mode='pending-only';
   const id=await h.runTeam(L.driveTeam()),j0=await h.done(id);assert.equal(j0.status,'failed');
   const roleDir=p.join(c.runs,id,'stage-1-role-0');
   const f=p.join(roleDir,kind.startsWith('intent-')?'muse-drive-intent.json':kind.startsWith('state-')?'muse-drive-state.json':'1.drive-enqueued.json');
   const content=L.read(f);
   if(kind.endsWith('-body'))content.order.task+=' / unsynced';
   if(kind==='intent-spec')content.role.artifactSpec={required:false};
   if(kind==='intent-route')content.driveSlot=3;
   if(kind==='state-slot')content.slot=3;
   if(kind==='confirmed-record')content.digest='f'.repeat(64);
   if(kind==='queued-id')content.remoteFileId='different_file_id_888';
   fs.writeFileSync(f,JSON.stringify(content));
   c.remote.seed(c.remote.packet);Object.assign(c.log,L.count());
   const j=await h.restore(id,1,0);
   t('local-'+kind,{...stopped,accepted:false,receipt:false},{...c.log,accepted:j?.status==='succeeded',receipt:!!j?.stages[1].roles[0].cloudReceipt},
       {status:j?.status||'refused',poll:c.log.poll,reconcile:c.log.reconcile});
 }
 for(const mode of ['pending-body','pending-spec','done-alias','receipt-moved','receipt-renamed','receipt-folder','receipt-owner','receipt-old',
      'receipt-shared','receipt-extra-owner','receipt-swap','receipt-time','done-placeholder','adapter-ref','auto-wrong-ref','auto-valid']){
   const {c,id,ret,exists}=await order();h.ok(ret);
   c.mode=mode==='auto-wrong-ref'?'wrong-ref':mode;
   if(mode==='adapter-ref')c.inject=mode;
   h.ok(await h.cloud('enqueueDrive',id,1));
   Object.assign(c.log,L.count());
   const result=await h.cloud(mode.startsWith('auto-')?'autoCollect':'pollDrive',id,1);
   const review=await h.cloud('review',id);
   if(review.structuredContent?.reviewId)await h.done(review.structuredContent.reviewId);
   const ok=mode==='auto-valid';
   t('public-poll-'+mode,{...stopped,received:ok,receipt:ok,meta:ok,review:+ok},
     {...c.log,received:!!result.structuredContent?.found,receipt:exists('receipt'),meta:exists('artifact.json')},{...c.log});
 }
 for(const action of ['pollDrive','autoCollect']){
   for(const required of [true,false]){
     const {c,id,ret,exists}=await order({...L.spec,required});h.ok(ret);
     h.ok(await h.cloud('enqueueDrive',id,1));Object.assign(c.log,L.count());
     const link=fs.linkSync;let hits=0;
     fs.linkSync=function(a,b){
       if(p.basename(b)==='1.artifact.json'&&!hits++){throw Object.assign(Error('fixture local write interrupted'),{code:'ENOSPC'})}
       return link(a,b);
     };
     let first;try{first=await h.cloud(action,id,1)}finally{fs.linkSync=link}
     assert(hits===1&&first.isError);
     const before={receipt:exists('receipt'),meta:exists('artifact.json')};
     const early=await h.cloud('review',id);
     if(early.structuredContent?.reviewId)await h.done(early.structuredContent.reviewId);
     const reviewBefore=c.log.review;
     const second=await h.cloud(action,id,1);
     const final=await h.cloud('review',id);
     if(final.structuredContent?.reviewId)await h.done(final.structuredContent.reviewId);
     const after=await h.cloud('read',id);
     t('local-save-retry-'+action+'-'+required,{upload:0,remoteWrite:0,reviewBefore:0,retry:true,receipt:true,meta:true,review:1,status:'approved'},
       {...c.log,reviewBefore,retry:!!second.structuredContent?.found,receipt:exists('receipt'),meta:exists('artifact.json'),status:after.structuredContent?.status},
       {afterFailure:before,reads:c.log.remoteRead});
   }
 }
 for(const [kind,override] of [['null',{artifactSpec:null}],['optional',{artifactSpecs:{1:{required:false}}}],['weaken',{artifactSpec:{required:true,filename:'cuts.tsv'}}]]){
   const {c,id,ret}=await order(L.spec,override);
   const stored=ret.structuredContent?.roles?.[0]?.artifactSpec;
   const preserves=!!ret.isError||L.same(stored,L.spec);
   t('required-team-'+kind,{preserves:true,review:0,remoteWrite:0},{preserves,...c.log},{refused:!!ret.isError,registered:L.children(c.cloud).includes(id)});
 }
};
