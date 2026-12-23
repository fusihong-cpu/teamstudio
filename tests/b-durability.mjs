// Additional interruption tests for B. All data below the local evidence directory, no real adapters.
import fs from 'node:fs';
import p from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import L from './b-lab.cjs';
const self=fileURLToPath(import.meta.url);
const runNode=spawnSync;
const actions=['pollDrive','autoCollect'];
const variants=['integrated'];
const reads=new Set(['list_folder','search','get_file_metadata','fetch','get_document_text']);
const make=async(h,c,required=true)=>{
 const team=L.cloudTeam({...L.spec,required}),revision=await h.setup(team);
 const id=L.uuid();
 h.ok(await h.cloud('create',id,0,{revision,team:team.id,task:'离线分镜核验'}));
 h.ok(await h.cloud('enqueueDrive',id,1));
 assert.equal(c.log.upload,1);assert.equal(c.log.remoteWrite,4);
 return id;
};
async function child(v,leaf,piece,action,mode,required){
 assert(variants.includes(v)&&actions.includes(action)&&/^crash-[0-9]+$/.test(piece));
 const root=L.checked(p.join(L.B,leaf)),dir=p.join(root,piece);
 const h=L.isolate(root,v),c=h.fresh(dir);
 const id=await make(h,c,required==='yes'),tape={};
 const next=c.remote.client.callTool;
 c.remote.client.callTool=async(op,args)=>{
   assert(reads.has(op));
   const k=JSON.stringify([op,args]),res=await next(op,args);
   if(tape[k])assert.deepEqual(res,tape[k]);
   tape[k]=res;
   return res;
 };
 const copy=fs.copyFileSync;
 fs.copyFileSync=(src,to,flags)=>{
   if(p.basename(to)!=='1.artifact.bin')return copy(src,to,flags);
   if(mode!=='before-copy')copy(src,to,flags);
   assert(!h.attempts&&fs.existsSync(p.join(p.dirname(to),'1.receipt')));
   L.write(p.join(dir,'synthetic.json'),{id,tape,first:{...c.log}});
   process.exit(43);
 };
 await h.cloud(action,id,1);
 throw Error('expected to crash before local metadata');
}
async function review(h,id){
 const res=await h.cloud('review',id);
 if(res.structuredContent?.reviewId)await h.done(res.structuredContent.reviewId);
 return !res.isError;
}
async function interruptions(h,root,v,record){
 let i=0;
 for(const action of actions)for(const required of [true,false])for(const mode of ['before-copy','after-copy','different-bytes','different-text']){
   const piece='crash-'+ ++i,dir=p.join(root,piece);
   fs.mkdirSync(dir);
   const r=runNode(process.execPath,[self,'--worker',v,p.basename(root),piece,action,mode,required?'yes':'no'],{
     env:L.envOf(dir),cwd:root,windowsHide:true,shell:false,timeout:60000,encoding:'utf8'});
   assert.equal(r.status,43,r.stderr||r.error?.message);
   const c=h.fresh(dir),{id,tape,first}=L.read(p.join(dir,'synthetic.json'));
   const item=s=>p.join(c.cloud,id,'1.'+s),bin=item('artifact.bin'),receipt=item('receipt'),meta=item('artifact.json');
   assert(fs.existsSync(receipt)&&!fs.existsSync(meta));
   assert.equal(fs.existsSync(bin),mode!=='before-copy');
   if(mode==='different-bytes')fs.writeFileSync(bin,Buffer.from(L.tsv.replace('B1','Q1')));
   const receiptHash=L.sum(L.raw(receipt)),binHash=fs.existsSync(bin)&&L.sum(L.raw(bin));
   let changed=0,missing=0;
   c.remote.client.callTool=async(op,args)=>{
     if(!reads.has(op)){c.log.remoteWrite++;if(op==='upload_file')c.log.upload++;throw Error('unexpected write')}
     c.log.remoteRead++;
     const result=structuredClone(tape[JSON.stringify([op,args])]);
     if(!result){missing++;throw Error('unexpected read')}
     if(mode==='different-text'&&result.b64_string){
       const raw=Buffer.from(result.b64_string,'base64').toString();
       if(raw.startsWith('{')){
         const d=JSON.parse(raw);
         if(d.text&&d.ref&&d.job){d.text+=' / changed';changed++;result.b64_string=Buffer.from(JSON.stringify(d)).toString('base64')}
       }
     }
     return result;
   };
   const early=await review(h,id),earlyReviews=c.log.review;
   const retry=await h.cloud(action,id,1);
   const repeated=await h.cloud(action,id,1);
   const final=await review(h,id),status=h.ok(await h.cloud('read',id)).status;
   const ok=['before-copy','after-copy'].includes(mode);
   assert.equal(missing,0,'read not present on captured local drive');
   const expect={childExit:43,firstUpload:1,firstWrites:4,upload:0,remoteWrite:0,early:false,earlyReviews:0,retry:ok,
       repeated:false,final:ok,review:+ok,receiptUnchanged:true,untouched:true,meta:ok,status:ok?'approved':'waiting'};
   const actual={childExit:r.status,firstUpload:first.upload,firstWrites:first.remoteWrite,...c.log,early,earlyReviews,
     retry:!!retry.structuredContent?.found,repeated:!!repeated.structuredContent?.found,final,receiptUnchanged:L.sum(L.raw(receipt))===receiptHash,
     untouched:fs.existsSync(bin)&&L.sum(L.raw(bin))===(binHash||L.sum(L.tsv)),meta:fs.existsSync(meta),status};
   record('interruption',action+'-'+(required?'required':'optional')+'-'+mode,expect,actual,
     {initialCopy:!!binHash,modifiedReplies:changed,reads:c.log.remoteRead,missing});
 }
}

async function directory(h,record){
 for(const mode of ['short-ok','short-pending-missing','short-done-more','short-pending-more','short-alias-more',
   'short-inconsistent','short-invalid-page','done-moved','top-renamed','slot-moved','pending-renamed','non-private-second-read']){
   const c=h.fresh(),id=await make(h,c);
   const next=c.remote.client.callTool;
   let changed=0,metadataReads=0;
   c.remote.client.callTool=async(op,args)=>{
     const result=await next(op,args);
     if(op==='list_folder'&&mode.startsWith('short-')&&result.files.some(f=>/^TS[QR]-/.test(f.name))){
       result.nextPageToken='another-local-page';
       changed++;
     }
     if(op==='search'){
       const name=/name = '([^']+)'/.exec(args.special_filter_query_str)?.[1]||'';
       const pending=name.startsWith('TSQ-')&&name.endsWith('.json');
       const done=name.startsWith('TSR-')&&name.endsWith('.json');
       if(pending&&mode==='short-pending-missing'){result.results=[];changed++}
       if(done&&mode==='short-done-more'){result.hasMore=true;changed++}
       if(pending&&mode==='short-pending-more'){result.has_more=true;changed++}
       if(!name.endsWith('.json')&&name.startsWith('TSR-')&&mode==='short-alias-more'){result.has_more=true;changed++}
       if(done&&mode==='short-invalid-page'){delete result.results;changed++}
       if(done&&mode==='short-inconsistent'&&result.results[0]){
         result.results[0].name='TSR-other.json';changed++;
       }
     }
     if(op==='get_file_metadata'){
       if(mode==='done-moved'&&result.name==='done'){result.parents=['other-slot'];changed++}
       if(mode==='pending-renamed'&&result.name==='pending'){result.name='pending-old';changed++}
       if(mode==='top-renamed'&&result.name==='TeamStudio-Cloud-Inbox'){result.name='Other';changed++}
       if(mode==='slot-moved'&&result.name==='muse-1'){result.parents=['other-root'];changed++}
       if(mode==='non-private-second-read'&&result.name.startsWith('TSR-')&&++metadataReads===2){result.shared=true;changed++}
     }
     return result;
   };
   Object.assign(c.log,L.count());
   const ret=await h.cloud('pollDrive',id,1);
   const accepted=await review(h,id),ok=mode==='short-ok';
   const exists=k=>fs.existsSync(p.join(c.cloud,id,'1.'+k));
   const expect={found:ok,review:+ok,accepted:ok,meta:ok,receipt:ok,upload:0,remoteWrite:0};
   const actual={...c.log,found:!!ret.structuredContent?.found,accepted,meta:exists('artifact.json'),receipt:exists('receipt')};
   record('directory',mode,expect,actual,{reads:c.log.remoteRead,changed,refused:!!ret.isError});
 }
}
async function main(){
 const [flag,...args]=process.argv.slice(2);
 if(flag==='--worker')return child(...args);
 const v=flag?.replace(/^--/,'') || 'integrated';
 assert(variants.includes(v)&&args.length<=1);
 const info=L.inputs(v),driver=L.sum(L.raw(self)),root=fs.mkdtempSync(p.join(L.B,'b-run-'));
 let report;
 try{
   L.stage(root,info);fs.mkdirSync(p.join(root,'home'));
   const h=L.isolate(root,v),records=L.recorder();
   await interruptions(h,root,v,records.check);
   await directory(h,records.check);
   assert.equal(h.attempts,0);assert.deepEqual(L.inputs(v),info);assert.equal(L.sum(L.raw(self)),driver);
   const r=records.finish();
   report={variant:v,baseline:info.baseline,edits:info.edits,driver,drivers:info.drivers,external:0,blockedExternal:h.attempts,
     scope:'Process exits during local attachment save and synthetic directory inconsistencies. Isolated local files only.',...r,exit:+!!r.failures.length};
 }finally{L.clean(root)}
 report.removed=!fs.existsSync(root);
 assert.equal(args.length,0);
 assert(report.removed && !report.skipped.length && !report.external && !report.blockedExternal);
 assert.equal(report.plan,'0e366cb96c8a0394d883770c048478a364f6bada8c84a7773fa31505d36399b4');
 report.checks=report.rows.filter(x=>x.pass).map(x=>x.name);
 const dest=p.join(L.B,'b-durability.json');
 if(fs.existsSync(dest))L.raw(dest);
 fs.writeFileSync(dest,JSON.stringify(report,null,2)+'\n');
 console.log(v,JSON.stringify(report.groups),report.passed+'/'+report.total,report.plan,'exit',report.exit);
 console.log('failures',report.failures.join(', '));
 process.exitCode=report.exit;
}
main().catch(e=>{console.error(e.stack);process.exitCode=2});
