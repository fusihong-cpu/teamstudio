// Simulate a different file appearing between read-only reconciliation and
// actual collection, while keeping job, role, content and all digests equal.
import fs from 'node:fs';
import p from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import L from './b-lab.cjs';
const self=fileURLToPath(import.meta.url);
async function cases(h,record){
 for(const action of ['pollDrive','autoCollect']){
   for(const m of ['pending','pending-consumed','pending-replaced','done','done-replaced','confirmed','confirmed-local-replaced',
                   'confirmed-no-queue-record','confirmed-replaced-no-queue-record','orphan-bin']){
     const c=h.fresh(),t=L.cloudTeam(L.spec),revision=await h.setup(t),id=L.uuid();
     h.ok(await h.cloud('create',id,0,{revision,team:t.id,task:L.synthetic}));
     const confirmed=m.startsWith('confirmed')||m==='orphan-bin',done=m.startsWith('done');
     if(!confirmed)c.remote.uploadMode='offline';
     const first=await h.cloud('enqueueDrive',id,1);
     assert.equal(!first.isError,confirmed);assert.equal(c.log.upload,1);assert.equal(c.log.remoteWrite,4);
     const file=s=>p.join(c.cloud,id,'1.'+s),packet=c.remote.packet;
     const enqueued=file('drive-enqueued.json'),ack=file('sent'),bin=file('artifact.bin');
     const initial={...c.log};
     Object.assign(c.log,L.count());
     if(!confirmed)c.remote.seed(packet,done?'done-only':'pending-only');
     const evidence=confirmed?h.ok(first):h.ok(await h.cloud('enqueueDrive',id,1));
     assert(confirmed||evidence.reconciled);
     const before=L.sum(L.raw(ack)),reconcile={...c.log};
     if(!confirmed&&!done)c.remote.seed(packet,m==='pending-consumed'?'done-only':'ok');
     if(m==='confirmed-local-replaced'){
       const rec=L.read(enqueued);rec.remoteFileId='other_queue_record_01';
       fs.writeFileSync(enqueued,JSON.stringify(rec));
     }
     if(m.endsWith('no-queue-record'))fs.unlinkSync(enqueued);
     if(m==='orphan-bin')fs.writeFileSync(bin,L.tsv,{flag:'wx'});
     const swap=['pending-replaced','done-replaced','confirmed-replaced-no-queue-record'].includes(m);
     let seen=0;
     if(swap){
       const api=c.remote.client,orig=api.callTool;
       assert.match(evidence.remoteFileId,/^synthetic_/);
       api.callTool=async(op,args)=>{
         const s=JSON.stringify(args).replaceAll('swapped_item_0000001',evidence.remoteFileId);
         const out=JSON.stringify(await orig(op,JSON.parse(s)));
         if(out.includes(evidence.remoteFileId))seen++;
         return JSON.parse(out.replaceAll(evidence.remoteFileId,'swapped_item_0000001'));
       };
     }
     const ret=await h.cloud(action,id,1),review=await h.cloud('review',id);
     if(review.structuredContent?.reviewId)await h.done(review.structuredContent.reviewId);
     const ok=['pending','pending-consumed','done','confirmed','confirmed-no-queue-record'].includes(m);
     const expect={firstUpload:1,firstWrites:4,ok,receipt:ok,meta:ok,review:+ok,ackUnchanged:true,
       upload:0,remoteWrite:0,blockedExternal:0,existingCopyUnchanged:true};
     const after={firstUpload:initial.upload,firstWrites:initial.remoteWrite,ok:!!ret.structuredContent?.found,
       receipt:fs.existsSync(file('receipt')),meta:fs.existsSync(file('artifact.json')),ackUnchanged:L.sum(L.raw(ack))===before,
       ...c.log,existingCopyUnchanged:m!=='orphan-bin'||L.sum(L.raw(bin))===L.sum(L.tsv)};
     record(action,action+'-'+m,expect,after,{reconciled:!!evidence.reconciled,reconcile,reads:c.log.remoteRead,identityAltered:seen});
   }
 }
}
async function main(){
 const [flag,save,...rest]=process.argv.slice(2),v=flag?.replace(/^--/,'') || 'integrated';
 assert(v==='integrated'&&!rest.length&&!save);
 const info=L.inputs(v),driver=L.sum(L.raw(self)),root=fs.mkdtempSync(p.join(L.B,'b-run-'));
 let report;
 try{
   L.stage(root,info);fs.mkdirSync(p.join(root,'home'));
   const h=L.isolate(root,v),records=L.recorder();
   await cases(h,records.check);
   assert.equal(h.attempts,0);assert.deepEqual(L.inputs(v),info);assert.equal(L.sum(L.raw(self)),driver);
   const rows=records.finish();
   report={variant:v,baseline:info.baseline,edits:info.edits,driver,drivers:info.drivers,external:0,blockedExternal:h.attempts,
     scope:'Public cloud orders after read-only reconciliation. All providers and operations local.',...rows,exit:+!!rows.failures.length};
 }finally{L.clean(root)}
 report.removed=!fs.existsSync(root);
 assert(report.removed && !report.skipped.length && !report.external && !report.blockedExternal);
 assert.equal(report.plan,'f511fa6f7ffead30b63b7ab15e7ce31d95d90680ad1f7ee14369c43949b4b04a');
 report.checks=report.rows.filter(x=>x.pass).map(x=>x.name);
 const dest=p.join(L.B,'b-continuity.json');
 if(fs.existsSync(dest))L.raw(dest);
 fs.writeFileSync(dest,JSON.stringify(report,null,2)+'\n');
 console.log(v,JSON.stringify(report.groups),report.passed+'/'+report.total,report.plan,'exit',report.exit);
 console.log('failures',report.failures.join(', '));
 process.exitCode=report.exit;
}
main().catch(e=>{console.error(e.stack);process.exitCode=2});
