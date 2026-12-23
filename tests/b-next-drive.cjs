'use strict';
// File-backed, private synthetic provider. Each recovery process starts
// from the exact bytes accepted by the first uploader, including file IDs.
const fs=require('node:fs'),p=require('node:path'),assert=require('node:assert/strict');
const X=require('./b-next-base.cjs');
const {binding,owner,other}=require('./b-next-provider.cjs');
const F='application/vnd.google-apps.folder',D='application/vnd.google-apps.document',J='application/json';
const writes=new Set(['create_folder','create_file','batch_update_document','upload_file','trash_file']);
function attach(r){
 const {mode,event,hit,dir}=r;
 const dq=require(X.server('drive-queue')),muse=require(X.server('muse-task'));
 const file=p.join(dir,'queue.snapshot.json');
 let files=[],seen=false;
 function add(name,parent,mimeType,contents=''){
   const id='synthetic_drive_'+String(files.length+1).padStart(5,'0');
   const item={id,name,parent,mimeType,modifiedTime:X.stamp(),data:Buffer.from(contents).toString('base64')};
   files.push(item);
   return item;
 }
 let root,slot,pending,done;
 if(fs.existsSync(file)){
   files=X.read(file);
   [root,slot,pending,done]=files;
 }else{
   root=add('TeamStudio-Cloud-Inbox','root',F);
   slot=add('muse-1',root.id,F);
   pending=add('pending',slot.id,F);
   done=add('done',slot.id,F);
 }
 const fetch=id=>{const item=files.find(x=>x.id===id);assert(item&&!item.trashed,'fixture item missing');return item};
 const list=pid=>files.filter(x=>!x.trashed&&x.parent===pid&&
   !(mode==='pending-late'&&pid===done.id&&(r.phase==='start'||r.worker==='4'))).map(({id,name,mimeType})=>({id,name,mimeType}));
 function publish(packet,source){
   const {job,slot,ref,artifactSpec}=packet;
   assert.equal(slot,1);assert.deepEqual(artifactSpec,r.spec);
   if(mode==='pending-mutated'){
     const altered={...packet,artifactSpec:{...packet.artifactSpec,cutPointsMs:[4001]}};
     source.data=Buffer.from(JSON.stringify(altered)).toString('base64');
   }
   if(['pending-only','unknown'].includes(mode)){
     if(mode==='unknown')source.trashed=true;
     return;
   }
   const txt=r.bytes.toString();
   const samples={
     cut:Buffer.from(txt.replaceAll('4000','4001')),
     'tsv-gap':Buffer.from(txt.replace('S02\t4000','S02\t4001')),
     'tsv-overlap':Buffer.from(txt.replace('S02\t4000','S02\t3999')),
     'tsv-duration':Buffer.from(txt.replace('10000','10001')),
     'tsv-crlf':Buffer.from(txt.replaceAll('\n','\r\n')),
     'tsv-no-lf':Buffer.from(txt.trimEnd()),
     'tsv-column':Buffer.from(txt.replace('雨巷','雨巷\t多列')),
     'tsv-empty':Buffer.from(txt.replace('车站',' ')),
     'tsv-bom':Buffer.concat([Buffer.from([239,187,191]),r.bytes]),
     'tsv-utf8':Buffer.concat([r.bytes.subarray(0,-2),Buffer.from([255,10])]),
   };
   const bytes=samples[mode]||r.bytes;
   const a={job,slot,ref,filename:'timeline.tsv',format:'tsv',bytes:bytes.length,sha256:X.sha(bytes),
     rows:2,columns:4,durationMs:10000,cutPointsMs:[mode==='cut'?4001:4000]};
   const result={job,slot,ref,text:'本单时间表已交付 SHA256 '+a.sha256+' 字节数 '+a.bytes,artifact:a};
   if(mode==='missing')delete result.artifact;
   if(mode==='wrong-job')result.job+='-different';
   if(mode==='wrong-ref')result.ref+='-different';
   if(mode==='wrong-slot')result.slot++;
   if(mode==='artifact-ref')a.ref+='-different';
   if(mode==='artifact-job')a.job+='-different';
   if(mode==='artifact-slot')a.slot++;
   if(mode==='size')a.bytes++;
   if(mode==='sha')a.sha256='4'.repeat(64);
   if(mode==='claim-cuts')a.cutPointsMs=[4001];
   if(mode==='claim-name')a.filename='other.tsv';
   if(mode==='claim-segments')a.segments=[{id:'WRONG',startMs:0,endMs:4000},{id:'S02',startMs:4000,endMs:10000}];
   if(mode==='claim-bytes-group')result.text='字节数 40,000';
   if(mode==='claim-bytes-unit')result.text='1,040 bytes';
   if(mode==='claim-bytes-exponent')result.text='bytes: 4e2';
   if(mode==='claim-bytes-range')result.text='bytes: 40/41';
   if(mode==='claim-bytes-two')result.text='40 字节，bytes 41';
   if(mode==='claim-units-ok')result.text='共 40 字节，2 行。SHA-256 '+a.sha256;
   if(mode==='wrong-text')result.text='实际结果、验证方法、文件名和必要的摘要';
   if(mode==='claim-bytes')result.text='字节数 41';
   if(mode==='claim-bytes-zero')result.text='字节数：0';
   if(mode==='claim-bytes-en')result.text='bytes 41';
   if(mode==='claim-bytes-fraction')result.text='字节数=40.5';
   if(mode==='claim-bytes-ok')result.text='字节数 40 SHA256 '+a.sha256;
   const receipt=add('TSR-'+job+'.json',done.id,J,JSON.stringify(result));
   if(mode==='receipt-owner')receipt.foreign=true;
   if(mode==='duplicate-receipt')add(receipt.name,done.id,J,JSON.stringify(result));
   if(mode==='alias-receipt')add('TSR-'+job,done.id,D,JSON.stringify(result));
   if(!['missing','missing-file'].includes(mode)){
     const flat='TSA-'+job+'-timeline.tsv';
     if(['nested','both-files'].includes(mode)){
       const sub=add('TSD-'+job,done.id,F);
       add('timeline.tsv',sub.id,'text/tab-separated-values',bytes);
     }
     if(mode!=='nested'){
       const item=add(mode==='bare'?'timeline.tsv':mode==='wrong-filename'?'TSA-other-timeline.tsv':flat,done.id,'text/plain',bytes);
       if(mode==='file-owner')item.foreign=true;
       if(mode==='duplicate-file')add(flat,done.id,'text/plain',bytes);
     }
   }
   event('synthetic-muse-reply',{order:job,slot,cutMs:a.cutPointsMs[0],bytes:bytes.length,sha256:X.sha(bytes)});
 }
 let current;
 function sealedBeforeIO(){
   const {folder,order,role,artifactSpec}=current;
   const intent=X.read(p.join(folder,'muse-drive-intent.json')),bridge=X.read(p.join(folder,'1.drive-enqueue.intent.json'));
   assert.equal(role.slot,1);assert.equal(order.id,intent.order.id);
   assert(bridge.job===order.id&&bridge.ref===role.ref&&bridge.digest===intent.digest);
   for(const s of [artifactSpec,order.artifactSpec,role.artifactSpec,intent.order.artifactSpec,
     intent.role.artifactSpec,bridge.artifactSpec,bridge.role.artifactSpec,bridge.order.artifactSpec])assert.deepEqual(s,r.spec);
   hit('fixed',{order:order.id,digest:bridge.digest,slot:role.slot,ref:role.ref,spec:artifactSpec});
 }
 const client={binding,async callTool(op,a){
   if(current&&!seen){sealedBeforeIO();seen=true}
   if(writes.has(op)){
     hit('writes',{operation:op});
     assert(r.phase==='start'||['web-exit','web-stale-id','web-chain'].includes(mode)&&r.phase==='recover','recovery attempted a remote write');
   }
   if(op==='list_folder')return {files:list(a.url.split('/').at(-1))};
   if(op==='search'){
     const q=a.special_filter_query_str,name=/name = '([^']+)'/.exec(q)[1],parent=/'([^']+)' in parents/.exec(q)[1];
     const type=/mimeType = '([^']+)'/.exec(q)?.[1];
     return {results:list(parent).filter(x=>x.name===name&&(!type||type===x.mimeType))};
   }
   if(op==='get_file_metadata'){
     const f=fetch(a.fileId),{id,name,mimeType,modifiedTime}=f;
     // After the file's post-read stat, a change while checking the receipt.
     const copy=files.find(x=>x.read&&x.name.startsWith('TSA-'));
     if(copy&&!copy.changed&&name.startsWith('TSR-')&&['late-file-owner','late-file-revision'].includes(mode)){
       copy.changed=true;
       if(mode==='late-file-owner')copy.foreign=true;
       else copy.modifiedTime=new Date(Date.parse(copy.modifiedTime)+4000).toISOString();
       event(mode);
     }
     return {id,name,mimeType,modifiedTime,trashed:false,shared:false,parents:[f.parent],
       permissions:[{type:'user',role:'owner',emailAddress:f.foreign?other:owner}]};
   }
   if(op==='create_file'){
     assert.equal(a.parent_folder_id,pending.id);assert.equal(a.mime_type,D);
     return {id:add(a.title,pending.id,D).id};
   }
   if(op==='batch_update_document'){
     const item=fetch(a.document_id);
     item.data=Buffer.from(a.requests[0].insertText.text).toString('base64');return {};
   }
   if(op==='fetch'){
     const item=fetch(a.url.split('/').at(-2));
     if(a.include_base64===false)return {file_uri:{file_id:item.id}};
     if(item.name.startsWith('TSA-')&&!item.read){
       item.read=true;
       const receipt=files.find(f=>f.name.startsWith('TSR-'));
       if(mode==='late-duplicate'){
         add(receipt.name,done.id,J,Buffer.from(receipt.data,'base64'));
         event('second-receipt-arrived');
       }
       if(mode==='late-second-file'){
         add(item.name,done.id,item.mimeType,Buffer.from(item.data,'base64'));
         event('second-file-arrived');
       }
       if(mode==='late-owner'){receipt.foreign=true;event('receipt-owner-changed')}
       if(mode==='late-revision'){
         receipt.modifiedTime=new Date(Date.parse(receipt.modifiedTime)+3000).toISOString();
         event('receipt-revised');
       }
     }
     return {b64_string:item.data};
   }
   if(op==='upload_file'){
     assert.equal(a.parent_folder_id,pending.id);assert.equal(a.mime_type,J);
     const bytes=Buffer.from(fetch(a.file_uri.file_id).data,'base64');
     const packet=JSON.parse(bytes),{digest,...body}=packet;
     assert.equal(digest,X.hash(body));assert.equal(a.file_name,'TSQ-'+packet.job+'.json');
     assert.equal(digest,X.read(p.join(current.folder,'1.drive-enqueue.intent.json')).digest);
     assert.deepEqual(packet.artifactSpec,r.spec);
     const fromWeb=packet.task.includes(X.created)&&packet.task===r.material;
     const actual=X.hash({id:packet.job,slot:packet.slot,ref:packet.ref,task:packet.task,artifactSpec:packet.artifactSpec});
     event('packet-body',{complete:packet.task===r.material,length:packet.task.length,expectedLength:r.material.length,
       matchesOrderChecksum:actual===packet.orderChecksum});
     hit('upload',{order:packet.job,ref:packet.ref,slot:packet.slot,fromWeb,digest,spec:packet.artifactSpec});
     const uploaded=add(a.file_name,pending.id,J,bytes);
     publish(packet,uploaded);
     if(mode==='exit-upload'||mode==='unknown'){
       X.put(file,files);
       if(mode==='exit-upload')r.crash(43);
       throw Error('模拟上传已受理，确认中断');
     }
     return {id:uploaded.id};
   }
   if(op==='trash_file'){fetch(a.url.split('/').at(-2)).trashed=true;return {}}
   if(op==='get_document_text'){
     const item=fetch(a.document_id);
     return {documentId:item.id,paragraphs:[{text:Buffer.from(item.data,'base64').toString()}]};
   }
   return r.deny();
 }};
 const enqueue=dq.enqueue,poll=dq.poll,reconcile=dq.reconcile;
 dq.openCodexClient=r.deny;
 dq.enqueue=async a=>{
   current=a;
   const first=X.read(p.join(a.folder,'muse-drive-intent.json'));
   assert.deepEqual(first.order.artifactSpec,r.spec);assert.deepEqual(first.role.artifactSpec,r.spec);
   assert(!fs.existsSync(p.join(a.folder,'1.drive-enqueue.intent.json')));
   hit('enqueue',{order:first.order.id,slot:first.slot,ref:first.role.ref,spec:first.order.artifactSpec});
   const result=await enqueue({...a,client});
   const record=X.read(p.join(a.folder,'1.drive-enqueued.json'));
   assert.deepEqual(record,result);assert.equal(record.digest,first.digest);
   if(mode==='done-only'||mode==='exit-done-only')fetch(record.remoteFileId).trashed=true;
   X.put(file,files);
   event('queue-confirmed',{order:record.job,digest:record.digest,remoteId:record.remoteFileId});
   if(['exit-queue','exit-done-only','race-timeout','web-chain'].includes(mode))r.crash(42);
   current=null;
   return result;
 };
 dq.reconcile=async a=>{
   hit('reconcile',{order:a.order.id,ref:a.role.ref});
   const result=await reconcile({...a,client});
   event('queue-observed',{state:result.state});
   return result;
 };
 dq.poll=async a=>{
   if(mode==='exit-state'&&r.phase==='start')r.crash(44);
   hit('poll',{order:a.order.id,ref:a.role.ref,slot:a.role.slot});
   const result=await poll({...a,client});
   if(result.found){
     const {job,slot,ref}=result.receipt;
     const copy=X.plain(p.join(a.folder,'1.artifact.bin'));
     const summary=result.artifact;
     hit('verifiedCopy',{order:job,ref,slot,bytes:copy.length,sha256:X.sha(copy),verified:summary?.verified===true,
       bound:job===a.order.id&&ref===a.role.ref&&slot===1&&summary?.job===job&&summary.ref===ref&&summary.slot===slot,
       matchesFile:copy.equals(r.bytes),tsv:summary?.tsv});
     if(mode==='exit-after-file'&&r.phase==='start')r.crash(45);
   }
   return result;
 };
 const run=muse.run;
 muse.run=async opts=>{
   r.material=opts.material;
   const out=await run({...opts,wait:async()=>{throw Error('模拟轮询窗口结束，保留原件待续取')}});
   const {text,...proof}=X.read(p.join(opts.dir,'muse-receipt.json'));
   assert.deepEqual(proof,out.cloudReceipt);assert.equal(proof.sha256,X.sha(text));
   hit('receive',{order:proof.orderId,slot:proof.slot,ref:proof.ref,recovered:proof.recovered,transport:proof.transport});
   return out;
 };
}
module.exports={attach};
