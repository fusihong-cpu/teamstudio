'use strict';
const fs=require('node:fs'),p=require('node:path'),assert=require('node:assert/strict');
const L=require('./b-lab.cjs');
module.exports=async function mobile(h,root,variant,check){
 const t=(name,want,got,detail={})=>check('mobile',name,want,got,detail);
 const idle={remoteWrite:0,upload:0,review:0,webStart:0,down:0,poll:0};
 for(const kind of ['text','optional','required','implicit','malformed','ambiguous','wrong-ref','wrong-slot','stale-revision','changed-reply','unchecked']){
   const c=h.fresh(),plain=L.cloudTeam(null),required=L.cloudTeam(L.spec);
   const team=kind==='optional'?L.cloudTeam({filename:'cuts.tsv',required:false}):kind==='implicit'?L.cloudTeam({filename:'cuts.tsv'}):
       kind==='malformed'?L.cloudTeam({required:'yes'}):kind==='required'?required:plain;
   const revision=await h.setup(...(kind==='ambiguous'?[team,required]:[team]));
   const packet=await h.fmt.make(kind==='wrong-slot'?2:1,'本地合成样本核对');
   const reply={job:packet.job,slot:packet.slot,ref:packet.ref,text:'完成｜已核对模拟结果。'};
   const pack=await h.fmt.complete(packet,reply);
   // Derive the correct confirmation value independently. A fake all-zero
   // value would let mobileSave pass this test even if the spec check were absent.
   const mark=L.sum(JSON.stringify({teamHash:L.sum(JSON.stringify(team)),revision,pack}));
   if(kind==='wrong-ref')reply.ref=L.uuid();
   const body={packet,reply,team:team.id,revision:kind==='stale-revision'?revision+1:revision,confirmed:false};
   const a=await h.cloud('mobileCheck','',0,body);
   const before=L.children(c.cloud).length;
   if(kind==='changed-reply')reply.text+='修订';
   const b=await h.cloud('mobileSave',mark,0,{...body,confirmed:kind!=='unchecked'});
   const allowed=['text','optional'].includes(kind);
   const view=await h.cloud('read',packet.job);
   const listed=h.ok(await h.cloud('list'));
   const dir=p.join(c.cloud,packet.job),records=fs.existsSync(dir)?fs.readdirSync(dir).sort():[];
   const expectedFiles=['1.receipt','1.sent','mobile-import.json','mobile-source.json','order.json'];
   const proof=fs.existsSync(p.join(dir,'mobile-import.json'))?L.read(p.join(dir,'mobile-import.json')):null;
   const specRefusal=['required','implicit'].includes(kind);
   const msg=v=>v.content?.[0]?.text||'';
   t('phone-'+kind,{...idle,checked:allowed||['changed-reply','unchecked'].includes(kind),before:0,saved:allowed,listed:+allowed,
       unreadable:0,records:allowed?expectedFiles:[],readback:allowed,complete:allowed,staging:0,reason:true,jobs:0},
     {...c.log,checked:a.structuredContent?.mark===mark,before,saved:!!b.structuredContent?.id,listed:listed.orders.length,unreadable:listed.unreadable,
       records,readback:view.structuredContent?.origin==='TSM1'&&view.structuredContent.status==='ready',
       complete:!!(proof?.ownerConfirmedSource&&proof.dispatchedByImporter===false&&proof.independentSenderVerification===false&&proof.digest===mark),
       staging:fs.readdirSync(c.cloud).filter(k=>k.startsWith('.mobile-')).length,reason:!specRefusal||[a,b].every(x=>msg(x).includes('必交附件')),
       jobs:L.children(c.runs).length},{confirmationMatches:!!a.structuredContent&&a.structuredContent.mark===mark});
   if(allowed){
     const duplicate=await h.cloud('mobileSave',mark,0,{...body,confirmed:true});
     const review=h.ok(await h.cloud('review',packet.job));await h.done(review.reviewId);
     const twice=await h.cloud('review',packet.job);
     t('phone-once-'+kind,{...idle,review:1,duplicate:true,secondReview:true,jobs:1,files:1,status:'approved'},
       {...c.log,duplicate:!!duplicate.isError,secondReview:!!twice.isError,jobs:L.children(c.runs).length,
         files:L.children(c.cloud).length,status:h.ok(await h.cloud('read',packet.job)).status});
   }else{
     const result=await h.cloud('review',packet.job);
     if(result.structuredContent?.reviewId)await h.done(result.structuredContent.reviewId);
     t('phone-no-review-'+kind,{...idle,refused:true,jobs:0},{...c.log,refused:!!result.isError,jobs:L.children(c.runs).length});
   }
 }
};
