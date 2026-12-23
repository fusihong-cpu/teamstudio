'use strict';
// In-memory Drive double. Only public argument and response shapes, never a connector.
const {createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const sum=b=>createHash('sha256').update(b).digest('hex');
const F='application/vnd.google-apps.folder',D='application/vnd.google-apps.document',J='application/json';
const spec={required:true,filename:'cuts.tsv',format:'tsv',rows:2,columns:4,durationMs:3000,cutPointsMs:[1250],
 segments:[{id:'B1',startMs:0,endMs:1250},{id:'B2',startMs:1250,endMs:3000}]};
const tsv='B1\t0\t1250\t窗台\nB2\t1250\t3000\t远山\n';
const old='2000-01-01T00:00:00.000Z';
const fakeOwner='offline-fixture',binding={salt:'b-local',digest:sum('b-local'+fakeOwner)};
const writes=new Set(['create_file','create_folder','batch_update_document','upload_file','trash_file']);
function inbox(record){
 let i=0,uploadMode='',receiptMode='',draft=null,packet=null,upload=null;
 const nodes=new Map();
 function add(name,parent,mimeType,buf=''){
   // Model persistent Drive IDs across Windows processes. The first TSQ
   // keeps its identity when rehydrated, independent of any transient draft.
   const key=name.startsWith('TSQ-')?'synthetic_queue_'+sum(name).slice(0,20):null;
   const id=key&&!nodes.has(key)?key:'synthetic_item_'+String(++i).padStart(5,'0');
   const v={id,name,parents:[parent],mimeType,stamp:new Date().toISOString(),raw:Buffer.from(buf)};
   nodes.set(id,v);
   return v;
 }
 const top=add('TeamStudio-Cloud-Inbox','root',F),slot=add('muse-1',top.id,F);
 const pending=add('pending',slot.id,F),done=add('done',slot.id,F);
 const list=dir=>[...nodes.values()].filter(v=>v.parents.includes(dir)).map(({id,name,mimeType})=>({id,name,mimeType}));
 const byId=id=>{assert(nodes.has(id),'offline object missing');return nodes.get(id)};
 const doneName=o=>'TSR-'+o.job;
 const pendingName=o=>'TSQ-'+o.job;
 function seed(o,mode='ok'){
   packet=structuredClone(o);receiptMode=mode;
   const clean=structuredClone(o);
   if(mode==='pending-body')clean.task+=' / drift';
   if(mode==='pending-spec')clean.artifactSpec={required:false};
   if(mode==='pending-order')clean.job='00000000-0000-4000-8000-000000000001';
   if(!['done-only','done-bad-ref','none','done-wrong-job','done-empty','done-oversize','done-placeholder'].includes(mode)){
     if(!upload)upload=add(pendingName(o)+'.json',pending.id,J);
     upload.raw=Buffer.from(JSON.stringify(clean));
     if(mode==='pending-replaced'){
       nodes.delete(upload.id);upload.id='synthetic_replacement_001';nodes.set(upload.id,upload);
     }
     if(mode==='pending-alias')add(pendingName(o),pending.id,D,JSON.stringify({...clean,task:'alternate'}));
   }else if(upload){nodes.delete(upload.id);upload=null}
   if(['pending-only','none'].includes(mode))return;
   const receipt={job:o.job,slot:o.slot,ref:o.ref,text:'本地合成回件，已完成。'};
   if(['wrong-ref','done-bad-ref'].includes(mode))receipt.ref+='x';
   if(mode==='wrong-slot')receipt.slot=2;
   if(mode==='done-wrong-job')receipt.job+='x';
   if(mode==='done-empty')receipt.text='  ';
   if(mode==='done-oversize')receipt.text='长'.repeat(o.limit+1);
   if(mode==='done-placeholder')receipt.text='实际结果、验证方法、文件名和必要的摘要';
   if(o.artifactSpec&&mode!=='missing'){
     let bytes=Buffer.from(tsv);
     if(mode==='cut')bytes=Buffer.from(tsv.replaceAll('1250','1300'));
     if(mode==='id')bytes=Buffer.from(tsv.replace('B2','B9'));
     if(mode==='gap')bytes=Buffer.from(tsv.replace('B2\t1250','B2\t1251'));
     if(mode==='extra')bytes=Buffer.from(tsv.replace('远山','远山\t多余'));
     if(mode==='crlf')bytes=Buffer.from(tsv.replaceAll('\n','\r\n'));
     const a=receipt.artifact={job:o.job,slot:o.slot,ref:o.ref,filename:'cuts.tsv',format:'tsv',bytes:bytes.length,sha256:sum(bytes),rows:2,columns:4,durationMs:3000,cutPointsMs:[1250]};
     if(mode==='declared-job')a.job+='x';
     if(mode==='declared-slot')a.slot++;
     if(mode==='declared-ref')a.ref+='x';
     if(mode==='wrong-size')a.bytes++;
     if(mode==='wrong-hash')a.sha256='b'.repeat(64);
     if(mode==='declared-cuts')a.cutPointsMs=[1300];
     if(mode==='declared-segments')a.segments=[{id:'Z1',startMs:0,endMs:1250},{id:'Z2',startMs:1250,endMs:3000}];
     if(mode==='wrong-duration')a.durationMs=9999;
     if(mode==='format')a.format='binary';
     if(mode==='text-size')receipt.text='字节数: '+(a.bytes+2);
     if(mode==='text-hash')receipt.text='SHA256 '+('a'.repeat(64));
     if(mode==='wrong-name')a.filename='other.tsv';
     const flat='TSA-'+o.job+'-'+a.filename;
     if(['folder','both','dir-renamed','dir-moved','duplicate-nested'].includes(mode)){
       const sub=add('TSD-'+o.job,done.id,F);
       add(a.filename,sub.id,'text/plain',bytes);
       if(mode==='duplicate-nested')add(a.filename,sub.id,'text/plain',bytes);
     }
     if(!['folder','dir-renamed','dir-moved','duplicate-nested'].includes(mode)){
       add(mode==='bare'?a.filename:mode==='foreign'?'TSA-other-'+a.filename:flat,done.id,'text/plain',bytes);
       if(mode==='duplicate-file')add(flat,done.id,'text/plain',bytes);
     }
   }
   const name=doneName(o),body=JSON.stringify(receipt);
   if(mode!=='doc-only')add(name+'.json',done.id,J,body);
   if(mode==='duplicate-receipt')add(name+'.json',done.id,J,body);
   if(['doc-only','done-alias'].includes(mode))add(name,done.id,D,mode==='doc-only'?body:JSON.stringify({...receipt,text:'另一份'}));
   if(mode==='long-page')for(let j=0;j<105;j++)add('other'+j,done.id,J);
 }
 const client={binding,async callTool(op,args){
   record(writes.has(op)?'remoteWrite':'remoteRead');
   if(op==='search'){
     const query=args.special_filter_query_str;
     const name=/name = '([^']+)'/.exec(query)[1],dir=/'([^']+)' in parents/.exec(query)[1],type=/mimeType = '([^']+)'/.exec(query)?.[1];
     const hits=list(dir).filter(x=>x.name===name&&(!type||type===x.mimeType));
     if(['short-page','long-page'].includes(receiptMode)&&name.startsWith('TSA-')&&hits.length)hits.push({...hits[0],id:'synthetic_extra_duplicate'});
     return {results:hits};
   }
   if(op==='list_folder'){
     const dir=args.url.split('/').at(-1),rows=list(dir);
     return {files:rows.slice(0,args.top_k),...(rows.length>args.top_k||receiptMode==='short-page'&&dir===done.id?{next_page_token:'more'}:{})};
   }
   if(op==='get_file_metadata'){
     const v=byId(args.fileId);
     const {id,name,parents,mimeType}=v;
     const m={id,name,mimeType,parents,trashed:false,shared:false,modifiedTime:v.stamp,
       permissions:[{type:'user',role:'owner',emailAddress:fakeOwner}]};
     if(v===upload){
       if(uploadMode==='wrong-folder')m.parents=[done.id];
       if(uploadMode==='wrong-name')m.name='unrelated.json';
       if(uploadMode==='owner')m.permissions[0].emailAddress='other';
       if(uploadMode==='shared')m.shared=true;
     }
     if(name.startsWith('TSR-')){
       if(receiptMode==='receipt-renamed')m.name='moved.json';
       if(receiptMode==='receipt-moved')m.parents=[pending.id];
       if(receiptMode==='receipt-owner')m.permissions[0].emailAddress='other';
       if(receiptMode==='receipt-old')m.modifiedTime=old;
       if(receiptMode==='receipt-shared')m.shared=true;
       if(receiptMode==='receipt-extra-owner')m.permissions.push({type:'user',role:'reader',emailAddress:'other'});
       if(receiptMode==='receipt-folder')m.mimeType=F;
       if(receiptMode==='receipt-time'&&v.fetched)m.modifiedTime=new Date(Date.parse(v.stamp)+4000).toISOString();
       if(receiptMode==='receipt-swap'&&v.fetched)m.name='moved-after-read.json';
     }
     if(name.startsWith('TSD-')){
       if(receiptMode==='dir-renamed')m.name='TSD-other';
       if(receiptMode==='dir-moved')m.parents=[pending.id];
     }
     if(name.startsWith('TSA-')){
       if(receiptMode==='file-renamed')m.name='foreign.tsv';
       if(receiptMode==='file-moved')m.parents=[pending.id];
       if(receiptMode==='file-old')m.modifiedTime=old;
       if(receiptMode==='file-owner')m.permissions[0].emailAddress='other';
       if(receiptMode==='file-time'&&v.fetched)m.modifiedTime=new Date(Date.parse(v.stamp)+4000).toISOString();
       if(receiptMode==='file-swap'&&v.fetched)m.parents=[pending.id];
     }
     return m;
   }
   if(op==='get_document_text'){
     const v=byId(args.document_id);v.fetched=true;
     return {documentId:v.id,paragraphs:[{text:v.raw.toString()}]};
   }
   if(op==='create_file'){
     assert.equal(args.parent_folder_id,pending.id);
     draft=add(args.title,pending.id,D);return {id:draft.id};
   }
   if(op==='batch_update_document'){
     assert.equal(args.document_id,draft.id);
     draft.raw=Buffer.from(args.requests[0].insertText.text);
     return {};
   }
   if(op==='fetch'){
     const v=byId(args.url.split('/').at(-2));v.fetched=true;
     if(v===draft)return {file_uri:{source:v.id}};
     return {b64_string:v.raw.toString('base64')};
   }
   if(op==='upload_file'){
     record('upload');assert.equal(args.file_uri.source,draft.id);
     const parsed=JSON.parse(draft.raw);packet=structuredClone(parsed);
     if(uploadMode==='body')parsed.task+=' / modified';
     if(uploadMode==='spec')parsed.artifactSpec={required:false};
     if(uploadMode==='drop-spec')delete parsed.artifactSpec;
     upload=add(args.file_name,args.parent_folder_id,J,JSON.stringify(parsed));
     if(uploadMode==='duplicate')add(args.file_name,args.parent_folder_id,J,JSON.stringify(parsed));
     if(uploadMode==='offline')throw Error('synthetic disconnect after upload');
     return {id:upload.id};
   }
   if(op==='trash_file'){nodes.delete(draft.id);return {}}
   throw Error('unhandled synthetic method '+op);
 }};
 return {client,seed,get packet(){return packet},set uploadMode(m){uploadMode=m},get upload(){return upload}};
}
module.exports={inbox,spec,tsv,sum};
