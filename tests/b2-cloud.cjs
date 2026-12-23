'use strict';
// Single file-backed Drive simulator owned by the coordinator, shared by
// both hosts and surviving any one engine process. No simulated queue logic.
const fs=require('node:fs'),p=require('node:path'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {X,email,cold}=require('./b2-fixture.cjs');
const folder='application/vnd.google-apps.folder',doc='application/vnd.google-apps.document',json='application/json';
const rootName='TeamStudio-Cloud-Inbox';
const writes=['create_folder','create_file','batch_update_document','upload_file','trash_file'];
class SimulatedLoss extends Error{}
function service(t){
 const {mode,def,dir}=t;
 const store=p.join(dir,'shared-drive');
 fs.mkdirSync(store);
 const files=[],orders={},spaces=[],published=new Set();
 function add(name,parent,mimeType,buf=''){
   const id='b2_remote_'+randomUUID(),modifiedTime=X.stamp();
   const item={id,name,parent,mimeType,modifiedTime};
   files.push(item);
   fs.writeFileSync(p.join(store,id),buf,{flag:'wx'});
   return item;
 }
 if(!cold(mode)){
   const root=add(rootName,'root',folder);
   for(const n of [1,2]){
     if(mode==='slow-setup'||(['remote-clash','cancel-new-slot'].includes(mode)&&n===1))continue;
     const slot=add('muse-'+n,root.id,folder);
     if(mode==='foreign-folder'&&n===1)slot.foreign=true;
     for(const name of ['pending','done'])add(name,slot.id,folder);
   }
 }
 const byId=id=>{const f=files.find(x=>x.id===id&&!x.removed);assert(f,'unknown synthetic file');return f};
 const bytes=f=>X.plain(p.join(store,f.id));
 const list=parent=>files.filter(x=>!x.removed&&x.parent===parent);
 const publicRow=({id,name,mimeType})=>({id,name,mimeType});
 const perms=f=>[{role:'owner',type:'user',emailAddress:email(f.foreign?1:2)}];
 const switched=(side,kind)=>mode==='swap-'+kind+'s'||(side==='A'&&mode==='cross-'+kind);
 function publish(side){
   assert(!published.has(side));published.add(side);
   const {packet,done,actor}=orders[side],other=side==='A'?'B':'A';
   const src=switched(side,'file')?other:side;
   const owner=switched(side,'receipt')?other:side;
   const content=['swap-bytes','cross-bytes'].includes(mode)&&(mode==='swap-bytes'||side==='A')?other:src;
   const d=def[src],{job,slot}=orders[owner].packet;
   const ref=orders[side==='A'&&mode==='cross-reference'?other:owner].packet.ref;
   const artifact={job,slot,ref,filename:'timeline.tsv',format:'tsv',bytes:d.bytes,sha256:d.sha,
     rows:2,columns:4,durationMs:10000,cutPointsMs:d.spec.cutPointsMs};
   const text='合成交付，已核对文件。SHA256 '+d.sha+' 字节数 '+d.bytes;
   const body={job,slot,ref,text,artifact};
   if(side==='A'&&mode==='missing')delete body.artifact;
   const name='TSR-'+packet.job+'.json';
   const receipt=add(name,done,json,JSON.stringify(body));
   if(side==='A'&&mode==='duplicate-receipt')add(name,done,json,JSON.stringify(body));
   if(body.artifact){
     const file=add('TSA-'+packet.job+'-timeline.tsv',done,'text/tab-separated-values',def[content].tsv);
     if(side==='A'&&mode==='wrong-drive')file.foreign=true;
   }
   t.mark(actor,'delivered',{order:packet.job,remote:receipt.id,declaredOrder:job,from:owner,contents:content,
     slot,ref,sha:d.sha,fileSha:def[content].sha,cut:d.spec.cutPointsMs[0],missing:!body.artifact});
 }
 async function drive(actor,data){
   const {op,args:a,method,order}=data,{side}=actor,d=def[side];
   if(writes.includes(op))t.mark(actor,'write',{op,order,method});
   if(op==='search'){
     const q=a.special_filter_query_str,name=/name = '([^']+)'/.exec(q)[1];
     const parent=/'([^']+)' in parents/.exec(q)[1],mime=/mimeType = '([^']+)'/.exec(q)?.[1];
     const rows=list(parent).filter(x=>x.name===name&&(!mime||x.mimeType===mime)).map(publicRow);
     if(cold(mode)&&parent==='root'&&!rows.length&&!t.has(side,'empty-root')){
       // Two independent, legal empty snapshots before either caller publishes.
       t.mark(actor,'empty-root');
       await t.requireState(()=>t.has('A','empty-root')&&t.has('B','empty-root'),'two empty snapshots');
       if((['cancel-folder','cancel-wakeup'].includes(mode)&&side==='A')||(mode==='exit-folder'&&side==='B')){
         const leader=side==='A'?'B':'A';
         await t.requireState(()=>t.has(leader,'create-root'),'force initial creator');
       }
     }
     return {results:rows};
   }
   if(op==='list_folder'){
     const parent=byId(a.url.split('/').at(-1));
     if(side==='A'&&method==='enqueue'&&!t.has('A','cancel-requested')&&
       ((mode==='cancel-new-slot'&&parent.name===rootName)||(mode==='cancel-draft'&&parent.name==='done'))){
       await t.cancelA(actor,mode,false);
     }
     return {files:list(parent.id).map(publicRow)};
   }
   if(op==='get_file_metadata'){
     const f=byId(a.fileId);
     return {...publicRow(f),modifiedTime:f.modifiedTime,shared:false,trashed:false,parents:[f.parent],permissions:perms(f),
       ...(f.mimeType===folder?{}:{size:String(bytes(f).length)})};
   }
   if(op==='create_folder'){
     const parent=a.parent_folder||'root';
     if(parent==='root'){
       t.mark(actor,'create-root');
       await t.onRoot(actor);
     }else if(mode==='slow-setup'&&a.name==='muse-1'){
       t.mark(actor,'slot-provision');
       await t.requireState(()=>t.has('B','terminal'),'unrelated slot completes during setup');
     }
     const object=add(a.name,parent,folder);
     t.mark(actor,'created-folder',{remote:object.id,name:a.name});
     if(mode==='remote-clash'&&a.name==='muse-1'){
       const conflict=add(a.name,parent,folder);
       t.mark(actor,'foreign-creation',{remote:conflict.id,name:a.name});
     }
     return {id:object.id};
   }
   if(op==='create_file'){
     assert.equal(a.mime_type,doc);
     const pending=byId(a.parent_folder_id);
     assert.equal(pending.name,'pending');assert.equal(byId(pending.parent).name,'muse-'+d.slot);
     const draft=add(a.title,pending.id,doc);
     if(side==='A'&&mode==='cancel-content')await t.cancelA(actor,mode,false);
     return {id:draft.id};
   }
   if(op==='batch_update_document'){
     const item=byId(a.document_id);
     fs.writeFileSync(p.join(store,item.id),a.requests[0].insertText.text);return {};
   }
   if(op==='fetch'){
     const f=byId(a.url.split('/').at(-2));
     if(a.include_base64===false){
       if(side==='A'&&mode==='cancel-upload')await t.cancelA(actor,mode,false);
       return {file_uri:{file_id:f.id}};
     }
     return {b64_string:bytes(f).toString('base64')};
   }
   if(op==='get_document_text'){
     const f=byId(a.document_id);
     return {documentId:f.id,paragraphs:[{text:bytes(f).toString()}]};
   }
   if(op==='trash_file'){byId(a.url.split('/').at(-2)).removed=true;return {}}
   if(op==='upload_file'){
     const buf=bytes(byId(a.file_uri.file_id));
     const packet=JSON.parse(buf),{digest,...body}=packet;
     const {job,slot,ref,task,artifactSpec}=packet;
     const pending=byId(a.parent_folder_id),slotFolder=byId(pending.parent);
     const done=list(slotFolder.id).find(x=>x.name==='done').id;
     const submitted=add(a.file_name,pending.id,json,buf);
     t.mark(actor,'upload',{order:job,ref,slot,digest,spec:artifactSpec,remote:submitted.id,valid:
       order===job&&pending.name==='pending'&&slotFolder.name==='muse-'+d.slot&&slot===d.slot&&
       a.file_name==='TSQ-'+job+'.json'&&a.mime_type===json&&X.hash(body)===digest&&
       X.hash({id:job,slot,ref,task,artifactSpec})===packet.orderChecksum&&task.includes(d.created)&&
       !task.includes(def[side==='A'?'B':'A'].created)&&X.equal(artifactSpec,d.spec)});
     assert(!orders[side],'second upload');
     orders[side]={packet,done,actor};
     if(side==='A'&&mode==='lost-upload'){
       submitted.removed=true;
       t.mark(actor,'upload-unconfirmed',{order});
       throw new SimulatedLoss('远端受理后连接中断，状态待核对。');
     }
     if(mode.startsWith('cross-')||mode.startsWith('swap-')){
       await t.requireState(()=>orders.A&&orders.B,'both submitted original orders');
     }
     if(!(side==='A'&&['late-live','late-recover','cancel-receipt','pending-late'].includes(mode)))publish(side);
     return {id:submitted.id};
   }
   throw Error('unknown Drive fixture operation');
 }
 async function ask(actor,op,data){
   const {side}=actor;
   if(op==='drive')return drive(actor,data);
   if(op==='windows')return spaces.map(({id,name,profileId})=>({id,name,profileId,ownership:'agent'}));
   if(op==='open'){
     const {name,profile,order,slot}=data;
     assert.equal(name,'TeamStudio '+order);assert.equal(profile,'Profile '+(10-slot));
     const id='space-'+randomUUID();
     spaces.push({id,name,profileId:profile,order,side});
     t.mark(actor,'window',{resource:'ego_surface',order,slot});
     await t.onWindow(actor);
     return id;
   }
   if(op==='close'){
     const i=spaces.findIndex(x=>x.id===data.spaceId&&x.side===side&&x.order===data.order);
     assert(i>=0);spaces.splice(i,1);
     t.mark(actor,'release',{resource:'ego_surface',kindOf:'window'});return {};
   }
   if(op==='click'){
     const {order,title,proof,target,slot,operator,attempted,carried}=data;
     t.mark(actor,'web',{order,target,slot,operator,attempted,carried});
     assert.equal(title,'TeamStudio '+order);
     const content={job:order,proof,status:'ok',text:def[side].created};
     add(title,'web-docs',doc,JSON.stringify(content));return {};
   }
   if(op==='doc'){
     const {tool,args:a}=data;
     if(tool==='google_drive.search'){
       const hits=list('web-docs').filter(f=>a.special_filter_query_str.includes("'"+f.name+"'"));
       return {results:hits.map(f=>({id:f.id,title:f.name,shared:false,trashed:false,mime_type:doc}))};
     }
     if(tool==='google_drive.get_file_metadata'){
       const f=byId(a.fileId);
       return {id:f.id,title:f.name,mime_type:doc,shared:false,trashed:false,permissions:perms(f),
         created_time:f.modifiedTime,modified_time:f.modifiedTime};
     }
     if(tool==='google_drive.get_document_text'){
       const f=byId(a.document_id);
       t.mark(actor,'web-read',{order:f.name.slice(11),remote:f.id});
       return {documentId:f.id,paragraphs:[{text:bytes(f).toString()}]};
     }
   }
   throw Error('unexpected external mock method');
 }
 return {ask,publish,summary:()=>({roots:list('root').filter(x=>x.name===rootName).length,
   spaceOwners:spaces.map(x=>x.side),files:files.length,
   pending:files.filter(f=>!f.removed&&/^TSQ-/.test(f.name)).map(f=>f.id),
   receipts:files.filter(f=>!f.removed&&/^TSR-/.test(f.name)).map(f=>f.id)})};
}
module.exports={service,SimulatedLoss};
