'use strict';
// Standalone desktop only. Parent supplies fresh liveness proofs, never a
// path or a balance. Only the projected, non-identifying rows leave Node.
const fs=require('node:fs'),path=require('node:path'),{randomBytes}=require('node:crypto');
const {projectQuota}=require('./project-quota.cjs');
const {select}=require('./quota-core.cjs');
const MAX=512*1024,stat=f=>fs.lstatSync(f,{bigint:true});
const invalid=()=>projectQuota(null,{});
function sameFile(x,y){
 return x.isFile()&&y.isFile()&&!x.isSymbolicLink()&&!y.isSymbolicLink()&&x.nlink===1n&&y.nlink===1n&&
   x.dev===y.dev&&x.ino!==0n&&x.ino===y.ino&&x.birthtimeNs===y.birthtimeNs&&x.mtimeNs===y.mtimeNs&&
   x.size===y.size&&x.size>0n&&x.size<=BigInt(MAX);
}
function source(appData){
 if(typeof appData!=='string'||!path.isAbsolute(appData)||path.resolve(appData)!==appData||
    process.platform==='win32'&&!/^[a-z]:\\/i.test(appData))throw Error();
 const dir=path.join(appData,'QuotaView WebView2');
 for(const item of [appData,dir]){
   const s=stat(item);
   if(!s.isDirectory()||s.isSymbolicLink()||path.relative(item,fs.realpathSync.native(item))!=='')throw Error();
 }
 const file=path.join(dir,'agent-view.json'),before=stat(file);
 if(!sameFile(before,before)||path.relative(file,fs.realpathSync.native(file))!=='')throw Error();
 const fd=fs.openSync(file,'r');
 try{
   if(!sameFile(before,fs.fstatSync(fd,{bigint:true})))throw Error();
   const bytes=Buffer.alloc(Number(before.size));
   try{
     if(fs.readSync(fd,bytes,0,bytes.length,0)!==bytes.length||!sameFile(before,fs.fstatSync(fd,{bigint:true})))throw Error();
     const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
     if(!sameFile(before,stat(file)))throw Error();
     return {text,unchanged:()=>sameFile(before,stat(file))};
   }finally{bytes.fill(0)}
 }finally{fs.closeSync(fd)}
}
async function snapshot(appData,proof,clock=Date.now){
 try{
   const first=await proof();
   if(first===false)return projectQuota(null,{running:false});
   if(!first||!Number.isSafeInteger(first.pid)||first.pid<1||!Number.isSafeInteger(first.startedAt)||
      first.startedAt<=0||first.startedAt>clock())return invalid();
   let data;
   try{data=source(appData)}catch{return projectQuota(null,{running:true})}
   const second=await proof();
   if(second===false)return projectQuota(null,{running:false});
   if(!second||first.startedAt!==second.startedAt||first.pid!==second.pid||!data.unchanged())return invalid();
   // This source is the native v1 file only. A CLI envelope in its place is
   // not a substitute for explicit local sharing.
   let object;
   try{object=JSON.parse(data.text)}catch{return projectQuota('',{running:true})}
   if(object?.version!==1||!Object.hasOwn(object,'enabled'))return projectQuota('',{running:true});
   const now=clock();
   return select(projectQuota(object,{now,running:true,startedAt:first.startedAt}),now);
 }catch{return invalid()}
}
function fromDesktop({input,output,appData,enabled,timeout=2200}){
 if(enabled!==true)return async()=>invalid();
 let closed=false,buffer='',pending=null,inflight=null;
 const clear=value=>{const x=pending;pending=null;if(x){clearTimeout(x.timer);x.resolve(value)}};
 const stop=()=>{closed=true;buffer='';clear(null)};
 input.on('end',stop).on('error',stop).on('close',stop);
 input.on('data',chunk=>{
   if(closed)return;
   buffer+=chunk.toString('utf8');
   if(buffer.length>384)return stop();
   let end;
   while((end=buffer.indexOf('\n'))!==-1){
     const line=buffer.slice(0,end).replace(/\r$/,'');buffer=buffer.slice(end+1);
     const m=/^QV1 ([a-f0-9]{32}) (OFF|UNKNOWN|([1-9]\d{0,9}) ([1-9]\d{11,12}))$/.exec(line);
     if(!pending||!m||pending.id!==m[1])continue;
     clear(m[2]==='OFF'?false:m[2]==='UNKNOWN'?null:{pid:Number(m[3]),startedAt:Number(m[4])});
   }
 });
 function proof(){
   return new Promise(resolve=>{
     if(closed||pending||!output.writable)return resolve(null);
     const id=randomBytes(16).toString('hex');
     pending={id,resolve,timer:setTimeout(()=>clear(null),timeout)};
     try{output.write('QV1 '+id+'\n',err=>{if(err&&pending?.id===id)clear(null)})}catch{clear(null)}
   });
 }
 // All open windows share at most one in-progress read. Never cache credentials,
 // data, or an old proof after a failed or successful call.
 return ()=>inflight??(inflight=snapshot(appData,proof).finally(()=>{inflight=null}));
}
module.exports={fromDesktop,snapshot};
